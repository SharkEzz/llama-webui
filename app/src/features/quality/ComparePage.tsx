import { QUALITY_CATALOGUE, type QualityComparison, type QualityRun } from '@llama-webui/shared';
import { ArrowLeft, ArrowLeftRight, ListChecks, TriangleAlert } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { Link, useSearchParams } from 'react-router';
import { FilterChip } from '@/components/FilterChip';
import { GlassCard } from '@/components/glass/GlassCard';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { call, errorMessage } from '@/lib/api';
import { formatShortDate } from '@/lib/format';
import { startQualitySync, STATUS_LABEL, useQuality } from '@/lib/quality';
import { stem } from '@/lib/stem';
import { cn } from '@/lib/utils';
import { comparisonVersion } from './compare';
import { CompareVerdict } from './CompareVerdict';
import { formatHalfWidth, formatScore } from './format';
import { type Pick, QuestionText, SampleLine, SampleTabs } from './QuestionView';
import { ReplyView } from './ReplyView';
import { RowList } from './RowList';
import {
  type CompareFilter,
  compareCounts,
  type CompareRow,
  compareRows,
  correctText,
  filterCompare,
  questionRows,
  type QuestionRow,
} from './rows';
import { ScoreInterval } from './ScoreInterval';
import { OPEN_QUESTION, useReveal } from './useReveal';
import { useQuestion, useRunData } from './useRunData';

const FILTERS: ReadonlyArray<{ value: CompareFilter; label: string }> = [
  { value: 'differ', label: 'Differ' },
  { value: 'a-better', label: 'A better' },
  { value: 'b-better', label: 'B better' },
  { value: 'both-wrong', label: 'Both wrong' },
];

/** The comparison of two runs (`?a=&b=`): B against A, then the questions they answered differently (`?q=` opens one). */
export function ComparePage() {
  const [params, setParams] = useSearchParams();
  const a = Number(params.get('a'));
  const b = Number(params.get('b'));
  useEffect(() => {
    startQualitySync();
    void useQuality.getState().load();
  }, []);
  const runA = useRunData(a);
  const runB = useRunData(b);
  const [questionRef, reveal] = useReveal<HTMLDivElement>();
  const comparison = useComparison(
    a,
    b,
    comparisonVersion(
      { status: runA.run?.status, outcomes: runA.outcomes },
      { status: runB.run?.status, outcomes: runB.outcomes },
    ),
  );
  const [filter, setFilter] = useState<CompareFilter>('differ');

  const rows = useMemo(
    () =>
      runA.outcomes && runB.outcomes ? compareRows(questionRows(runA.outcomes), questionRows(runB.outcomes)) : null,
    [runA.outcomes, runB.outcomes],
  );
  const counts = rows && compareCounts(rows);
  const shown = rows ? filterCompare(rows, filter) : [];
  const asked = params.get('q');
  const selected = shown.some((r) => r.questionId === asked) ? asked : (shown[0]?.questionId ?? null);
  const open = shown.find((r) => r.questionId === selected);
  const onSelect = (q: string) =>
    setParams(
      (p) => {
        p.set('q', q);
        return p;
      },
      { replace: true },
    );

  // The comparison is asked once both outcome lists are read: one that cannot be read stops the page.
  const outcomesError = runA.outcomes && runB.outcomes ? null : (runA.outcomesError ?? runB.outcomesError);
  const error =
    comparison.error ?? runA.error ?? runB.error ?? (outcomesError && `Could not read the questions: ${outcomesError}`);
  if (error) {
    return (
      <div className="flex flex-col gap-4">
        <BackLink />
        <GlassCard>
          <p className="text-sm">{error}</p>
        </GlassCard>
      </div>
    );
  }
  if (!runA.run || !runB.run || !comparison.value) {
    return (
      <div className="flex flex-col gap-4">
        <BackLink />
        <Skeleton className="h-64" />
      </div>
    );
  }
  const { value } = comparison;

  return (
    <div className="flex flex-col gap-4">
      <BackLink />
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-3xl font-semibold tracking-tight">
          {QUALITY_CATALOGUE[runA.run.benchmark].label} · #{a} against #{b}
        </h1>
        <Button
          variant="outline"
          size="sm"
          nativeButton={false}
          render={<Link to={`/quality/compare?a=${b}&b=${a}`} />}
        >
          <ArrowLeftRight /> Swap A and B
        </Button>
      </div>
      <div className="grid grid-cols-1 items-start gap-4 lg:grid-cols-[1fr_1fr_1.25fr]">
        <RunSummary side="A" run={runA.run} />
        <RunSummary side="B" run={runB.run} />
        <CompareVerdict comparison={value} counts={counts} />
      </div>
      {(value.samplingDiffers || value.datasetDiffers) && (
        <div className="flex flex-col gap-1 rounded-lg border border-tone-amber/40 bg-tone-amber/10 px-3 py-2 text-sm">
          {value.samplingDiffers && <Warning>{"These runs didn't use the same sampling settings."}</Warning>}
          {value.datasetDiffers && <Warning>These runs used different versions of the dataset.</Warning>}
        </div>
      )}
      <GlassCard title="Questions" icon={ListChecks}>
        {rows === null || counts === null ? (
          <Skeleton className="h-64" />
        ) : (
          <div className="grid grid-cols-1 items-start gap-6 lg:grid-cols-[330px_minmax(0,1fr)]">
            <div className="flex min-w-0 flex-col gap-3">
              <fieldset className="flex min-w-0 flex-wrap gap-1.5" aria-label="Filter by difference">
                {FILTERS.map((f) => (
                  <FilterChip
                    key={f.value}
                    pressed={filter === f.value}
                    onClick={() => setFilter(f.value)}
                    label={f.label}
                    count={counts[f.value]}
                  />
                ))}
              </fieldset>
              <RowList
                rows={shown}
                keyOf={(row) => row.questionId}
                selected={selected}
                onSelect={onSelect}
                onOpen={reveal}
                label="Questions"
                empty="No question matches this filter."
              >
                {(row) => <CompareRowContent row={row} />}
              </RowList>
            </div>
            <div ref={questionRef} className={OPEN_QUESTION}>
              {open ? (
                <CompareQuestion key={open.questionId} a={runA.run} b={runB.run} row={open} />
              ) : (
                <p className="text-sm text-muted-foreground">Pick a question to read both replies.</p>
              )}
            </div>
          </div>
        )}
      </GlassCard>
    </div>
  );
}

