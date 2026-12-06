import { itemScore, type QualityItemStatus, type QualityOutcome, type QualityRun } from '@llama-webui/shared';

/** An outcome a question can show, each counted apart: `wrong` is a wrong letter, not an unparsed or truncated answer. */
export type Outcome = QualityItemStatus;

/** One question of a run: its samples, its score (the mean of its scored samples) and the outcomes it shows. */
export interface QuestionRow {
  readonly questionId: string;
  readonly category: string | null;
  readonly expected: string;
  readonly samples: ReadonlyArray<QualityOutcome>;
  /** Null when every sample failed (`error`): the question is out of the score. */
  readonly score: number | null;
  readonly correct: number;
  readonly outcomes: ReadonlySet<Outcome>;
}

/** The questions of a run's outcomes, in their order, each with its samples. */
export function questionRows(outcomes: ReadonlyArray<QualityOutcome>): ReadonlyArray<QuestionRow> {
  const byQuestion = new Map<string, QualityOutcome[]>();
  for (const outcome of outcomes) {
    const samples = byQuestion.get(outcome.questionId);
    if (samples) samples.push(outcome);
    else byQuestion.set(outcome.questionId, [outcome]);
  }
  return Array.from(byQuestion, ([questionId, samples]): QuestionRow => {
    const scores = samples.map((s) => itemScore(s.status)).filter((s) => s !== null);
    const outcomeSet = new Set<Outcome>(samples.map((s) => s.status));
    const first = samples[0];
    return {
      questionId,
      category: first?.category ?? null,
      expected: first?.expected ?? '',
      samples,
      score: scores.length === 0 ? null : scores.reduce<number>((sum, s) => sum + s, 0) / scores.length,
      correct: samples.filter((s) => s.status === 'correct').length,
      outcomes: outcomeSet,
    };
  });
}

/** The samples of a question that failed (`error`): neither right nor wrong. */
export const errorsOf = (row: QuestionRow): number => row.samples.filter((s) => s.status === 'error').length;

/** A question's right samples over its scored ones (“1/2”), “—” when none was scored. */
export function correctText(row: QuestionRow): string {
  const scored = row.samples.length - errorsOf(row);
  return scored === 0 ? '—' : `${row.correct}/${scored}`;
}

export type OutcomeFilter = 'all' | Outcome;

/** How many questions each filter keeps. */
export function chipCounts(rows: ReadonlyArray<QuestionRow>): Record<OutcomeFilter, number> {
  const counts: Record<OutcomeFilter, number> = {
    all: rows.length,
    correct: 0,
    wrong: 0,
    unparsed: 0,
    truncated: 0,
    error: 0,
  };
  for (const row of rows) for (const outcome of row.outcomes) counts[outcome] += 1;
  return counts;
}

/** The questions with that outcome (in at least one sample) and that subject (null: any). */
export function filterRows(
  rows: ReadonlyArray<QuestionRow>,
  filter: { readonly outcome: OutcomeFilter; readonly category: string | null },
): ReadonlyArray<QuestionRow> {
  return rows.filter(
    (row) =>
      (filter.outcome === 'all' || row.outcomes.has(filter.outcome)) &&
      (filter.category === null || row.category === filter.category),
  );
}

export type CompareFilter = 'differ' | 'a-better' | 'b-better' | 'both-wrong';

/** A question both runs scored. */
export interface CompareRow {
  readonly questionId: string;
  readonly category: string | null;
  readonly expected: string;
  readonly a: QuestionRow & { readonly score: number };
  readonly b: QuestionRow & { readonly score: number };
}

const scored = (row: QuestionRow | undefined): row is QuestionRow & { readonly score: number } =>
  row !== undefined && row.score !== null;

/** The questions both runs scored (as the server's comparison counts them), in A's order. */
export function compareRows(a: ReadonlyArray<QuestionRow>, b: ReadonlyArray<QuestionRow>): ReadonlyArray<CompareRow> {
  const inB = new Map(b.map((row) => [row.questionId, row]));
  const rows: CompareRow[] = [];
  for (const rowA of a) {
    const rowB = inB.get(rowA.questionId);
    if (scored(rowA) && scored(rowB)) {
      rows.push({
        questionId: rowA.questionId,
        category: rowA.category ?? rowB.category,
        expected: rowA.expected,
        a: rowA,
        b: rowB,
      });
    }
  }
  return rows;
}

const KEEP: Record<CompareFilter, (row: CompareRow) => boolean> = {
  differ: (row) => row.a.score !== row.b.score,
  'a-better': (row) => row.a.score > row.b.score,
  'b-better': (row) => row.b.score > row.a.score,
  'both-wrong': (row) => row.a.score === 0 && row.b.score === 0,
};

export function compareCounts(rows: ReadonlyArray<CompareRow>): Record<CompareFilter, number> {
  return {
    differ: rows.filter(KEEP.differ).length,
    'a-better': rows.filter(KEEP['a-better']).length,
    'b-better': rows.filter(KEEP['b-better']).length,
    'both-wrong': rows.filter(KEEP['both-wrong']).length,
  };
}

export const filterCompare = (rows: ReadonlyArray<CompareRow>, filter: CompareFilter): ReadonlyArray<CompareRow> =>
  rows.filter(KEEP[filter]);

/** Where `value` sits on an axis from `min` to `max`, in percent, clamped to the axis. */
export const axisPct = (value: number, min: number, max: number): number =>
  Math.min(100, Math.max(0, ((value - min) / (max - min)) * 100));

/** Whether these runs can be compared: exactly two, of one benchmark and one prompt version. */
export function canCompare(
  runs: ReadonlyArray<Pick<QualityRun, 'benchmark' | 'promptVersion'>>,
): { ok: true } | { ok: false; reason: string } {
  const [a, b] = runs;
  if (runs.length !== 2 || a === undefined || b === undefined) return { ok: false, reason: 'Pick two runs' };
  if (a.benchmark !== b.benchmark) return { ok: false, reason: 'Pick two runs of the same benchmark' };
  if (a.promptVersion !== b.promptVersion) {
    return { ok: false, reason: 'These runs were asked with different prompt versions' };
  }
  return { ok: true };
}
