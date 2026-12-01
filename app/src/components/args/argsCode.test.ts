import { catalogFrom, reservedFlag, reservedFlagMessage } from '@llama-webui/shared';
import { Option } from 'effect';
import { assert, describe, it } from 'vitest';
import { acceptFlag, argsCompletion, argsDiagnostics, argsRanges, argTokens, flagHelpAt } from './argsCode';

const catalog = catalogFrom([
  {
    names: ['-c', '--ctx-size'],
    value: 'N',
    help: 'size of the prompt context (env: LLAMA_ARG_CTX_SIZE)',
    section: 'common params',
  },
  { names: ['-fa', '--flash-attn'], value: '[on|off|auto]', help: 'set Flash Attention use', section: 'common params' },
  { names: ['--port'], value: 'PORT', help: 'port to listen', section: 'server' },
]);
const refused = (arg: string) => reservedFlag(arg) !== undefined;
const issue = (arg: string) => Option.map(Option.fromUndefinedOr(reservedFlag(arg)), reservedFlagMessage);

describe('argTokens', () => {
  it('a quoted value is one token, spaces inside it included', () => {
    assert.deepStrictEqual(argTokens('-p "a b" x'), [
      { text: '-p', from: 0, to: 2 },
      { text: '"a b"', from: 3, to: 8 },
      { text: 'x', from: 9, to: 10 },
    ]);
  });
});

describe('argsRanges', () => {
  it('known, refused and unknown flags and quoted values are toned', () => {
    assert.deepStrictEqual(argsRanges('-c 8 --port 1 --nope "a b"', { catalog, refused }), [
      { from: 0, to: 2, tone: 'flag' },
      { from: 3, to: 4, tone: 'value' },
      { from: 5, to: 11, tone: 'refused' },
      { from: 12, to: 13, tone: 'value' },
      { from: 14, to: 20, tone: 'unknown' },
      { from: 21, to: 26, tone: 'string' },
    ]);
  });

  it('without a catalogue no flag is unknown, and a value after = is a value', () => {
    assert.deepStrictEqual(argsRanges('--nope=1', { catalog: null, refused }), [
      { from: 0, to: 6, tone: 'flag' },
      { from: 6, to: 8, tone: 'value' },
    ]);
  });
});

describe('argsDiagnostics', () => {
  it('a refused flag is an error with its message, an unknown one a warning', () => {
    assert.deepStrictEqual(argsDiagnostics('-c 8 --port 1 --nope', { catalog, issue }), [
      { from: 5, to: 11, severity: 'error', message: reservedFlagMessage('--port') },
      { from: 14, to: 20, severity: 'warning', message: 'Unknown to this llama-server' },
    ]);
  });

  it('an open quote is an error to the end', () => {
    const [d] = argsDiagnostics('-c "8', { catalog, issue });
    assert.deepInclude(d, { from: 3, to: 5, severity: 'error' });
    assert.match(d?.message ?? '', /^Could not parse:/);
  });
});

describe('argsCompletion', () => {
  it('completion lists the matching flags with their value and help', () => {
    const result = argsCompletion('--fl', 4, catalog);
    assert.deepInclude(result, { from: 0, to: 4 });
    assert.deepInclude(result?.options[0], {
      label: '--flash-attn',
      detail: '[on|off|auto]',
      info: 'set Flash Attention use',
    });
    assert.strictEqual(argsCompletion('--c', 3, catalog)?.options[0]?.info, 'size of the prompt context');
    assert.isNull(argsCompletion('--fl', 4, null));
    assert.isNull(argsCompletion('8', 1, catalog));
  });
});

describe('acceptFlag', () => {
  it('accepting a flag is one change and the cursor after its space (#189)', () => {
    assert.deepStrictEqual(acceptFlag('-c 8 --fl x', 5, 9, '--flash-attn'), {
      changes: { from: 5, to: 10, insert: '--flash-attn ' },
      cursor: 18,
    });
    assert.deepStrictEqual(acceptFlag('--fl', 0, 4, '--flash-attn'), {
      changes: { from: 0, to: 4, insert: '--flash-attn ' },
      cursor: 13,
    });
  });
});

describe('flagHelpAt', () => {
  it('help on hover is for the flag under the pointer', () => {
    assert.deepInclude(flagHelpAt('-c 8', 1, catalog), { from: 0, to: 2 });
    assert.match(flagHelpAt('-c 8', 1, catalog)?.text ?? '', /^-c, --ctx-size N — size of the prompt context$/);
    assert.isNull(flagHelpAt('-c 8', 3, catalog));
  });
});
