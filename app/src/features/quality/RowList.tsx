import { ChevronLeft, ChevronRight } from 'lucide-react';
import { type KeyboardEvent, type ReactNode, useLayoutEffect, useRef } from 'react';
import { Button } from '@/components/ui/button';
import { formatInt } from '@/lib/format';
import { cn } from '@/lib/utils';

/** Rows on a page of the list. */
export const PAGE_SIZE = 50;

interface RowListProps<T> {
  /** The rows the filters keep, in order. */
  readonly rows: ReadonlyArray<T>;
  readonly keyOf: (row: T) => string;
  readonly selected: string | null;
  readonly onSelect: (key: string) => void;
  /** A row clicked (not reached by the arrows): the page may bring what it opens into view. */
  readonly onOpen?: ((key: string) => void) | undefined;
  /** The list's accessible name. */
  readonly label: string;
  /** What the list says when the filters keep nothing. */
  readonly empty: string;
  /** A row's content, inside its button. */
  readonly children: (row: T) => ReactNode;
}

/**
 * A paged list of rows, one selected: ↑ ↓ move the selection (and the page with it). Only the selected row is in the
 * Tab order: the arrows move inside the list.
 */
export function RowList<T>({ rows, keyOf, selected, onSelect, onOpen, label, empty, children }: RowListProps<T>) {
  const index = rows.findIndex((r) => keyOf(r) === selected);
  const page = Math.floor(Math.max(0, index) / PAGE_SIZE);
  const pages = Math.max(1, Math.ceil(rows.length / PAGE_SIZE));
  const onPage = rows.slice(page * PAGE_SIZE, (page + 1) * PAGE_SIZE);
  const list = useRef<HTMLUListElement>(null);
  // A row of another page to focus once that page is rendered.
  const pendingFocus = useRef<string | null>(null);

  const buttonOf = (key: string) =>
    list.current?.querySelector<HTMLButtonElement>(`[data-row="${CSS.escape(key)}"]`) ?? null;
  const select = (i: number, focus: boolean) => {
    const row = rows[i];
    if (row === undefined) return;
    const key = keyOf(row);
    onSelect(key);
    if (!focus) return;
    // On this page: focused now, so a key pressed again at once moves on from it. On another: once it is rendered.
    const button = buttonOf(key);
    if (button) button.focus();
    else pendingFocus.current = key;
  };
  // Without dependencies: after every render, until the row of the page it waits for is there.
  useLayoutEffect(() => {
    if (pendingFocus.current === null) return;
    const button = buttonOf(pendingFocus.current);
    if (button) {
      pendingFocus.current = null;
      button.focus();
    }
  });
  const onKeyDown = (e: KeyboardEvent<HTMLButtonElement>) => {
    const step = e.key === 'ArrowDown' ? 1 : e.key === 'ArrowUp' ? -1 : 0;
    if (step === 0) return;
    e.preventDefault();
    // From the row that has the focus: the selection of a key pressed just before may not be rendered yet.
    const from = rows.findIndex((r) => keyOf(r) === e.currentTarget.dataset.row);
    select(Math.min(rows.length - 1, Math.max(0, (from === -1 ? index : from) + step)), true);
  };

  if (rows.length === 0) return <p className="py-6 text-center text-sm text-muted-foreground">{empty}</p>;
  return (
    <>
      <ul ref={list} aria-label={label} className="flex flex-col gap-0.5">
        {onPage.map((row) => {
          const key = keyOf(row);
          const current = key === selected;
          return (
            <li key={key}>
              <button
                type="button"
                data-row={key}
                aria-current={current ? 'true' : undefined}
                tabIndex={current || (index === -1 && row === onPage[0]) ? 0 : -1}
                onClick={() => {
                  onSelect(key);
                  onOpen?.(key);
                }}
                onKeyDown={onKeyDown}
                className={cn(
                  'flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-xs transition-colors focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none',
                  current ? 'bg-accent text-accent-foreground' : 'hover:bg-muted',
                )}
              >
                {children(row)}
              </button>
            </li>
          );
        })}
      </ul>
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
            {formatInt(page * PAGE_SIZE + 1)}–{formatInt(Math.min(rows.length, (page + 1) * PAGE_SIZE))} of{' '}
            {formatInt(rows.length)}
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
    </>
  );
}

/** A chip of a filter, with its count. */
export function FilterChip({
  pressed,
  onClick,
  label,
  count,
  dot,
}: {
  pressed: boolean;
  onClick: () => void;
  label: string;
  count: number;
  dot?: string | undefined;
}) {
  return (
    <button
      type="button"
      aria-pressed={pressed}
      onClick={onClick}
      className={cn(
        'flex items-center gap-1.5 rounded-md border px-2 py-0.5 num text-xs transition-colors focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none',
        pressed
          ? 'border-primary/50 bg-accent text-accent-foreground'
          : 'border-border bg-well text-muted-foreground hover:bg-muted',
      )}
    >
      {dot && <span className={cn('size-1.5 rounded-full', dot)} aria-hidden="true" />}
      {label} <span className="font-medium text-foreground">{formatInt(count)}</span>
    </button>
  );
}
