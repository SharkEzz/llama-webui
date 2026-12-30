import { FilterChip } from '@/components/FilterChip';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/Select';
import { plural } from '@/lib/format';
import { cn } from '@/lib/utils';
import { OUTCOME_LOOK, OUTCOMES } from './outcomes';
import { RowList } from './RowList';
import { chipCounts, correctText, errorsOf, type OutcomeFilter, type QuestionRow } from './rows';

const ANY = '__any__';

interface QuestionListProps {
  /** Every question of the run, for the counts of the chips and the subjects. */
  readonly rows: ReadonlyArray<QuestionRow>;
  /** The questions the filters keep. */
  readonly shown: ReadonlyArray<QuestionRow>;
  readonly outcome: OutcomeFilter;
  readonly category: string | null;
  readonly onFilter: (filter: { outcome: OutcomeFilter; category: string | null }) => void;
  readonly selected: string | null;
  readonly onSelect: (questionId: string) => void;
  /** A question clicked: the page brings it into view when it sits below the list. */
  readonly onOpen?: (questionId: string) => void;
  readonly samples: number;
}

/** The questions of a run, one row each, filtered by outcome and subject. */
export function QuestionList(props: QuestionListProps) {
  const counts = chipCounts(props.rows);
  const subjects = [...new Set(props.rows.map((r) => r.category).filter((c) => c !== null))].toSorted();
  const chip = (value: OutcomeFilter, label: string, dot?: string) => (
    <FilterChip
      key={value}
      pressed={props.outcome === value}
      onClick={() => props.onFilter({ outcome: value, category: props.category })}
      label={label}
      count={counts[value]}
      dot={dot}
    />
  );

  return (
    <div className="flex min-w-0 flex-col gap-3">
      <fieldset className="flex min-w-0 flex-wrap gap-1.5" aria-label="Filter by outcome">
        {chip('all', 'All')}
        {OUTCOMES.map((o) =>
          counts[o] === 0 && o !== 'wrong' ? null : chip(o, OUTCOME_LOOK[o].label, OUTCOME_LOOK[o].dot),
        )}
      </fieldset>
      {subjects.length > 0 && (
        <Select
          items={[{ value: ANY, label: 'All subjects' }, ...subjects.map((s) => ({ value: s, label: s }))]}
          value={props.category ?? ANY}
          onValueChange={(v) =>
            v !== null && props.onFilter({ outcome: props.outcome, category: v === ANY ? null : v })
          }
        >
          <SelectTrigger className="w-full" aria-label="Subject">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value={ANY}>All subjects</SelectItem>
            {subjects.map((s) => (
              <SelectItem key={s} value={s}>
                {s}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      )}
      <RowList
        rows={props.shown}
        keyOf={(row) => row.questionId}
        selected={props.selected}
        onSelect={props.onSelect}
        onOpen={props.onOpen}
        label="Questions"
        empty="No question matches these filters."
      >
        {(row) => (
          <>
            <RowOutcome row={row} samples={props.samples} />
            <span className="w-14 shrink-0 truncate font-mono text-muted-foreground">{row.questionId}</span>
            <span className="min-w-0 flex-1 truncate">{row.category ?? '—'}</span>
            <span className="shrink-0 font-mono text-muted-foreground">
              {row.samples.length === 1 ? `${row.samples[0]?.extracted ?? '?'} / ${row.expected}` : row.expected}
            </span>
          </>
        )}
      </RowList>
    </div>
  );
}

/** One sample: its outcome as a dot and a word; several: how many were right. */
function RowOutcome({ row, samples }: { row: QuestionRow; samples: number }) {
  const only = row.samples[0];
  if (samples === 1 && only) {
    const look = OUTCOME_LOOK[only.status];
    return (
      <span className={cn('flex w-20 shrink-0 items-center gap-1.5', look.text)}>
        <span className={cn('size-1.5 rounded-full', look.dot)} aria-hidden="true" />
        {only.status === 'error' ? 'Error' : look.label}
      </span>
    );
  }
  const errors = errorsOf(row);
  const failed = plural(errors, '1 failed request', `${errors} failed requests`);
  return (
    <span
      className="w-20 shrink-0 num text-muted-foreground"
      title={errors > 0 ? `Out of the score: ${failed}` : undefined}
    >
      {correctText(row)} correct
      {errors > 0 && <span className="sr-only">, {failed} out of the score</span>}
    </span>
  );
}
