// What importing a preset file decides before any request: whether the file is a source at all, and what the review
// shows of it (what it sets, what it reads, its errors, what the allow-list refuses).
import { compile, refusedNames } from '@llama-webui/presets';
import type { Diagnostic, PresetRefusal } from '@llama-webui/shared';
import { Result } from 'effect';

/** The longest source a file may hold, in characters. */
const MAX_LENGTH = 65_536;

/** The source a file holds: its byte order mark dropped, Windows line ends as `\n`; or why it is not a preset. */
export const sourceOf = (text: string): Result.Result<string, string> => {
  const source = text.replace(/^﻿/, '').replaceAll('\r\n', '\n');
  if (source.trim() === '') return Result.fail('is empty');
  if (source.includes('\u0000')) return Result.fail('is not a text file');
  if (source.length > MAX_LENGTH) return Result.fail(`is too long for a preset (${MAX_LENGTH} characters at most)`);
  return Result.succeed(source);
};

/** What the review shows of a source, and whether it can be accepted. */
export interface Review {
  readonly name: string;
  readonly description: string;
  readonly sets: {
    readonly pins: ReadonlyArray<string>;
    readonly flags: ReadonlyArray<string>;
    readonly env: ReadonlyArray<string>;
    readonly sweeps: ReadonlyArray<string>;
  };
  readonly reads: ReadonlyArray<string>;
  readonly errors: ReadonlyArray<Diagnostic>;
  readonly refusals: ReadonlyArray<PresetRefusal>;
  /** No error and no refusal: a warning never stops an import. */
  readonly acceptable: boolean;
}

export const reviewOf = (source: string): Review => {
  const compiled = compile(source);
  const errors = compiled.diagnostics.filter((d) => d.severity === 'error');
  const refusals = refusedNames(compiled.emits);
  return {
    name: compiled.name,
    description: compiled.description,
    sets: compiled.emits,
    reads: compiled.reads,
    errors,
    refusals,
    acceptable: errors.length === 0 && refusals.length === 0,
  };
};
