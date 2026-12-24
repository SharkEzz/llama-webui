import { QUALITY_CATALOGUE } from '@llama-webui/shared';
import { ArrowLeft, ListChecks } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { Link, useParams, useSearchParams } from 'react-router';
import { GlassCard } from '@/components/glass/GlassCard';
import { Skeleton } from '@/components/ui/skeleton';
import { formatInt, plural } from '@/lib/format';
import { startQualitySync, useQuality } from '@/lib/quality';
import { QuestionList } from './QuestionList';
import { QuestionView } from './QuestionView';
import { filterRows, type OutcomeFilter, questionRows } from './rows';
import { RunConfig } from './RunConfig';
import { RunHeader } from './RunHeader';
import { OPEN_QUESTION, useReveal } from './useReveal';
import { useRunData } from './useRunData';

/** A run: its score and what produced it, then its questions, one open beside the list (`?q=` links one). */
export function RunPage() {
  const id = Number(useParams().id);
  useEffect(() => {
    startQualitySync();
    void useQuality.getState().load();
  }, []);
  const { run, outcomes, outcomesError, error } = useRunData(id);
  const [params, setParams] = useSearchParams();
  const [questionRef, reveal] = useReveal<HTMLDivElement>();
  const [filter, setFilter] = useState<{ outcome: OutcomeFilter; category: string | null }>({
    outcome: 'all',
    category: null,
  });

  const rows = useMemo(() => questionRows(outcomes ?? []), [outcomes]);
  const shown = filterRows(rows, filter);
  const asked = params.get('q');
  // The question in the URL while the filters keep it, else the first one they keep.
  const selected = shown.some((r) => r.questionId === asked) ? asked : (shown[0]?.questionId ?? null);
  const open = rows.find((r) => r.questionId === selected);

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
  if (!run) {
    return (
      <div className="flex flex-col gap-4">
        <BackLink />
        <Skeleton className="h-64" />
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-4">
      <BackLink />
      <h1 className="text-3xl font-semibold tracking-tight">
        {QUALITY_CATALOGUE[run.benchmark].label} · {formatInt(run.size)} {plural(run.size, 'question')}
      </h1>
      <div className="grid grid-cols-1 items-start gap-4 lg:grid-cols-[1.1fr_1fr]">
        <RunHeader run={run} />
        <RunConfig run={run} />
      </div>
      <GlassCard title="Questions" icon={ListChecks}>
        {outcomes === null ? (
          outcomesError ? (
            <p className="text-sm text-destructive">Could not read the questions: {outcomesError}</p>
          ) : (
            <Skeleton className="h-64" />
          )
        ) : rows.length === 0 ? (
          <p className="py-6 text-center text-sm text-muted-foreground">No question answered yet.</p>
        ) : (
          <div className="grid grid-cols-1 items-start gap-6 lg:grid-cols-[330px_minmax(0,1fr)]">
            <QuestionList
              rows={rows}
              shown={shown}
              outcome={filter.outcome}
              category={filter.category}
              onFilter={setFilter}
              selected={selected}
              samples={run.samples}
              onSelect={(q) => setParams({ q }, { replace: true })}
              onOpen={reveal}
            />
            <div ref={questionRef} className={OPEN_QUESTION}>
              {open ? (
                <QuestionView
                  key={open.questionId}
                  runId={run.id}
                  questionId={open.questionId}
                  version={open.samples.map((s) => s.status).join()}
                />
              ) : (
                <p className="text-sm text-muted-foreground">Pick a question to read it.</p>
              )}
            </div>
          </div>
        )}
      </GlassCard>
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
