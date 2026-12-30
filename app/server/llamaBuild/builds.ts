import { LlamaBuildId, LlamaBuildRecord } from '@llama-webui/shared';
import {
  Array as Arr,
  DateTime,
  Effect,
  FileSystem,
  Number as Num,
  Option,
  Order,
  Path,
  Schema,
  String as Str,
} from 'effect';
import { readArtifacts } from './cmake.ts';

/*
 * The builds on the disk: `<dir>/<id>/bin` holds the programs and their libraries, `<dir>/<id>/build.json` what they
 * were made from. A folder without a readable `build.json` is not a build.
 */

/** How many builds that run are kept, besides the one in use. */
export const KEPT = 3;

const RECORD = 'build.json';
/** The record of the build whose folder is `folder`. */
export const recordOf = (folder: string): string => `${folder}/${RECORD}`;
const isId = Schema.is(LlamaBuildId);
const Json = Schema.fromJsonString(LlamaBuildRecord);
const decode = Schema.decodeEffect(Json);
const encode = Schema.encodeEffect(Json);

/** The id of a build of commit number `number` made at `at`: `b13811-20261230-074454`. */
export const buildId = (made: { readonly number: number; readonly at: number }): string => {
  const [, day = '', time = ''] = /^(.{10})T(.{8})/.exec(DateTime.formatIso(DateTime.makeUnsafe(made.at))) ?? [];
  return `b${made.number}-${Str.replaceAll('-', '')(day)}-${Str.replaceAll(':', '')(time)}`;
};

/** The builds of `dir`, newest first. */
export const listBuilds = Effect.fn('llamaBuild.listBuilds')(function* (dir: string) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const names = yield* fs.readDirectory(dir).pipe(Effect.orElseSucceed((): ReadonlyArray<string> => []));
  const read = (id: string) =>
    fs.readFileString(recordOf(path.join(dir, id))).pipe(Effect.flatMap(decode), Effect.option);
  const found = yield* Effect.forEach(Arr.filter(names, isId), read, { concurrency: 8 });
  return Arr.sort(Arr.getSomes(found), Order.flip(Order.mapInput(Order.Number, (build: LlamaBuildRecord) => build.at)));
});

/** Deletes what copies cut short left in `dir` (llama-webui killed meanwhile): the folders still named `.<id>`. */
export const removeLeftovers = Effect.fn('llamaBuild.removeLeftovers')(function* (dir: string) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const names = yield* fs.readDirectory(dir).pipe(Effect.orElseSucceed((): ReadonlyArray<string> => []));
  const left = Arr.filter(names, (name) => Str.startsWith('.')(name) && isId(Str.slice(1)(name)));
  yield* Effect.forEach(left, (name) => Effect.ignore(fs.remove(path.join(dir, name), { recursive: true })), {
    discard: true,
  });
});

/** The builds to delete: past the last `KEPT` that run, and those that do not once a newer one was made. */
export const outdated =
  (isUsed: (id: string) => boolean) =>
  (builds: ReadonlyArray<LlamaBuildRecord>): ReadonlyArray<string> => {
    const good = Arr.filter(builds, ({ error }) => error === null);
    const kept = new Set(Arr.map([...Arr.take(builds, 1), ...Arr.take(good, KEPT)], ({ id }) => id));
    return Arr.flatMap(builds, ({ id }) => (kept.has(id) || isUsed(id) ? [] : [id]));
  };

/**
 * Copies what a build needs to run from the build folder `from` to `<to>/bin`; answers the bytes copied. A library
 * comes with the links that lead to it (`libggml.so`, `libggml.so.1`): a program asks for one of those names. The build
 * folder outlives a build: a library of another version left there by an earlier one stays behind.
 */
export const copyArtifacts = Effect.fn('llamaBuild.copyArtifacts')(function* (options: {
  readonly from: string;
  readonly to: string;
}) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const bin = path.join(options.to, 'bin');
  yield* fs.makeDirectory(bin, { recursive: true });
  const artifacts = yield* readArtifacts(options.from);
  const copy = Effect.fnUntraced(function* (artifact: string) {
    const source = path.resolve(options.from, artifact);
    const folder = path.dirname(source);
    const name = path.basename(source);
    const library = /^(.+\.so)(\.[\d.]+)?$/.exec(name)?.[1];
    const beside = library === undefined ? [name] : yield* fs.readDirectory(folder);
    const file = yield* fs.realPath(source);
    const names = yield* Effect.filter(beside, (n) =>
      n === name
        ? Effect.succeed(true)
        : n === library || Str.startsWith(`${library}.`)(n)
          ? fs.realPath(path.join(folder, n)).pipe(
              Effect.map((led) => led === file),
              // A link to a file that is gone.
              Effect.orElseSucceed(() => false),
            )
          : Effect.succeed(false),
    );
    const sizes = yield* Effect.forEach(names, (n) =>
      Effect.gen(function* () {
        const link = yield* Effect.option(fs.readLink(path.join(folder, n)));
        if (Option.isSome(link)) {
          yield* fs.symlink(path.basename(link.value), path.join(bin, n));
          return 0;
        }
        yield* fs.copyFile(path.join(folder, n), path.join(bin, n));
        const { size } = yield* fs.stat(path.join(bin, n));
        return Number(size);
      }),
    );
    return Num.sumAll(sizes);
  });
  const sizes = yield* Effect.forEach(artifacts, copy);
  return Num.sumAll(sizes);
});

/** Writes the record of the build whose folder is `folder`. */
export const writeRecord = Effect.fn('llamaBuild.writeRecord')(function* (options: {
  readonly folder: string;
  readonly record: LlamaBuildRecord;
}) {
  const { folder, record } = options;
  const fs = yield* FileSystem.FileSystem;
  const text = yield* encode(record);
  yield* fs.writeFileString(recordOf(folder), text);
});
