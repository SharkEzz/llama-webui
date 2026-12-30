import type { CmakeOption } from '@llama-webui/shared';
import { Result } from 'effect';
import { expect, test } from 'vitest';
import { otherValues, parseExport, parseStored, shownOptions, withValue } from './buildOptions';

const option = (name: string, patch: Partial<CmakeOption> = {}): CmakeOption => ({
  name,
  type: 'BOOL',
  value: 'OFF',
  help: '',
  choices: [],
  advanced: false,
  ...patch,
});
const CUDA = option('GGML_CUDA', { help: 'ggml: use CUDA' });
const NATIVE = option('GGML_NATIVE', { value: 'ON' });
const FLAGS = option('CMAKE_CXX_FLAGS', { type: 'STRING', value: '', advanced: true });
const OPTIONS = [CUDA, NATIVE, FLAGS];

test('only the values that differ from the defaults are kept', () => {
  const on = withValue({}, CUDA, 'ON');
  expect(on).toEqual({ GGML_CUDA: 'ON' });
  expect(withValue(on, NATIVE, 'OFF')).toEqual({ GGML_CUDA: 'ON', GGML_NATIVE: 'OFF' });
  expect(withValue(on, CUDA, 'OFF')).toEqual({});
  // Two spellings of one boolean.
  expect(withValue({ GGML_CUDA: 'ON' }, CUDA, '0')).toEqual({});
  expect(withValue({ CMAKE_CXX_FLAGS: '-O3' }, FLAGS, '')).toEqual({});
});

test('the advanced options show when asked for, searched for or changed', () => {
  const names = (filter: Partial<Parameters<typeof shownOptions>[1]>) =>
    shownOptions(OPTIONS, { text: '', advanced: false, changed: false, values: {}, ...filter }).map((o) => o.name);
  expect(names({})).toEqual(['GGML_CUDA', 'GGML_NATIVE']);
  expect(names({ advanced: true })).toEqual(['GGML_CUDA', 'GGML_NATIVE', 'CMAKE_CXX_FLAGS']);
  expect(names({ text: 'cxx' })).toEqual(['CMAKE_CXX_FLAGS']);
  expect(names({ text: ' USE cuda ' })).toEqual(['GGML_CUDA']);
  expect(names({ values: { CMAKE_CXX_FLAGS: '-O3' } })).toEqual(['GGML_CUDA', 'GGML_NATIVE', 'CMAKE_CXX_FLAGS']);
  expect(names({ changed: true, values: { GGML_NATIVE: 'OFF' } })).toEqual(['GGML_NATIVE']);
});

test('a variable this version does not list is kept apart', () => {
  expect(otherValues({ GGML_CUDA: 'ON', CMAKE_CUDA_ARCHITECTURES: 'native' }, OPTIONS)).toEqual({
    CMAKE_CUDA_ARCHITECTURES: 'native',
  });
});

test('an exported file is read back, a variable named error included; anything else says why', () => {
  const values = { GGML_CUDA: 'ON', error: 'x' };
  expect(parseExport(JSON.stringify(values))).toEqual(Result.succeed(values));
  expect(parseExport('GGML_CUDA=ON')).toEqual(Result.fail('not a JSON file'));
  expect(parseExport('{"A B":"1"}')).toEqual(Result.fail('invalid CMake variable name “A B”'));
  for (const text of ['[]', '{"GGML_CUDA":true}', '{"A":"1\\n2"}'])
    expect(Result.isFailure(parseExport(text))).toBe(true);
});

test('the stored preset is read back; a first visit or an unreadable one changes nothing', () => {
  expect(parseStored('{"values":{"GGML_CUDA":"ON"},"jobs":4}')).toEqual({ values: { GGML_CUDA: 'ON' }, jobs: 4 });
  for (const raw of [null, '', '{}', '{"values":{"A B":"1"},"jobs":null}'])
    expect(parseStored(raw)).toEqual({ values: {}, jobs: null });
});
