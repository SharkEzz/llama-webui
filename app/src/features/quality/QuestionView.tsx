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
      <SampleLine title={`#${questionId}`} category={view.question?.category ?? null} sample={sample} />
      {view.question === null ? (
        <p className="rounded-lg border border-border bg-well px-3 py-2 text-sm text-muted-foreground">
          {QUESTION_MISSING}
        </p>
      ) : (
        <QuestionText question={view.question} picks={[{ letter: sample?.extracted ?? null, label: 'Model' }]} />
      )}
      <SampleTabs samples={view.samples} tab={tab} onTab={setTab} />
      {sample && <ReplyView key={`${questionId}/${sample.sample}`} content={sample.content} status={sample.status} />}
    </div>
  );
}

/** A sample's line: whose it is, the subject, its tokens and time, and its outcome in a badge. */
export function SampleLine({
  title,
  category,
  sample,
}: {
  title: string;
  category: string | null;
  sample: QualityItem | undefined;
}) {
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
      <span className="font-mono text-foreground">{title}</span>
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

/** The tabs of a question's samples, with each one's outcome; nothing for a single sample. */
export function SampleTabs({
  samples,
  tab,
  onTab,
}: {
  samples: ReadonlyArray<QualityItem>;
  tab: number;
  onTab: (tab: number) => void;
}) {
  if (samples.length < 2) return null;
  return (
    <Tabs value={tab} onValueChange={(v: number) => onTab(v)}>
      <TabsList>
        {samples.map((s, i) => (
          <TabsTrigger key={s.sample} value={i}>
            Sample {s.sample + 1}
            <span className={cn('size-1.5 rounded-full', OUTCOME_LOOK[s.status].dot)} aria-hidden="true" />
            <span className="sr-only">{OUTCOME_LOOK[s.status].label}</span>
          </TabsTrigger>
        ))}
      </TabsList>
    </Tabs>
  );
}

/** A letter a reply chose, and whose reply it is (“Model”, “A”, “B”). */
export interface Pick {
  readonly letter: string | null;
  readonly label: string;
}

/**
 * The question as asked: its text, then its choices with their letters, the expected one and each reply's labelled
 * in words as well as in colour.
 */
export function QuestionText({ question, picks }: { question: QualityQuestion; picks: ReadonlyArray<Pick> }) {
  return (
    <div className="flex flex-col gap-3">
      <p className="text-sm leading-6 whitespace-pre-wrap">{question.text}</p>
      <ol className="flex flex-col gap-1">
        {question.choices.map((choice, i) => {
          const letter = question.letters[i] ?? '';
          const expected = letter === question.expected;
          const by = picks.filter((p) => p.letter === letter).map((p) => p.label);
          const labels = [...(expected ? ['Expected'] : []), ...by];
          return (
            <li
              key={letter}
              className={cn(
                'flex items-start gap-2.5 rounded-md border px-2.5 py-1.5 text-sm',
                expected
                  ? 'border-tone-teal/50 bg-tone-teal/10'
                  : by.length > 0
                    ? 'border-tone-rose/50 bg-tone-rose/10'
                    : 'border-transparent',
              )}
            >
              <span className="w-4 shrink-0 font-mono font-semibold">{letter}</span>
              <span className="min-w-0 flex-1 whitespace-pre-wrap">{choice}</span>
              {labels.length > 0 && (
                <span className={cn('shrink-0 text-xs font-medium', expected ? 'text-tone-teal' : 'text-tone-rose')}>
                  {labels.join(' · ')}
                </span>
              )}
            </li>
          );
        })}
      </ol>
    </div>
  );
}