/** The comparison of two runs, read again when `version` (their status and progress) changes. */
function useComparison(
  a: number,
  b: number,
  version: string | null,
): { value: QualityComparison | null; error: string | null } {
  const [state, setState] = useState<{ key: string; value: QualityComparison | null; error: string | null } | null>(
    null,
  );
  const key = `${a}/${b}`;
  useEffect(() => {
    if (version === null) return;
    let current = true;
    call((api) => api.quality.compare({ query: { a, b } })).then(
      (value) => current && setState({ key: `${a}/${b}`, value, error: null }),
      (e: unknown) => current && setState({ key: `${a}/${b}`, value: null, error: errorMessage(e) }),
    );
    return () => {
      current = false;
    };
  }, [a, b, version]);
  return state?.key === key ? { value: state.value, error: state.error } : { value: null, error: null };
}

function RunSummary({ side, run }: { side: 'A' | 'B'; run: QualityRun }) {
  return (
    <GlassCard>
      <div className="flex flex-col gap-3">
        <div className="flex items-center justify-between gap-2">
          <span className="flex items-center gap-2 text-sm">
            <span className="flex size-6 items-center justify-center rounded-md bg-accent font-semibold text-accent-foreground">
              {side}
            </span>
            <Link to={`/quality/runs/${run.id}`} className="font-medium underline-offset-4 hover:underline">
              Run #{run.id}
            </Link>
          </span>
          <span className="text-xs text-muted-foreground">
            {STATUS_LABEL[run.status]} · <span className="num">{formatShortDate(run.createdAt)}</span>
          </span>
        </div>
        <div className="min-w-0">
          <p className="truncate font-mono text-xs" title={run.server.modelPath ?? undefined}>
            {run.server.modelPath ? stem(run.server.modelPath) : '—'}
          </p>
          <p className="truncate text-xs text-muted-foreground">{run.server.profileName ?? 'External server'}</p>
        </div>
        <div className="flex items-baseline gap-2">
          <span className="num text-3xl font-semibold tracking-tight">{formatScore(run.score)}</span>
          <span className="num text-xs text-muted-foreground">{formatHalfWidth(run.low, run.high)}</span>
        </div>
        <ScoreInterval score={run.score} low={run.low} high={run.high} />
      </div>
    </GlassCard>
  );
}

