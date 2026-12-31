import {
  type HfGgufInfo,
  HfGgufUnreadable,
  type HfInvalidPath,
  type HfKvAt,
  HfNotFound,
  HfUnreachable,
} from '@llama-webui/shared';
import {
  Array as Arr,
  Cache,
  Context,
  Duration,
  Effect,
  Exit,
  type FileSystem,
  Layer,
  Number as Num,
  Option,
  type Path,
  Result,
  String as Str,
} from 'effect';
import { dual } from 'effect/Function';
import { modelsRoot } from '../models/access.ts';
import { headerIssue, type ModelInfo, parseModel } from '../models/gguf.ts';
import { GgufReader } from '../models/GgufReader.ts';
import { modelWeights } from '../models/sizes.ts';
import { cacheLoad, cacheLookup } from '../runtime/Metrics.ts';
import type { SettingsRepo } from '../settings/SettingsRepo.ts';
import { hostBytes, kvBytes, onDemandBytes, recurrentBytes, SERVER_SLOTS, SERVER_UBATCH } from '../tuning/memory.ts';
import { HfClient, type HubError } from './HfClient.ts';
import type { HfHttp } from './HfHttp.ts';
import { fileDest, repoDir } from './paths.ts';
import { readRemoteGguf } from './remoteGguf.ts';
import { withState } from './repo.ts';
import { groupRepoFiles } from './variants.ts';

/** The headers kept (each one small: no tensor table is kept, only what the reply carries). */
const CAPACITY = 64;
/** The contexts the KV cache is given at, besides the model's own. */
export const KV_CONTEXTS: ReadonlyArray<number> = [4096, 32768];

/** What `info` asks for: a variant of a repository at a commit. */
export interface GgufRequest {
  readonly repo: string;
  /** A commit (40 hex): what it holds never changes, so a header read once is kept. */
  readonly revision: string;
  readonly key: string;
}

/** The f16 KV cache llama-server's defaults allocate for `model` at `ctx` tokens (see `kvLayerBytes`). */
const kvAt = (model: ModelInfo, ctx: number): HfKvAt => ({
  ctx,
  bytes: kvBytes(model, { ctx, kv: { k: 'f16', v: 'f16' }, slots: SERVER_SLOTS, ub: SERVER_UBATCH }),
});

/**
 * Pure: what a reply tells of a model read from `source`: its facts, its weights by group (and those of them
 * llama-server's default `--lazy-mode auto` reads on demand from the file, and those it keeps in RAM whatever the
 * offload), and what llama-server's other defaults
 * allocate (4 slots on one cache, a micro-batch of 512): the f16 KV cache at 4k and 32k tokens (those within its
 * context) and at its own context, smallest first, and the recurrent state; no KV cache for a projector.
 */
export const ggufInfo: {
  (source: HfGgufInfo['source']): (model: ModelInfo) => HfGgufInfo;
  (model: ModelInfo, source: HfGgufInfo['source']): HfGgufInfo;
} = dual(2, (model: ModelInfo, source: HfGgufInfo['source']): HfGgufInfo => {
  const native = Math.floor(model.contextLength);
  const contexts = Arr.dedupe(
    Arr.sort(
      native > 0
        ? Arr.append(
            Arr.filter(KV_CONTEXTS, (ctx) => ctx <= native),
            native,
          )
        : KV_CONTEXTS,
      Num.Order,
    ),
  );
  return {
    source,
    kind: model.kind,
    arch: model.arch,
    name: model.name,
    quant: model.quant,
    params: model.params,
    contextLength: model.contextLength,
    blockCount: model.blockCount,
    embeddingLength: model.embeddingLength,
    headCount: model.headCount,
    headCountKv: Arr.reduce(model.headCountKv, 0, (a, b) => Math.max(a, b)),
    vocabSize: model.vocabSize,
    expertCount: model.expertCount,
    expertUsedCount: model.expertUsedCount,
    nextnLayers: model.nextnLayers,
    recurrent: model.recurrent,
    slidingWindow: model.slidingWindow,
    hasChatTemplate: model.hasChatTemplate,
    tensorCount: model.tensors.length,
    weights: modelWeights(model.tensors),
    kv: model.kind === 'mmproj' ? [] : Arr.map(contexts, (ctx) => kvAt(model, ctx)),
    slots: SERVER_SLOTS,
    recurrentBytes: recurrentBytes(model, SERVER_SLOTS),
    onDemandBytes: onDemandBytes(model, 'auto'),
    hostBytes: hostBytes(model, 'auto'),
  } as const;
});

/** A header read, and whether it is the commit's: one read from disk without the Hub's list is not known to be. */
interface Loaded {
  readonly info: HfGgufInfo;
  readonly pinned: boolean;
}

/** The key of a request in the cache: its three parts, joined by a character none of them holds. */
const keyOf = (request: GgufRequest): string => Arr.join([request.repo, request.revision, request.key], '\0');

