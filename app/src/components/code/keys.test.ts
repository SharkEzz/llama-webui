import { assert, describe, it } from 'vitest';
import { isFormatKey } from './keys';

const keys = { altKey: true, shiftKey: true, ctrlKey: false, metaKey: false };

describe('isFormatKey', () => {
  it.each([
    ['counts on Linux and Windows', { ...keys, key: 'F', code: 'KeyF' }, true],
    ['counts on macOS, where Alt types a character', { ...keys, key: 'Ï', code: 'KeyF' }, true],
    ['counts on a layout with F elsewhere', { ...keys, key: 'F', code: 'KeyU' }, true],
    ['does not count on a layout with another letter on the F key', { ...keys, key: 'U', code: 'KeyF' }, false],
    ['does not count without Shift', { ...keys, shiftKey: false, key: 'ƒ', code: 'KeyF' }, false],
    ['does not count with Ctrl', { ...keys, ctrlKey: true, key: 'F', code: 'KeyF' }, false],
    ['does not count with Cmd', { ...keys, metaKey: true, key: 'F', code: 'KeyF' }, false],
  ] as const)('Shift+Alt+F %s', (_, event, expected) => assert.strictEqual(isFormatKey(event), expected));
});