function Warning({ children }: { children: string }) {
  return (
    <p className="flex items-center gap-2">
      <TriangleAlert className="size-4 shrink-0 text-tone-amber" aria-hidden="true" />
      {children}
    </p>
  );
}

/** What a run answered to a question in the list: its letter (one sample) or how many samples were right. */
function sideText(row: QuestionRow) {
  return row.samples.length === 1 ? (row.samples[0]?.extracted ?? '?') : correctText(row);
}

function CompareRowContent({ row }: { row: CompareRow }) {
  const side = (label: string, r: CompareRow['a']) => (
    <span
      className={cn(
        'w-12 shrink-0 font-mono',
        r.score === 1 ? 'text-tone-teal' : r.score === 0 ? 'text-tone-rose' : '',
      )}
    >
      {label} {sideText(r)}
    </span>
  );
  return (
    <>
      <span className="w-14 shrink-0 truncate font-mono text-muted-foreground">{row.questionId}</span>
      <span className="min-w-0 flex-1 truncate">{row.category ?? '—'}</span>
      {side('A', row.a)}
      {side('B', row.b)}
      <span className="shrink-0 font-mono text-muted-foreground" title="Expected">
        {row.expected}
      </span>
    </>
  );
}

/** The open question with its choices, then A's reply beside B's. */
function CompareQuestion({ a, b, row }: { a: QualityRun; b: QualityRun; row: CompareRow }) {
  const viewA = useQuestion(a.id, row.questionId, row.a.samples.map((s) => s.status).join());
  const viewB = useQuestion(b.id, row.questionId, row.b.samples.map((s) => s.status).join());
  const [tabA, setTabA] = useState(0);
  const [tabB, setTabB] = useState(0);
  const error = viewA.error ?? viewB.error;
  if (error) return <p className="text-sm text-destructive">{error}</p>;
  if (!viewA.view || !viewB.view) return <Skeleton className="h-96" />;
  const sampleA = viewA.view.samples[Math.min(tabA, viewA.view.samples.length - 1)];
  const sampleB = viewB.view.samples[Math.min(tabB, viewB.view.samples.length - 1)];
  const question = viewA.view.question ?? viewB.view.question;
  const picks: ReadonlyArray<Pick> = [
    { letter: sampleA?.extracted ?? null, label: 'A' },
    { letter: sampleB?.extracted ?? null, label: 'B' },
  ];

  return (
    <div className="flex min-w-0 flex-col gap-4">
      <div className="flex flex-wrap items-center gap-x-3 text-xs text-muted-foreground">
        <span className="font-mono text-foreground">#{row.questionId}</span>
        {row.category && <span>{row.category}</span>}
      </div>
      {question === null ? (
        <p className="rounded-lg border border-border bg-well px-3 py-2 text-sm text-muted-foreground">
          {"Question not available. These runs' dataset version is no longer on this machine."}
        </p>
      ) : (
        <QuestionText question={question} picks={picks} />
      )}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        {[
          { label: 'A', view: viewA.view, sample: sampleA, tab: tabA, onTab: setTabA },
          { label: 'B', view: viewB.view, sample: sampleB, tab: tabB, onTab: setTabB },
        ].map((side) => (
          <div key={side.label} className="flex min-w-0 flex-col gap-2">
            <SampleLine title={side.label} category={null} sample={side.sample} />
            <SampleTabs samples={side.view.samples} tab={side.tab} onTab={side.onTab} />
            {side.sample && (
              <ReplyView
                key={`${side.label}/${side.sample.sample}`}
                content={side.sample.content}
                status={side.sample.status}
              />
            )}
          </div>
        ))}
      </div>
    </div>
  );
}

function BackLink() {
  return (
    <Link
      to="/quality"
      className="flex w-fit items-center gap-1.5 text-sm text-muted-foreground underline-offset-4 hover:text-foreground hover:underline"
    >
      <ArrowLeft className="size-4" /> Quality
    </Link>
  );
}
