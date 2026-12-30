import { type CmakeValues, type LlamaOptions, MAX_BUILD_JOBS } from '@llama-webui/shared';
import { Result } from 'effect';
import { ChevronRight, Download, FileUp, Hammer, Import, RotateCcw, X } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { toast } from 'sonner';
import { GlassCard } from '@/components/glass/GlassCard';
import { Button } from '@/components/ui/button';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible';
import { Skeleton } from '@/components/ui/skeleton';
import { call, errorMessage } from '@/lib/api';
import { formatInt, plural } from '@/lib/format';
import { buildName, useLlamaCompile } from '@/lib/llamaCompile';
import { parseExport, useBuildPreset, without } from './buildOptions';
import { TextField } from './fields';
import { OptionsEditor } from './OptionsEditor';
import { TargetPicker } from './TargetPicker';

const setValues = (values: CmakeValues) => useBuildPreset.setState({ values });

/** What to compile, with which options, and the button that starts it. `latest` is the commit "latest" means now. */
export function BuildCard({ latest }: { latest: string }) {
  const [tag, setTag] = useState<string | null>(null);
  const [open, setOpen] = useState(false);
  const values = useBuildPreset((s) => s.values);
  const jobs = useBuildPreset((s) => s.jobs);
  const running = useLlamaCompile((s) => s.run?.status === 'running');
  const working = useLlamaCompile((s) => s.working);
  const start = useLlamaCompile((s) => s.start);

  const setJobs = (text: string) => {
    const n = text === '' ? null : Number(text);
    if (n !== null && !(Number.isInteger(n) && n >= 1 && n <= MAX_BUILD_JOBS)) {
      toast.error(`Parallel jobs: a number from 1 to ${formatInt(MAX_BUILD_JOBS)}, or nothing`);
      return;
    }
    useBuildPreset.setState({ jobs: n });
  };

  return (
    <GlassCard title="Build" icon={Hammer} actions={<TargetPicker label="Version" tag={tag} onSelect={setTag} />}>
      <div className="flex flex-col gap-5">
        <p className="text-sm text-muted-foreground">
          Compiles llama-server, llama-bench and llama-fit-params at the lowest priority, next to the builds you already
          have. Your current build stays in use until you choose the new one.
        </p>
        <Changed values={values} />
        <Collapsible open={open} onOpenChange={setOpen}>
          <CollapsibleTrigger render={<Button variant="ghost" size="sm" className="group/trigger -ml-2" />}>
            <ChevronRight className="transition-transform group-data-panel-open/trigger:rotate-90" /> CMake options
          </CollapsibleTrigger>
          <CollapsibleContent>
            <Options key={tag ?? latest} tag={tag} />
          </CollapsibleContent>
        </Collapsible>
        <div className="flex flex-wrap items-end justify-between gap-4">
          <div className="w-full max-w-56">
            <TextField
              id="build-jobs"
              label="Parallel jobs"
              inputMode="numeric"
              placeholder="Automatic"
              hint="Fewer jobs use less memory."
              value={jobs === null ? '' : String(jobs)}
              onCommit={setJobs}
            />
          </div>
          <Button disabled={running || working !== null} onClick={() => void start({ to: tag, values, jobs })}>
            <Hammer /> {running ? 'Building…' : `Build ${tag ?? 'the latest commit'}`}
          </Button>
        </div>
      </div>
    </GlassCard>
  );
}

/** The options changed, each with its removal: they are seen without opening the list. */
function Changed({ values }: { values: CmakeValues }) {
  const entries = Object.entries(values);
  if (entries.length === 0) {
    return (
      <p className="text-sm">
        Default options: a CPU build. Turn on a backend such as <code className="font-mono text-xs">GGML_CUDA</code> to
        use your GPUs.
      </p>
    );
  }
  return (
    <ul aria-label="Options changed" className="flex flex-wrap gap-1.5">
      {entries.map(([name, value]) => (
        <li
          key={name}
          className="flex min-w-0 items-center gap-1 rounded-md border border-border bg-well py-0.5 pr-0.5 pl-2 font-mono text-xs"
        >
          <span className="min-w-0 break-all">
            {name}={value}
          </span>
          <Button
            variant="ghost"
            size="icon-xs"
            aria-label={`Reset ${name}`}
            onClick={() => setValues(without(values, name))}
          >
            <X />
          </Button>
        </li>
      ))}
    </ul>
  );
}

