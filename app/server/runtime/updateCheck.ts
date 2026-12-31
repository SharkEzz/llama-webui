import { UPDATE_CHECK_HOURS } from '@llama-webui/shared';
import { type Duration, Option } from 'effect';

/** How long the last check for updates is good for, and how long a failed one waits before the next look asks again. */
export const CHECK_FRESH: Duration.Input = `${UPDATE_CHECK_HOURS} hours`;
export const CHECK_FAILED: Duration.Input = '5 minutes';

/** The times (ms) of the last answer and of the last failure, none when there was none. */
export interface LastCheck {
  readonly answered: Option.Option<number>;
  readonly failed: Option.Option<number>;
}

/** Whether both are old enough to ask again without being told to. */
export const isCheckDue = (options: {
  readonly last: LastCheck;
  readonly freshMs: number;
  readonly failedMs: number;
  readonly now: number;
}): boolean => {
  const { last, now } = options;
  const passed = (at: Option.Option<number>, ms: number) => Option.isNone(at) || now - at.value >= ms;
  return passed(last.answered, options.freshMs) && passed(last.failed, options.failedMs);
};
