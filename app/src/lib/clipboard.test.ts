import { toast } from 'sonner';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { copy } from './clipboard';

const writeText = vi.fn<(text: string) => Promise<void>>();

beforeEach(() => {
  vi.stubGlobal('window', { isSecureContext: true });
  vi.stubGlobal('navigator', { clipboard: { writeText } });
  writeText.mockResolvedValue(undefined);
  vi.spyOn(toast, 'success').mockReturnValue(1);
  vi.spyOn(toast, 'error').mockReturnValue(1);
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  writeText.mockReset();
});

/** A page outside a secure context: no `navigator.clipboard`, `execCommand` answers `ok`. */
const overHttp = (ok: boolean) => {
  vi.stubGlobal('window', { isSecureContext: false });
  vi.stubGlobal('navigator', {});
  vi.stubGlobal('document', {
    createElement: () => ({ style: {}, select: () => {}, remove: () => {} }),
    body: { appendChild: () => {} },
    execCommand: () => ok,
  });
};

test('copy: the text is copied, and said only when asked', async () => {
  expect(await copy('a')).toBe(true);
  expect(toast.success).not.toHaveBeenCalled();
  expect(await copy('b', 'Path copied')).toBe(true);
  expect(writeText.mock.calls).toEqual([['a'], ['b']]);
  expect(toast.success).toHaveBeenCalledExactlyOnceWith('Path copied');
  expect(toast.error).not.toHaveBeenCalled();
});

test('copy: a refused copy shows its error, never the message of a success', async () => {
  writeText.mockRejectedValue(new Error('Write permission denied.'));
  expect(await copy('a', 'Path copied')).toBe(false);
  expect(toast.error).toHaveBeenCalledExactlyOnceWith('Write permission denied.');
  expect(toast.success).not.toHaveBeenCalled();
});

test('copy: outside a secure context, by execCommand, its refusal shown too', async () => {
  overHttp(true);
  expect(await copy('a')).toBe(true);
  overHttp(false);
  expect(await copy('a')).toBe(false);
  expect(toast.error).toHaveBeenCalledExactlyOnceWith('copy refused by the browser');
});
