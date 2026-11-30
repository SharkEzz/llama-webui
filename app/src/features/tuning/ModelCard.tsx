import {
  serverArgs as argsOf,
  benchArgIssue,
  ignoredByBench,
  mergeFlags,
  type ModelDetail,
  serverArgIssue,
  shellQuote,
  withCtx,
} from '@llama-webui/shared';
import { Option } from 'effect';
import { Box, Lock } from 'lucide-react';
import { useEffect, useState } from 'react';
import { ArgsEditor } from '@/components/args/ArgsEditor';
import { formatEnv, parseArgs, parseEnv } from '@/components/args/argsText';
import { EnvEditor } from '@/components/args/EnvEditor';
import { GlassCard } from '@/components/glass/GlassCard';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/Select';
import { Button } from '@/components/ui/button';
import { InputGroup, InputGroupAddon, InputGroupInput } from '@/components/ui/input-group';
import { Label } from '@/components/ui/label';
import { Skeleton } from '@/components/ui/skeleton';
import { ModelPicker } from '@/features/models/ModelPicker';
import { call, errorMessage } from '@/lib/api';
import { useFlags } from '@/lib/flags';
import { formatBytes, formatInt, formatParams } from '@/lib/format';
import { useProfiles } from '@/lib/profiles';
import { replacedProfileParams, useTuning } from '@/lib/tuning';
import { useDraft } from '@/lib/useDraft';
import { flagNames } from './actions';

const NO_PROFILE = '__none';

/**
 * A text draft of `value`, committed each time it parses (`parse` gives undefined otherwise) to something else. A new
 * `value` from elsewhere (a profile picked) replaces the text, in the render that sees it; the one the draft just
 * committed leaves it as typed.
 */
function useCommittedText<T>(
  value: T,
  codec: { format: (value: T) => string; parse: (text: string) => T | undefined },
  commit: (value: T) => void,
): [string, (text: string) => void] {
  const { format, parse } = codec;
  const [text, setText] = useState(() => format(value));
  const [seen, setSeen] = useState(value);
  if (!Object.is(value, seen)) {
    setSeen(value);
    const typed = parse(text);
    if (typed === undefined || format(typed) !== format(value)) setText(format(value));
  }
  const onChange = (next: string) => {
    setText(next);
    const typed = parse(next);
    if (typed !== undefined && format(typed) !== format(value)) commit(typed);
  };
  return [text, onChange];
}

/** Flags that parse and that `issue` refuses none of. */
const argsCodec = (issue: (arg: string) => Option.Option<string>) => ({
  format: (args: ReadonlyArray<string>) => shellQuote(args),
  parse: (text: string): ReadonlyArray<string> | undefined => {
    const args = parseArgs(text);
    return Array.isArray(args) && !args.some((arg) => Option.isSome(issue(arg))) ? args : undefined;
  },
});
const SERVER_ARGS = argsCodec(serverArgIssue);
const BENCH_ARGS = argsCodec(benchArgIssue);
const ENV = {
  format: (env: Readonly<Record<string, string>>) => formatEnv(env),
  parse: (text: string): Readonly<Record<string, string>> | undefined => {
    const env = parseEnv(text);
    return 'error' in env ? undefined : env;
  },
};

