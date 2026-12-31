import { expect, test } from 'vitest';
import { benchBinary, fileName, fitParamsBinary, isLlamaServerOn, parseCmdline } from './process.ts';

test('fileName is the last segment of a path', () => {
  expect(fileName('Q8_0/repo-Q8_0-00001-of-00003.gguf')).toBe('repo-Q8_0-00001-of-00003.gguf');
  expect(fileName('m.gguf')).toBe('m.gguf');
});

test('benchBinary sits next to the server binary', () => {
  expect(benchBinary('/x/bin/llama-server')).toBe('/x/bin/llama-bench');
  expect(benchBinary('llama-server')).toBe('llama-bench');
  expect(benchBinary('testdata/fake/fake-llama-server')).toBe('testdata/fake/fake-llama-bench');
  // Not a bare name: it stays in the current directory instead of being looked up in the PATH
  expect(benchBinary('./llama-server')).toBe('./llama-bench');
  // Only the name changes, not a folder named like the binary
  expect(benchBinary('/opt/llama-server/llama-server')).toBe('/opt/llama-server/llama-bench');
});

test('fitParamsBinary sits next to the server binary, when it is named as one', () => {
  expect(fitParamsBinary('/x/bin/llama-server')).toBe('/x/bin/llama-fit-params');
  expect(fitParamsBinary('llama-server')).toBe('llama-fit-params');
  expect(fitParamsBinary('/x/llama-server/my-wrapper.sh')).toBeNull();
});

test('parseCmdline reads a /proc cmdline', () => {
  expect(parseCmdline('llama-server\0-m\0a.gguf\0--port\x009090\0')).toStrictEqual([
    'llama-server',
    '-m',
    'a.gguf',
    '--port',
    '9090',
  ]);
});

test('isLlamaServerOn names a llama-server program on that port (#116)', () => {
  expect(isLlamaServerOn(['/opt/bin/llama-server', '--port', '9090'], 9090)).toBe(true);
  expect(isLlamaServerOn(['llama-server'], 8080)).toBe(true);
  expect(isLlamaServerOn(['llama-server', '--port=9090'], 8080)).toBe(false);
  expect(isLlamaServerOn(['/opt/bin/llama-bench', '--port', '9090'], 9090)).toBe(false);
  expect(isLlamaServerOn([], 8080)).toBe(false);
});
