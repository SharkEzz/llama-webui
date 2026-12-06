// Fakes of the quality benchmarks' datasets, for the tests of `quality/`: the datasets server's `rows` endpoint (an
// invented MMLU-Pro of 300 questions) and the small helpers of a stub handler that the server's own rules would refuse
// (`JSON`, timers). Plain Node, like the other fakes of `testing/`.
import type { IncomingMessage, ServerResponse } from 'node:http';

/** What a stub handler is given. */
export type Handler = (req: IncomingMessage, res: ServerResponse) => void;

/** A request a stub saw. */
export interface Seen {
  readonly url: string;
  readonly authorization: string | undefined;
}

/** `req` as a `Seen`. */
export const seenOf = (req: IncomingMessage): Seen => ({
  url: req.url ?? '',
  authorization: req.headers.authorization,
});

/** The rows of the invented MMLU-Pro. */
export const MMLU_TOTAL = 300;

/** The row `n` of the invented MMLU-Pro: id `1000 + n`, four options (one is `N/A` on every third), the last is right. */
export const mmluRow = (n: number) => ({
  row_idx: n,
  row: {
    question_id: 1000 + n,
    question: `Invented question ${n}?`,
    options: n % 3 === 0 ? ['opt a', 'N/A', 'opt c', 'opt d'] : ['opt a', 'opt b', 'opt c', 'opt d'],
    answer: 'D',
    answer_index: 3,
    category: n % 2 === 0 ? 'invented a' : 'invented b',
    src: 'invented',
  },
});

/** The text of `value` as JSON. */
export const jsonText = (value: unknown): string => JSON.stringify(value);

/** A 200 whose body is `value` as JSON. */
export const jsonReply = (res: ServerResponse, value: unknown): void => {
  res.writeHead(200, { 'content-type': 'application/json' }).end(jsonText(value));
};

/** A page of the rows endpoint: `rows` out of `total`. */
export const rowsReply = (res: ServerResponse, rows: ReadonlyArray<unknown>, total: number): void =>
  jsonReply(res, { rows, num_rows_total: total });

/** `offset` of a request to the rows endpoint. */
export const offsetOf = (url: string): number => Number(new URL(url, 'http://stub').searchParams.get('offset'));

/** A failure a stub page answers: its status, and the headers it adds (`retry-after`). */
export interface Failure {
  readonly status: number;
  readonly headers?: Record<string, string>;
}

/**
 * The rows endpoint of the invented MMLU-Pro: the page asked for, 100 rows by default. `fail(offset, attempt)` gives
 * the status (or the status and headers) that page answers instead (`attempt` counts the requests of that very URL,
 * the current one included).
 */
export const rowsHandler =
  (
    seen: Array<Seen>,
    fail: (offset: number, attempt: number) => number | Failure | undefined = () => undefined,
    total: number = MMLU_TOTAL,
  ): Handler =>
  (req, res) => {
    seen.push(seenOf(req));
    const url = req.url ?? '';
    const offset = offsetOf(url);
    const attempt = seen.filter((s) => s.url === url).length;
    const failure = fail(offset, attempt);
    if (failure !== undefined) {
      const { status, headers } = typeof failure === 'number' ? { status: failure, headers: {} } : failure;
      res.writeHead(status, headers).end('{"error":"invented"}');
      return;
    }
    const length = Number(new URL(url, 'http://stub').searchParams.get('length'));
    const count = Math.max(0, Math.min(length, total - offset));
    rowsReply(
      res,
      Array.from({ length: count }, (_, i) => mmluRow(offset + i)),
      total,
    );
  };

/** Runs `run` after `ms` (a stub that answers late). */
export const later = (ms: number, run: () => void): void => {
  setTimeout(run, ms);
};