/** The headers of the GGUF variants of the Hub, read on demand and kept per commit. */
export class HfGguf extends Context.Service<
  HfGguf,
  {
    /**
     * The header of variant `key` of `repo` at commit `revision`: from its files when the variant is complete on disk
     * (from the Hub when they cannot be read), else from the Hub by range requests, within the layer's `timeout`
     * (`HfUnreachable` past it). When the Hub does not list the repository (offline, removed, gated…), the file at the
     * variant's place on disk is read, whatever its size; without one that reads, the Hub's error. A header read once
     * is kept (a commit never changes); a failure is not, nor a file read without the Hub's list.
     */
    readonly info: (request: GgufRequest) => Effect.Effect<HfGgufInfo, HubError | HfInvalidPath | HfGgufUnreadable>;
  }
>()('@llama-webui/app/server/hf/HfGguf') {
  static readonly layerWith = (options: {
    readonly timeout: Duration.Input;
  }): Layer.Layer<HfGguf, never, HfClient | HfHttp | GgufReader | SettingsRepo | FileSystem.FileSystem | Path.Path> =>
    Layer.effect(
      HfGguf,
      Effect.gen(function* () {
        const client = yield* HfClient;
        const reader = yield* GgufReader;
        const services = yield* Effect.context<HfHttp | SettingsRepo | FileSystem.FileSystem | Path.Path>();
        const timeout = Duration.fromInputUnsafe(options.timeout);
        const seconds = Math.round(Duration.toMillis(timeout) / 1000);

        /** The folder of `repo` under the models folder. */
        const dirOf = Effect.fnUntraced(function* (repo: string) {
          const { dir } = yield* modelsRoot;
          return yield* repoDir(dir, repo);
        });

        /** The model whose first file is `key` in `dir`; none when it is not there or cannot be read. */
        const onDisk = (dir: string, key: string) =>
          fileDest(dir, key).pipe(Effect.flatMap(reader.read), Effect.option);

        const load = Effect.fn('HfGguf.load')(function* (
          cacheKey: string,
        ): Effect.fn.Return<
          Loaded,
          HubError | HfInvalidPath | HfGgufUnreadable,
          HfHttp | SettingsRepo | FileSystem.FileSystem | Path.Path
        > {
          yield* cacheLoad('hf_gguf');
          const [repo, revision = '', key = ''] = Str.split(cacheKey, '\0');
          const listed = yield* Effect.result(client.repoFiles(repo, revision));
          if (Result.isFailure(listed)) {
            const dir = yield* dirOf(repo);
            const read = yield* onDisk(dir, key);
            if (Option.isNone(read)) return yield* listed.failure;
            return { info: ggufInfo(read.value, 'disk'), pinned: false };
          }
          const files = listed.success;
          const { variants, projectors, drafts } = groupRepoFiles(files.files);
          const found = Arr.findFirst(Arr.flatten([variants, projectors, drafts]), (v) => v.key === key);
          if (Option.isNone(found)) return yield* HfNotFound.make({ message: `No GGUF “${key}” in ${repo}` });
          const variant = found.value;
          const dir = yield* dirOf(files.id);
          const local = yield* withState(dir, variant);
          if (local.present === 'complete') {
            const read = yield* onDisk(dir, variant.key);
            if (Option.isSome(read)) return { info: ggufInfo(read.value, 'disk'), pinned: true };
          }
          const { shards, parameterCount } = yield* readRemoteGguf({
            repo: files.id,
            revision: files.sha,
            files: variant.files,
          });
          const fileSizes = Arr.map(variant.files, (file) => file.size);
          const issue = headerIssue({ shards, fileSizes });
          if (Option.isSome(issue)) {
            return yield* HfGgufUnreadable.make({ message: `Unreadable GGUF ${variant.key}: ${issue.value}` });
          }
          const model: ModelInfo = {
            ...parseModel({
              path: variant.key,
              shards,
              fileSizes,
              parameterCount,
            }),
            files: Arr.map(variant.files, (file) => file.path),
          };
          return { info: ggufInfo(model, 'hub'), pinned: true };
        }, Effect.provideContext(services));

        // The header of a commit stays until 64 others push it out; a failure, or a file not checked, is not kept.
        const cache = yield* Cache.makeWith(load, {
          capacity: CAPACITY,
          timeToLive: (exit) => (Exit.isSuccess(exit) && exit.value.pinned ? Duration.infinity : Duration.zero),
        });

        const info = Effect.fn('HfGguf.info')(function* (request: GgufRequest) {
          yield* cacheLookup('hf_gguf');
          return yield* Cache.get(cache, keyOf(request)).pipe(
            Effect.map((loaded) => loaded.info),
            Effect.timeoutOrElse({
              duration: timeout,
              orElse: () =>
                Effect.fail(HfUnreachable.make({ message: `Hugging Face unreachable: no answer in ${seconds} s` })),
            }),
          );
        });

        return HfGguf.of({ info });
      }),
    );

  /** Gives up on a header after 60 s. */
  static readonly layer = HfGguf.layerWith({ timeout: '60 seconds' });
}
