import { expect, test } from 'vitest';
import { SseParser } from './SseParser.ts';

test('an event split across chunks comes out once complete', () => {
  const p = new SseParser();
  expect(p.push('data: {"a"')).toStrictEqual([]);
  expect(p.push(':1}\n')).toStrictEqual([]);
  expect(p.push('\n')).toStrictEqual([{ event: 'message', data: '{"a":1}' }]);
});

test('CRLF, multi-line data, comments and named events', () => {
  const p = new SseParser();
  expect(p.push(': ping\r\n\r\nevent: done\r\ndata: a\r\ndata: b\r\n\r\ndata: [DONE]\n\n')).toStrictEqual([
    { event: 'done', data: 'a\nb' },
    { event: 'message', data: '[DONE]' },
  ]);
});