/** The options of a version, read from CMake by the server when the list is opened. */
function Options({ tag }: { tag: string | null }) {
  const [round, setRound] = useState(0);
  const [found, setFound] = useState<LlamaOptions | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    const ac = new AbortController();
    call((api) => api.llamaBuild.options({ payload: { to: tag } }), { signal: ac.signal }).then(
      (reply) => {
        if (ac.signal.aborted) return;
        setFound(reply);
        setError(null);
      },
      (e: unknown) => !ac.signal.aborted && setError(errorMessage(e)),
    );
    return () => ac.abort();
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- round is a trigger: Try again asks CMake anew
  }, [tag, round]);

  if (error !== null) {
    return (
      <div className="flex flex-col items-start gap-3 pt-3">
        <p className="text-sm text-destructive">Could not read the options: {error}</p>
        <Button variant="secondary" size="sm" onClick={() => setRound((n) => n + 1)}>
          <RotateCcw /> Try again
        </Button>
      </div>
    );
  }
  if (!found) {
    return (
      <div className="flex flex-col gap-3 pt-3" aria-live="polite">
        <p className="text-sm text-muted-foreground">
          Downloading the sources and asking CMake for their options. A few seconds the first time…
        </p>
        <Skeleton className="h-64" />
      </div>
    );
  }
  return (
    <div className="flex flex-col gap-4 pt-3">
      <Transfers tag={tag} />
      <OptionsEditor options={found.options} />
      <p className="text-xs text-muted-foreground">
        {formatInt(found.options.length)} {plural(found.options.length, 'option')} of {buildName(found.version)}, as
        CMake lists them on this machine.
      </p>
    </div>
  );
}

/** The options as a whole: taken from the build in use or a file, saved to a file, or reset. */
function Transfers({ tag }: { tag: string | null }) {
  const file = useRef<HTMLInputElement>(null);
  const [importing, setImporting] = useState(false);
  const values = useBuildPreset((s) => s.values);
  const none = Object.keys(values).length === 0;

  const importCurrent = async () => {
    setImporting(true);
    try {
      const { values: read, path } = await call((api) => api.llamaBuild.importOptions({ payload: { to: tag } }));
      setValues(read);
      const count = Object.keys(read).length;
      toast.success(`${formatInt(count)} ${plural(count, 'option differs', 'options differ')} from the defaults`, {
        description: path,
      });
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setImporting(false);
    }
  };
  const importFile = async (chosen: File | undefined) => {
    if (!chosen) return;
    const read = parseExport(await chosen.text());
    if (Result.isFailure(read)) toast.error(`${chosen.name}: ${read.failure}`);
    else setValues(read.success);
  };
  const exportFile = () => {
    const url = URL.createObjectURL(new Blob([`${JSON.stringify(values, null, 2)}\n`], { type: 'application/json' }));
    const link = document.createElement('a');
    link.href = url;
    link.download = 'llama-cpp-options.json';
    link.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div className="flex flex-wrap gap-2">
      <Button variant="secondary" size="sm" disabled={importing} onClick={() => void importCurrent()}>
        <Import /> {importing ? 'Reading…' : 'Use the options of my build'}
      </Button>
      <Button variant="secondary" size="sm" onClick={() => file.current?.click()}>
        <FileUp /> Import
      </Button>
      <input
        ref={file}
        type="file"
        accept="application/json,.json"
        className="hidden"
        aria-label="Options file"
        onChange={(e) => {
          void importFile(e.target.files?.[0]);
          // The same file can be chosen again.
          e.target.value = '';
        }}
      />
      <Button variant="secondary" size="sm" disabled={none} onClick={exportFile}>
        <Download /> Export
      </Button>
      <Button variant="secondary" size="sm" disabled={none} onClick={() => setValues({})}>
        <RotateCcw /> Reset
      </Button>
    </div>
  );
}