/** Model to tune: from a profile (model, projector, other flags) or picked directly. */
export function ModelCard() {
  const modelPath = useTuning((s) => s.modelPath);
  const mmprojPath = useTuning((s) => s.mmprojPath);
  const profileId = useTuning((s) => s.profileId);
  const profileArgs = useTuning((s) => s.serverArgs);
  const benchArgs = useTuning((s) => s.benchArgs);
  const env = useTuning((s) => s.env);
  const estimateCtx = useTuning((s) => s.estimate?.ctx);
  const estimateArgs = useTuning((s) => s.estimate?.serverArgs);
  const { catalog } = useFlags();
  const [serverText, setServerText] = useCommittedText(profileArgs, SERVER_ARGS, (args) =>
    useTuning.getState().setServerArgs(args),
  );
  const [benchText, setBenchText] = useCommittedText(benchArgs, BENCH_ARGS, (args) =>
    useTuning.getState().setBenchArgs(args),
  );
  const [envText, setEnvText] = useCommittedText(env, ENV, (vars) => useTuning.getState().setEnv(vars));
  // What the sweep carries: the profile's flags, plus the recommendation's -c when they set no context (#24).
  const serverArgs = withCtx(profileArgs, estimateCtx);
  const addedCtx = serverArgs !== profileArgs;
  const profileParams = useTuning((s) => s.profileParams);
  const pinned = useTuning((s) => s.pinned);
  const replaced = replacedProfileParams(profileParams, pinned);
  const replacedArgs = argsOf(replaced);
  const profiles = useProfiles((s) => s.profiles);
  const [info, setInfo] = useState<ModelDetail | null>(null);
  const [infoError, setInfoError] = useState<string | null>(null);
  // Another model: the previous one's header goes, in the render that sees it
  const [infoPath, setInfoPath] = useState(modelPath);
  if (modelPath !== infoPath) {
    setInfoPath(modelPath);
    setInfo(null);
    setInfoError(null);
  }

  useEffect(() => {
    void useProfiles.getState().reload();
  }, []);

  useEffect(() => {
    if (!modelPath) return;
    let gone = false;
    void call((api) => api.models.info({ query: { path: modelPath } })).then(
      (d) => !gone && setInfo(d),
      (e: unknown) => !gone && setInfoError(errorMessage(e)),
    );
    return () => {
      gone = true;
    };
  }, [modelPath]);

  const items = [
    { value: NO_PROFILE, label: 'None: model only' },
    ...profiles.map((p) => ({ value: String(p.id), label: p.name })),
  ];
  const ignored = ignoredByBench(serverArgs);
  // The typed flags the created profile takes from the recommendation instead
  const dropped = estimateArgs ? mergeFlags(estimateArgs, profileArgs, flagNames(catalog)).dropped : [];

  return (
    <GlassCard title="Model" icon={Box}>
      <div className="flex flex-col gap-4">
        <div className="flex flex-col gap-1.5">
          <Label>Start from a profile</Label>
          <Select
            items={items}
            value={profileId === null ? NO_PROFILE : String(profileId)}
            onValueChange={(v) => void useTuning.getState().fromProfile(v && v !== NO_PROFILE ? Number(v) : null)}
          >
            <SelectTrigger className="w-full" aria-label="Starting profile">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {items.map((i) => (
                <SelectItem key={i.value} value={i.value}>
                  {i.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        <PathInput
          label="Model"
          kind="model"
          value={modelPath ?? ''}
          onCommit={(p) => useTuning.getState().setModel(p || null, mmprojPath)}
        />
        <PathInput
          label="Projector (optional)"
          kind="mmproj"
          value={mmprojPath ?? ''}
          onCommit={(p) => useTuning.getState().setModel(modelPath, p || null)}
        />

        {modelPath && !info && !infoError && <Skeleton className="h-16" />}
        {infoError && <p className="text-sm text-destructive">{infoError}</p>}
        {info && (
          <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 border-t pt-3 text-sm">
            <dt className="text-muted-foreground">Architecture</dt>
            <dd className="text-right font-mono text-xs">
              {info.arch} · {info.quant} · {formatParams(info.params)}
            </dd>
            <dt className="text-muted-foreground">Size</dt>
            <dd className="text-right num">{formatBytes(info.fileBytes)}</dd>
            <dt className="text-muted-foreground">Layers</dt>
            <dd className="text-right num">{info.blockCount}</dd>
            <dt className="text-muted-foreground">Experts</dt>
            <dd className="text-right num">
              {info.expertCount > 0 ? `${info.expertUsedCount} active of ${info.expertCount}` : 'dense'}
            </dd>
            <dt className="text-muted-foreground">Max context</dt>
            <dd className="text-right num">{formatInt(info.contextLength)}</dd>
          </dl>
        )}

        <div className="flex flex-col gap-1.5">
          <Label htmlFor="tuning-serverArgs">Other server flags</Label>
          <ArgsEditor
            id="tuning-serverArgs"
            value={serverText}
            onChange={setServerText}
            rows={2}
            placeholder="--jinja --spec-type draft-mtp"
            issue={serverArgIssue}
          />
          <span className="text-xs text-muted-foreground">
            Carried over to the server validation and the created profile.
          </span>
          {addedCtx && (
            <span className="text-xs text-muted-foreground">
              -c from the recommendation: the profile sets no context, and llama-server would allocate the model&apos;s
              full one.
            </span>
          )}
          {ignored.length > 0 && (
            <span className="text-xs text-muted-foreground">
              Ignored by llama-bench: {ignored.map((i) => i.flag).join(', ')}
            </span>
          )}
          {dropped.length > 0 && (
            <span className="text-xs text-muted-foreground">
              Replaced by the recommendation in the created profile: {dropped.join(', ')}
            </span>
          )}
        </div>

        <div className="flex flex-col gap-1.5">
          <Label htmlFor="tuning-benchArgs">llama-bench flags</Label>
          <ArgsEditor
            id="tuning-benchArgs"
            value={benchText}
            onChange={setBenchText}
            rows={2}
            placeholder="--numa distribute --prio 2"
            issue={benchArgIssue}
            catalog={false}
          />
          <span className="text-xs text-muted-foreground">Passed to every llama-bench run of the sweep.</span>
        </div>

        <div className="flex flex-col gap-1.5">
          <Label htmlFor="tuning-env">Environment variables</Label>
          <EnvEditor
            id="tuning-env"
            value={envText}
            onChange={setEnvText}
            hint="One variable per line, KEY=value. Added to the variables of Settings and of the source profile, which they override."
          />
        </div>

        {replacedArgs.length > 0 && (
          <div className="flex flex-col gap-1">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs text-muted-foreground">
                Profile flags replaced by the recommendation (pin them to keep them)
              </span>
              <Button variant="outline" size="xs" onClick={() => useTuning.getState().pin(replaced)}>
                <Lock /> Pin
              </Button>
            </div>
            <code className="rounded-md bg-well px-2.5 py-1.5 font-mono text-xs break-all inset-shadow-well">
              {shellQuote(replacedArgs)}
            </code>
          </div>
        )}
      </div>
    </GlassCard>
  );
}

function PathInput({
  label,
  kind,
  value,
  onCommit,
}: {
  label: string;
  kind: 'model' | 'mmproj';
  value: string;
  onCommit: (p: string) => void;
}) {
  const [text, setText] = useDraft(value);
  const id = `tuning-${kind}`;
  return (
    <div className="flex flex-col gap-1.5">
      <Label htmlFor={id}>{label}</Label>
      <InputGroup>
        <InputGroupInput
          id={id}
          value={text}
          onChange={(e) => setText(e.target.value)}
          onBlur={() => text.trim() !== value && onCommit(text.trim())}
          onKeyDown={(e) => e.key === 'Enter' && onCommit(text.trim())}
          placeholder={kind === 'model' ? '/absolute/path/to/model.gguf' : '/absolute/path/to/mmproj.gguf'}
          className="font-mono text-xs"
        />
        <InputGroupAddon align="inline-end">
          <ModelPicker kind={kind} onSelect={onCommit} />
        </InputGroupAddon>
      </InputGroup>
    </div>
  );
}
