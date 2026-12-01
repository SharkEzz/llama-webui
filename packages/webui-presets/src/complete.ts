import { FIELD_ORDER, fieldFlag } from '@llama-webui/shared';
import { Array as Arr, Option, Record as Rec, Result, String as Str } from 'effect';
import { OBJECTIVES } from './ast.ts';
import { PresetContext, ROOT_STAGES, RUN_TYPES, typeOfSchema } from './context.ts';
import type { Token } from './lexer.ts';
import { isOp, isWord, linesOf, scanLine } from './marks.ts';
import { type Param, SIGNATURES, type Signature } from './signatures.ts';
import { bare, show, symbols, type Type } from './types.ts';

interface Item {
  readonly label: string;
  readonly detail: string;
}

export interface Completion {
  /** The word being typed, replaced by the item chosen. */
  readonly from: number;
  readonly to: number;
  readonly items: ReadonlyArray<Item>;
}

const STATEMENTS = ['preset', 'description', 'let', 'pin', 'flag', 'env', 'sweep', 'score'] as const;

/** A type as a completion shows it: `show` without its article (`number`, `list of numbers`). */
const shown = (t: Type): string => Str.replace(/^an? /, '')(show(t));

const CONTEXT = typeOfSchema(PresetContext.ast);
const fieldsOf = (t: Type): Readonly<Record<string, Type>> => (t._tag === 'Record' ? t.fields : {});
const ROOT_TYPES: Readonly<Record<string, Type>> = { ...fieldsOf(CONTEXT), ...RUN_TYPES };
const DEVICE = Option.match(Option.fromNullishOr(fieldsOf(CONTEXT).devices), {
  onNone: () => ({}),
  onSome: (t) => (t._tag === 'List' ? fieldsOf(t.of) : {}),
});

/** A placeholder for the item of a list, as a signature names it. */
const ITEM = symbols(['item']);
const paramText = (p: Param): string => {
  switch (p._tag) {
    case 'Type':
      // Symbols between the commas of the parameters: `f16|q8_0`
      return p.type._tag === 'Symbols' ? Arr.join(p.type.names, '|') : shown(p.type);
    case 'AnyList':
      return 'list';
    case 'ItemOfFirst':
      return 'item';
    case 'MaybeUnknown':
      return 'value';
  }
};
/** `count(list) → number`. */
const signatureText = (name: string, sig: Signature): string => {
  const result = typeof sig.result === 'function' ? sig.result({ _tag: 'List', of: ITEM }) : sig.result;
  return `${name}(${Arr.join(Arr.map(sig.params, paramText), ', ')}) → ${shown(result)}`;
};

const typed = (fields: Readonly<Record<string, Type>>): ReadonlyArray<Item> =>
  Arr.map(Rec.toEntries(fields), ([label, t]) => ({ label, detail: shown(t) }));

const LINE_START: ReadonlyArray<Item> = [
  ...Arr.map(STATEMENTS, (label) => ({ label, detail: 'statement' })),
  ...Arr.map(OBJECTIVES, (label) => ({ label, detail: 'objective' })),
];
const FIELDS: ReadonlyArray<Item> = Arr.map(FIELD_ORDER, (label) => ({ label, detail: fieldFlag(label) }));
const ROOTS: ReadonlyArray<Item> = Arr.map(Rec.keys(ROOT_STAGES), (label) => ({
  label,
  detail: Option.match(Option.fromNullishOr(ROOT_TYPES[label]), { onNone: () => 'root', onSome: shown }),
}));
const BUILTINS: ReadonlyArray<Item> = Arr.map(Rec.toEntries(SIGNATURES), ([label, sig]) => ({
  label,
  detail: signatureText(label, sig),
}));
const IN_PIPE: ReadonlyArray<Item> = [{ label: 'it', detail: 'item' }, ...typed(DEVICE)];

/** The names the `let`s of `lines` bind, in order. */
const letsOf = (lines: ReadonlyArray<{ readonly text: string; readonly number: number }>): ReadonlyArray<Item> =>
  Arr.filterMap(lines, ({ text, number }) => {
    const [first, name] = scanLine({ text, line: number }).tokens;
    return isWord('let')(first) && name?._tag === 'Word'
      ? Result.succeed({ label: name.text, detail: 'let' })
      : Result.failVoid;
  });

/** What may follow the tokens `before` on a line. */
const candidates = (before: ReadonlyArray<Token>, previous: () => ReadonlyArray<Item>): ReadonlyArray<Item> => {
  const [first] = before;
  if (first === undefined) return LINE_START;
  if (before.length === 1 && isWord('pin', 'sweep')(first)) return FIELDS;
  const last = Arr.last(before);
  if (Option.exists(last, (t) => isOp('.')(t))) {
    const object = before.at(-2);
    const root = object?._tag === 'Word' ? Option.fromNullishOr(ROOT_TYPES[object.text]) : Option.none<Type>();
    return Option.match(Option.map(root, bare), {
      onNone: () => [],
      onSome: (t) => (t._tag === 'Record' ? typed(t.fields) : []),
    });
  }
  const inPipe = Arr.some(before, (t) => isWord('where', 'map', 'sort')(t));
  return [...previous(), ...ROOTS, ...BUILTINS, ...(inPipe ? IN_PIPE : [])];
};

const WORD = /[A-Za-z0-9_]*$/;
const DIGIT = /^[0-9]/;

/** What may be typed at `offset`: nothing inside a string or a comment. */
export const complete = ({ source, offset }: { readonly source: string; readonly offset: number }): Completion => {
  const none: Completion = { from: offset, to: offset, items: [] };
  const lines = linesOf(source);
  const index = Arr.findLastIndex(lines, (l) => l.start <= offset);
  if (Option.isNone(index)) return none;
  const line = lines[index.value];
  if (line === undefined) return none;
  const prefix = Str.substring(0, offset - line.start)(line.text);
  const word = WORD.exec(prefix)?.[0] ?? '';
  // A number being typed
  if (DIGIT.test(word)) return none;
  const scanned = scanLine({ text: prefix, line: line.number });
  if (Option.isSome(scanned.stopped) || Option.isSome(scanned.comment)) return none;
  const before = word === '' ? scanned.tokens : Arr.dropRight(scanned.tokens, 1);
  const typing = Str.toLowerCase(word);
  const items = Arr.filter(
    candidates(before, () => letsOf(Arr.take(lines, index.value))),
    (i) => Str.startsWith(typing)(Str.toLowerCase(i.label)),
  );
  return { from: offset - word.length, to: offset, items: Arr.dedupeWith(items, (a, b) => a.label === b.label) };
};
