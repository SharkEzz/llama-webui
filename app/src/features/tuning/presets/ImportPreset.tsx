import { type Diagnostic, PresetInvalid, PresetNotAllowed, type PresetRefusal } from '@llama-webui/shared';
import { Result } from 'effect';
import { ChevronDown, CircleX, FileUp, Link, Upload } from 'lucide-react';
import { type ReactNode, useRef, useState } from 'react';
import { toast } from 'sonner';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { errorMessage } from '@/lib/api';
import { importPreset } from '@/lib/presets';
import { useTuning } from '@/lib/tuning';
import { FetchPreset } from './FetchPreset';
import { type Review, reviewOf, sourceOf } from './importFile';
import { PresetCode } from './PresetCode';

/** The preview is read-only: nothing to take from it. */
const ignore = () => {};

/** The section of the guide on sharing a preset, with the allow-list. */
const GUIDE = 'https://sharkezz.github.io/llama-webui/docs/guides/presets/#share-a-preset';

/** A preset under review: where it comes from (a file's name, a link), its source and what the review shows of it. */
interface Pending {
  readonly from: string;
  readonly source: string;
  readonly review: Review;
}

/** What the server refused, which the dialog shows in place of what the review found. */
interface Answer {
  readonly errors: ReadonlyArray<Diagnostic>;
  readonly refusals: ReadonlyArray<PresetRefusal>;
  readonly message: string | null;
}

function Part({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="flex flex-col gap-1.5">
      <h3 className="text-xs font-medium tracking-wide text-muted-foreground uppercase">{title}</h3>
      {children}
    </section>
  );
}

/** "This preset sets": each kind of statement and its names, or that it only has an objective. */
function Sets({ sets }: { sets: Review['sets'] }) {
  const rows = [
    ['pins', sets.pins],
    ['flags', sets.flags],
    ['variables', sets.env],
    ['swept', sets.sweeps],
  ] as const;
  const shown = rows.filter(([, names]) => names.length > 0);
  if (shown.length === 0) return <p className="text-xs text-muted-foreground">nothing beside its objective</p>;
  return (
    <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-1 font-mono text-xs">
      {shown.map(([kind, names]) => (
        <div key={kind} className="contents">
          <dt className="text-muted-foreground">{kind}</dt>
          <dd className="wrap-break-word">{names.join(', ')}</dd>
        </div>
      ))}
    </dl>
  );
}

/**
 * **Import…**: a preset file or a raw GitHub or gist link, shown for review (what it sets, what it reads, its source, its errors and what the
 * allow-list refuses) before it comes in as a preset of its own, selected on the page.
 */
