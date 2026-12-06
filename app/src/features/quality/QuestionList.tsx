import { ChevronLeft, ChevronRight } from 'lucide-react';
import { type KeyboardEvent, useRef } from 'react';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/Select';
import { Button } from '@/components/ui/button';
import { formatInt } from '@/lib/format';
import { cn } from '@/lib/utils';
import { OUTCOME_LOOK, OUTCOMES } from './outcomes';
import { chipCounts, type OutcomeFilter, type QuestionRow } from './rows';

/** Questions on a page of the list. */
export const PAGE_SIZE = 50;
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
  readonly samples: number;
}

/**
 * The questions of a run, one row each, by outcome and subject; ↑ ↓ move the selection (and the page with it). Only
 * the selected row is in the Tab order: the arrows move inside the list.
 */
export function QuestionList(props: QuestionListProps) {
  const { shown, selected } = props;
  const counts = chipCounts(props.rows);
  const subjects = [...new Set(props.rows.map((r) => r.category).filter((c) => c !== null))].toSorted();
  const index = shown.findIndex((r) => r.questionId === selected);
  const page = Math.max(0, Math.floor(Math.max(0, index) / PAGE_SIZE));
  const pages = Math.max(1, Math.ceil(shown.length / PAGE_SIZE));
  const onPage = shown.slice(page * PAGE_SIZE, (page + 1) * PAGE_SIZE);
  const list = useRef<HTMLUListElement>(null);

  const buttonOf = (questionId: string) =>
    list.current?.querySelector<HTMLButtonElement>(`[data-question="${CSS.escape(questionId)}"]`) ?? null;
  const select = (i: number, focus: boolean) => {
    const row = shown[i];
    if (!row) return;
    props.onSelect(row.questionId);
    if (!focus) return;
    // On this page: focused now, so a key pressed again at once moves on from it. On another: after its render.
    const button = buttonOf(row.questionId);
    if (button) button.focus();
    else requestAnimationFrame(() => buttonOf(row.questionId)?.focus());
  };
  const onKeyDown = (e: KeyboardEvent<HTMLButtonElement>) => {
    const step = e.key === 'ArrowDown' ? 1 : e.key === 'ArrowUp' ? -1 : 0;
    if (step === 0) return;
    e.preventDefault();
    // From the row that has the focus: the selection of a key pressed just before may not be rendered yet.
    const from = shown.findIndex((r) => r.questionId === e.currentTarget.dataset.question);
    select(Math.min(shown.length - 1, Math.max(0, (from === -1 ? index : from) + step)), true);
  };

  const chip = (value: OutcomeFilter, label: string, dot?: string) => (
    <button
      key={value}
      type="button"
      aria-pressed={props.outcome === value}
      onClick={() => props.onFilter({ outcome: value, category: props.category })}
      className={cn(
        'flex items-center gap-1.5 rounded-md border px-2 py-0.5 num text-xs transition-colors focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none',
        props.outcome === value
          ? 'border-primary/50 bg-accent text-accent-foreground'
          : 'border-border bg-well text-muted-foreground hover:bg-muted',
      )}
    >
      {dot && <span className={cn('size-1.5 rounded-full', dot)} aria-hidden="true" />}
      {label} <span className="font-medium text-foreground">{formatInt(counts[value])}</span>
    </button>
  );

  return (
    <div className="flex min-w-0 flex-col gap-3">
      <div className="flex flex-wrap gap-1.5" role="group" aria-label="Filter by outcome">
        {chip('all', 'All')}
        {OUTCOMES.map((o) =>
          counts[o] === 0 && o !== 'wrong' ? null : chip(o, OUTCOME_LOOK[o].label, OUTCOME_LOOK[o].dot),
        )}
      </div>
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

      {shown.length === 0 ? (
        <p className="py-6 text-center text-sm text-muted-foreground">No question matches these filters.</p>
      ) : (
        <ul ref={list} aria-label="Questions" className="flex flex-col gap-0.5">
          {onPage.map((row) => {
            const current = row.questionId === selected;
            return (
              <li key={row.questionId}>
                <button
                  type="button"
                  data-question={row.questionId}
                  aria-current={current ? 'true' : undefined}
                  tabIndex={current || (selected === null && row === onPage[0]) ? 0 : -1}
                  onClick={() => props.onSelect(row.questionId)}
                  onKeyDown={onKeyDown}
                  className={cn(
                    'flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-xs transition-colors focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none',
                    current ? 'bg-accent text-accent-foreground' : 'hover:bg-muted',
                  )}
                >
                  <RowOutcome row={row} samples={props.samples} />
                  <span className="w-14 shrink-0 truncate font-mono text-muted-foreground">{row.questionId}</span>
                  <span className="min-w-0 flex-1 truncate">{row.category ?? '—'}</span>
                  <span className="shrink-0 font-mono text-muted-foreground">
                    {row.samples.length === 1 ? `${row.samples[0]?.extracted ?? '?'} / ${row.expected}` : row.expected}
                  </span>
                </button>
              </li>
            );
          })}
        </ul>
      )}

      {pages > 1 && (
        <div className="flex items-center justify-between gap-2 text-xs text-muted-foreground">
          <Button
            variant="ghost"
            size="icon-xs"
            aria-label="Previous page"
            disabled={page === 0}
            onClick={() => select((page - 1) * PAGE_SIZE, false)}
          >
            <ChevronLeft />
          </Button>
          <span className="num">
            {formatInt(page * PAGE_SIZE + 1)}–{formatInt(Math.min(shown.length, (page + 1) * PAGE_SIZE))} of{' '}
            {formatInt(shown.length)}
          </span>
          <Button
            variant="ghost"
            size="icon-xs"
            aria-label="Next page"
            disabled={page >= pages - 1}
            onClick={() => select((page + 1) * PAGE_SIZE, false)}
          >
            <ChevronRight />
          </Button>
        </div>
      )}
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
        {look.label === 'Errors' ? 'Error' : look.label}
      </span>
    );
  }
  return (
    <span className="w-20 shrink-0 num text-muted-foreground">
      {row.correct}/{row.samples.length} correct
    </span>
  );
}
