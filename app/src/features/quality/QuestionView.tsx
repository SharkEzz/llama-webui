import type { QualityItem, QualityQuestion } from '@llama-webui/shared';
import { useState } from 'react';
import { Badge } from '@/components/ui/badge';
import { Skeleton } from '@/components/ui/skeleton';
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { formatDuration, formatInt } from '@/lib/format';
import { cn } from '@/lib/utils';
import { OUTCOME_LOOK } from './outcomes';
import { ReplyView } from './ReplyView';
import { useQuestion } from './useRunData';

/** Why a question cannot be shown although it was asked. */
export const QUESTION_MISSING = "Question not available. This run's dataset version is no longer on this machine.";

/** The open question: its text, its choices (the right one and the model's marked in words too), each sample's reply. */
export function QuestionView({
  runId,
  questionId,
  version,
}: {
  runId: number;
  questionId: string;
  /** The outcomes of its samples: a change reads the question again. */
  version: string;
}) {
  const { view, error } = useQuestion(runId, questionId, version);
  const [tab, setTab] = useState(0);
  if (error) return <p className="text-sm text-destructive">{error}</p>;
  if (!view) return <Skeleton className="h-96" />;
  const sample = view.samples[Math.min(tab, view.samples.length - 1)];

  return (
    <div className="flex min-w-0 flex-col gap-4">
      <SampleLine id={questionId} category={view.question?.category ?? null} sample={sample} />
      {view.question === null ? (
        <p className="rounded-lg border border-border bg-well px-3 py-2 text-sm text-muted-foreground">
          {QUESTION_MISSING}
        </p>
      ) : (
        <Question question={view.question} extracted={sample?.extracted ?? null} />
      )}
      {view.samples.length > 1 && (
        <Tabs value={tab} onValueChange={(v: number) => setTab(v)}>
          <TabsList>
            {view.samples.map((s, i) => (
              <TabsTrigger key={s.sample} value={i}>
                Sample {s.sample + 1}
                <span className={cn('size-1.5 rounded-full', OUTCOME_LOOK[s.status].dot)} aria-hidden="true" />
                <span className="sr-only">{OUTCOME_LOOK[s.status].label}</span>
              </TabsTrigger>
            ))}
          </TabsList>
        </Tabs>
      )}
      {sample && <ReplyView key={`${questionId}/${sample.sample}`} content={sample.content} />}
    </div>
  );
}

function SampleLine({
  id,
  category,
  sample,
}: {
  id: string;
  category: string | null;
  sample: QualityItem | undefined;
}) {
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
      <span className="font-mono text-foreground">#{id}</span>
      {category && <span>{category}</span>}
      {sample && (
        <>
          {sample.tokens !== null && <span className="num">{formatInt(sample.tokens)} tokens</span>}
          <span className="num">{formatDuration(sample.durationMs)}</span>
          <Badge variant="outline" className={OUTCOME_LOOK[sample.status].text}>
            {sample.status === 'error' ? 'Error' : OUTCOME_LOOK[sample.status].label}
          </Badge>
        </>
      )}
    </div>
  );
}

/** The question as asked: its text, then its choices with their letters, the expected one and the model's labelled. */
function Question({ question, extracted }: { question: QualityQuestion; extracted: string | null }) {
  return (
    <div className="flex flex-col gap-3">
      <p className="text-sm leading-6 whitespace-pre-wrap">{question.text}</p>
      <ol className="flex flex-col gap-1">
        {question.choices.map((choice, i) => {
          const letter = question.letters[i] ?? '';
          const expected = letter === question.expected;
          const chosen = letter === extracted;
          return (
            <li
              key={letter}
              className={cn(
                'flex items-start gap-2.5 rounded-md border px-2.5 py-1.5 text-sm',
                expected
                  ? 'border-tone-teal/50 bg-tone-teal/10'
                  : chosen
                    ? 'border-tone-rose/50 bg-tone-rose/10'
                    : 'border-transparent',
              )}
            >
              <span className="w-4 shrink-0 font-mono font-semibold">{letter}</span>
              <span className="min-w-0 flex-1 whitespace-pre-wrap">{choice}</span>
              {(expected || chosen) && (
                <span className={cn('shrink-0 text-xs font-medium', expected ? 'text-tone-teal' : 'text-tone-rose')}>
                  {expected && chosen ? 'Expected · model' : expected ? 'Expected' : 'Model'}
                </span>
              )}
            </li>
          );
        })}
      </ol>
    </div>
  );
}