export function ImportPreset() {
  const input = useRef<HTMLInputElement>(null);
  const [pending, setPending] = useState<Pending | null>(null);
  const [open, setOpen] = useState(false);
  const [answer, setAnswer] = useState<Answer | null>(null);
  const [importing, setImporting] = useState(false);
  const [asking, setAsking] = useState(false);

  const show = (from: string, source: string) => {
    setPending({ from, source, review: reviewOf(source) });
    setAnswer(null);
    setOpen(true);
  };

  const read = async (file: File) => {
    const text = await file.text();
    Result.match(sourceOf(text), {
      onFailure: (reason) => void toast.error(`${file.name} ${reason}`),
      onSuccess: (source) => show(file.name, source),
    });
  };

  const accept = async (source: string) => {
    setImporting(true);
    try {
      const copy = await importPreset(source);
      useTuning.getState().setPreset(copy.slug);
      toast.success(`Preset “${copy.name}” imported`);
      setOpen(false);
    } catch (e) {
      // The server decides: what it refuses shows in the dialog
      if (e instanceof PresetInvalid) setAnswer({ errors: e.diagnostics, refusals: [], message: e.message });
      else if (e instanceof PresetNotAllowed) setAnswer({ errors: [], refusals: e.refusals, message: e.message });
      else setAnswer({ errors: [], refusals: [], message: errorMessage(e) });
    } finally {
      setImporting(false);
    }
  };

  const review = pending?.review;
  const errors = answer && answer.errors.length > 0 ? answer.errors : (review?.errors ?? []);
  const refusals = answer && answer.refusals.length > 0 ? answer.refusals : (review?.refusals ?? []);

  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger render={<Button variant="outline" size="sm" />}>
          <Upload /> Import… <ChevronDown />
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="min-w-40">
          <DropdownMenuItem onClick={() => input.current?.click()}>
            <FileUp /> From a file…
          </DropdownMenuItem>
          <DropdownMenuItem onClick={() => setAsking(true)}>
            <Link /> From a URL…
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      <FetchPreset
        open={asking}
        onOpenChange={setAsking}
        onFetched={({ from, source }) => {
          setAsking(false);
          show(from, source);
        }}
      />
      <input
        ref={input}
        type="file"
        accept=".preset,text/*"
        className="hidden"
        aria-label="Preset file to import"
        onChange={(e) => {
          const file = e.target.files?.[0];
          // The same file may be chosen again
          e.target.value = '';
          if (file) void read(file).catch((error: unknown) => void toast.error(errorMessage(error)));
        }}
      />
      {pending && review && (
        <Dialog open={open} onOpenChange={setOpen}>
          <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-3xl">
            <DialogHeader>
              <DialogTitle>Import “{review.name || pending.from}”</DialogTitle>
              <DialogDescription>{review.description || 'No description.'}</DialogDescription>
              <p className="font-mono text-xs break-all text-muted-foreground">{pending.from}</p>
            </DialogHeader>

            <Part title="This preset sets">
              <Sets sets={review.sets} />
            </Part>
            <Part title="Reads">
              {review.reads.length === 0 ? (
                <p className="text-xs text-muted-foreground">Nothing: it gives the same on every machine and model.</p>
              ) : (
                <div className="flex flex-wrap gap-1">
                  {review.reads.map((r) => (
                    <Badge key={r} variant="secondary" className="font-mono">
                      {r}
                    </Badge>
                  ))}
                </div>
              )}
            </Part>
            <Part title="Source">
              <PresetCode
                value={pending.source}
                onChange={ignore}
                diagnostics={errors}
                readOnly
                maxRows={14}
                aria-label="Source"
              />
            </Part>

            {errors.length > 0 && (
              <Part title="Errors">
                <ul className="flex flex-col gap-0.5 text-xs">
                  {errors.map((d) => (
                    <li key={`${d.line}:${d.column}:${d.message}`} className="flex items-baseline gap-2">
                      <CircleX aria-label="Error" className="size-3.5 shrink-0 translate-y-0.5 text-destructive" />
                      <span className="shrink-0 font-mono text-muted-foreground">
                        Ln {d.line}, Col {d.column}
                      </span>
                      <span>{d.message}</span>
                    </li>
                  ))}
                </ul>
              </Part>
            )}
            {refusals.length > 0 && (
              <Part title="Refused">
                <p className="text-xs">
                  An imported preset can only set the flags and the variables of the allow-list.{' '}
                  <a href={GUIDE} target="_blank" rel="noreferrer" className="text-primary hover:underline">
                    Read the guide
                  </a>
                </p>
                <ul className="list-disc pl-5 text-xs text-destructive">
                  {refusals.map((r) => (
                    <li key={`${r.kind}:${r.name}`}>{r.message}</li>
                  ))}
                </ul>
              </Part>
            )}
            {answer?.message && (
              <p role="alert" className="text-sm text-destructive">
                {answer.message}
              </p>
            )}

            <DialogFooter>
              <Button variant="outline" onClick={() => setOpen(false)}>
                Cancel
              </Button>
              <Button
                disabled={!review.acceptable || importing}
                title={review.acceptable ? undefined : 'An error or a refusal stops the import'}
                onClick={() => void accept(pending.source)}
              >
                {importing ? 'Importing…' : 'Import'}
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      )}
    </>
  );
}
