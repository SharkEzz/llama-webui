import { Result } from 'effect';
import { describe, expect, it } from 'vitest';
import { parseCsv as parse } from './csv.ts';

const parseCsv = (text: string) => Result.getOrThrow(parse(text));

describe('parseCsv', () => {
  it('reads plain rows', () => {
    expect(parseCsv('a,b,c\n1,2,3\n')).toEqual([
      ['a', 'b', 'c'],
      ['1', '2', '3'],
    ]);
  });

  it('keeps commas inside quoted fields', () => {
    expect(parseCsv('"x, y",z\n')).toEqual([['x, y', 'z']]);
  });

  it('reads a doubled quote as one quote', () => {
    expect(parseCsv('"say ""hi""",b\n')).toEqual([['say "hi"', 'b']]);
  });

  it('keeps newlines inside quoted fields, CRLF included', () => {
    expect(parseCsv('"line 1\nline 2",b\r\n"c\r\nd",e\r\n')).toEqual([
      ['line 1\nline 2', 'b'],
      ['c\r\nd', 'e'],
    ]);
  });

  it('splits rows on CRLF', () => {
    expect(parseCsv('a,b\r\n1,2\r\n')).toEqual([
      ['a', 'b'],
      ['1', '2'],
    ]);
  });

  it('gives no empty row for a trailing newline, and reads a last row without one', () => {
    expect(parseCsv('a,b\n')).toEqual([['a', 'b']]);
    expect(parseCsv('a,b\n1,2')).toEqual([
      ['a', 'b'],
      ['1', '2'],
    ]);
    expect(parseCsv('')).toEqual([]);
  });

  it('keeps empty fields', () => {
    expect(parseCsv('a,,c\n,,\n')).toEqual([
      ['a', '', 'c'],
      ['', '', ''],
    ]);
    expect(parseCsv('"",b\n')).toEqual([['', 'b']]);
  });

  it('drops a byte order mark', () => {
    expect(parseCsv('﻿a,b\n')).toEqual([['a', 'b']]);
  });

  it('fails on a quote left open at the end of the text', () => {
    expect(Result.isFailure(parse('a,b\n1,"2\n'))).toBe(true);
    expect(Result.isFailure(parse('"'))).toBe(true);
    expect(Result.isSuccess(parse('a,b\n1,"2"'))).toBe(true);
  });
});
