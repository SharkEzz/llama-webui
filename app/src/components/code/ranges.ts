// What a field's pure functions give the code editor: colours and diagnostics as offsets in the document.

/** A colour of the code editor (`tones.ts` gives each its class). */
export type Tone =
  | 'keyword'
  | 'target'
  | 'string'
  | 'number'
  | 'builtin'
  | 'root'
  | 'comment'
  | 'flag'
  | 'refused'
  | 'unknown'
  | 'value'
  | 'envKey'
  | 'envEq'
  | 'envBad';

/** A part of the document in one tone: UTF-16 offsets, `to` excluded. */
export interface ToneRange {
  readonly from: number;
  readonly to: number;
  readonly tone: Tone;
}

/** A problem at its place in the document: UTF-16 offsets, `to` excluded. */
export interface CodeDiagnostic {
  readonly from: number;
  readonly to: number;
  readonly severity: 'error' | 'warning';
  readonly message: string;
}
