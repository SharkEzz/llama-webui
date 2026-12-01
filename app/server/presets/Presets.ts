import { builtinPresets, type Compiled, compile, refusedNames, renamed } from '@llama-webui/presets';
import {
  type Diagnostic,
  type Preset,
  PresetInvalid,
  PresetNameTaken,
  PresetNotAllowed,
  PresetNotFound,
  PresetReadOnly,
  type PresetRefusal,
  slugOf,
} from '@llama-webui/shared';
import { Array as Arr, Context, Effect, Layer, Option, String as Str } from 'effect';
import { SqlClient } from 'effect/sql';
import { PresetsRepo, type StoredOrigin, type StoredPreset } from './PresetsRepo.ts';

/** The longest name of a preset, in characters. */
const NAME_MAX = 80;

/** A preset ready to resolve: `held` when its origin holds it to the allow-list. */
export interface PresetUse {
  readonly id: string;
  readonly compiled: Compiled;
  readonly held: boolean;
}

const notFound = (slug: string) => PresetNotFound.make({ message: `No preset “${slug}”` });
const nameTaken = (name: string) => PresetNameTaken.make({ message: `A preset named “${name}” already exists` });
const readOnly = (name: string) =>
  PresetReadOnly.make({ message: `“${name}” is a shipped preset: duplicate it to change it` });

/** The first error names the refusal; every diagnostic goes with it. */
const invalid = (diagnostics: ReadonlyArray<Diagnostic>) => {
  const first = Arr.findFirst(diagnostics, (d) => d.severity === 'error');
  const message = Option.match(first, {
    onNone: () => 'The preset has an error',
    onSome: (d) => `The preset has an error on line ${d.line}: ${d.message}`,
  });
  return PresetInvalid.make({ message, diagnostics });
};

const notAllowed = (refusals: Arr.NonEmptyReadonlyArray<PresetRefusal>) =>
  PresetNotAllowed.make({ message: Arr.headNonEmpty(refusals).message, refusals });

/** Why a preset does not resolve on a machine and a model, as the API answers it: a refusal first, else its errors. */
export const unresolved = (o: {
  readonly diagnostics: ReadonlyArray<Diagnostic>;
  readonly refusals: ReadonlyArray<PresetRefusal>;
}): PresetInvalid | PresetNotAllowed =>
  Arr.isReadonlyArrayNonEmpty(o.refusals) ? notAllowed(o.refusals) : invalid(o.diagnostics);

/** The name of the `n`th copy of `name`: `<name> (copy)`, then `<name> (copy 2)`… */
const copyName = (name: string, n: number) => (n === 1 ? `${name} (copy)` : `${name} (copy ${n})`);

/** A name as names compare: case ignored. */
const folded = (name: string) => Str.toLowerCase(name);

/**
 * A source as a save takes it: compiled, with the rules of a name added (not empty, 80 characters at most, at the
 * place of the name); `PresetInvalid` when it has an error.
 */
const saved = (source: string): Effect.Effect<Compiled, PresetInvalid> => {
  const compiled = compile(source);
  const statement = Arr.findFirst(compiled.program.statements, (st) => st._tag === 'Preset');
  const nameIssue = (message: string): ReadonlyArray<Diagnostic> =>
    Option.match(statement, {
      onNone: () => [],
      onSome: (st) => [{ message, severity: 'error', ...st.nameSpan }],
    });
  const issues = Str.isEmpty(Str.trim(compiled.name))
    ? nameIssue("a preset's name cannot be empty")
    : compiled.name.length > NAME_MAX
      ? nameIssue(`a preset's name is at most ${NAME_MAX} characters`)
      : [];
  const diagnostics = [...issues, ...compiled.diagnostics];
  return compiled.ok && Arr.isReadonlyArrayEmpty(issues) ? Effect.succeed(compiled) : Effect.fail(invalid(diagnostics));
};

/** The refusals of the allow-list, as a failure when there is one. */
const allowed = (compiled: Compiled): Effect.Effect<void, PresetNotAllowed> => {
  const refusals = refusedNames(compiled.emits);
  return Arr.isReadonlyArrayNonEmpty(refusals) ? Effect.fail(notAllowed(refusals)) : Effect.void;
};

/** A preset as the API gives it. */
const toPreset = (
  compiled: Compiled,
  stored: { readonly slug: string; readonly name: string; readonly origin: Preset['origin'] },
  updatedAt: number | null,
): Preset => ({
  slug: stored.slug,
  name: stored.name,
  description: compiled.description,
  source: compiled.source,
  origin: stored.origin,
  dynamic: compiled.dynamic,
  reads: compiled.reads,
  emits: compiled.emits,
  diagnostics: compiled.diagnostics,
  updatedAt,
});

const fromStored = (row: StoredPreset): Preset => toPreset(compile(row.source), row, row.updatedAt);

/** The five shipped presets, compiled once. */
const shipped = (): ReadonlyArray<Preset> =>
  Arr.map(builtinPresets(), (b) => toPreset(b.compiled, { slug: b.id, name: b.name, origin: 'shipped' }, null));

const shippedOf = (slug: string) => Arr.findFirst(builtinPresets(), (b) => b.id === slug);

/**
 * The tuning presets: the five shipped ones (code, read-only) and those made or imported here (`PresetsRepo`). A
 * stored source is compiled when it is read. Names are unique with case ignored, the shipped ones included, and the
 * check runs in the transaction that writes; a slug comes from the name at creation and never changes.
 */
export class Presets extends Context.Service<
  Presets,
  {
    /** The shipped presets in the order of `PRESET_IDS`, then the others by name. */
    readonly list: Effect.Effect<ReadonlyArray<Preset>>;
    readonly get: (slug: string) => Effect.Effect<Preset, PresetNotFound>;
    /** For an estimate or a sweep: fails `PresetInvalid` when the stored source has an error. */
    readonly use: (slug: string) => Effect.Effect<PresetUse, PresetNotFound | PresetInvalid>;
    readonly create: (source: string) => Effect.Effect<Preset, PresetInvalid | PresetNameTaken>;
    readonly importFile: (source: string) => Effect.Effect<Preset, PresetInvalid | PresetNotAllowed>;
    readonly update: (change: {
      readonly slug: string;
      readonly source: string;
    }) => Effect.Effect<Preset, PresetNotFound | PresetReadOnly | PresetInvalid | PresetNameTaken | PresetNotAllowed>;
    readonly remove: (slug: string) => Effect.Effect<void, PresetNotFound | PresetReadOnly>;
    readonly duplicate: (slug: string) => Effect.Effect<Preset, PresetNotFound>;
  }
>()('@llama-webui/app/server/presets/Presets') {
  static readonly layer: Layer.Layer<Presets, never, PresetsRepo | SqlClient.SqlClient> = Layer.effect(
    Presets,
    Effect.gen(function* () {
      const repo = yield* PresetsRepo;
      const sql = yield* SqlClient.SqlClient;

      /** `effect` in one transaction; a failed statement is a defect. */
      const transact = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
        effect.pipe(sql.withTransaction, Effect.catchTag('SqlError', Effect.die));

      /** The names and slugs in use, the shipped ones included, read in the caller's transaction. */
      const taken = Effect.gen(function* () {
        const stored = yield* repo.list;
        const all = [
          ...Arr.map(builtinPresets(), (b) => ({ slug: b.id, name: b.name })),
          ...Arr.map(stored, (row) => ({ slug: row.slug, name: row.name })),
        ];
        return {
          /** Whether another preset than `self` has this name. */
          name: (name: string, self?: string) =>
            Arr.some(all, (p) => p.slug !== self && folded(p.name) === folded(name)),
          slugs: new Set(Arr.map(all, (p) => p.slug)),
        };
      });

      /** The slug of a new preset named `name`: its own, else `-2`, `-3`… */
      const freeSlug = (name: string, slugs: ReadonlySet<string>) => {
        const base = slugOf(name);
        let slug = base;
        for (let n = 2; slugs.has(slug); n++) slug = `${base}-${n}`;
        return slug;
      };

      /** The first copy name of `name` that no preset has. */
      const freeCopy = (name: string, isTaken: (name: string) => boolean) => {
        let n = 1;
        while (isTaken(copyName(name, n))) n++;
        return copyName(name, n);
      };

      /** Stores `source` as a new preset of `origin` named `name`. */
      const insert = Effect.fnUntraced(function* (o: {
        readonly name: string;
        readonly source: string;
        readonly origin: StoredOrigin;
        readonly slugs: ReadonlySet<string>;
      }) {
        const row = yield* repo.insert({
          slug: freeSlug(o.name, o.slugs),
          name: o.name,
          source: o.source,
          origin: o.origin,
        });
        return fromStored(row);
      });

      /** The stored preset of `slug`, or `PresetNotFound`. */
      const found = (slug: string) =>
        repo.find(slug).pipe(
          Effect.flatMap(Effect.fromOption),
          Effect.mapError(() => notFound(slug)),
        );

      /** The stored preset of `slug`; a shipped one is read-only. */
      const storedOf = Effect.fnUntraced(function* (slug: string) {
        const builtin = shippedOf(slug);
        if (Option.isSome(builtin)) return yield* readOnly(builtin.value.name);
        return yield* found(slug);
      });

      const list = Effect.map(repo.list, (rows) => [...shipped(), ...Arr.map(rows, fromStored)]).pipe(
        Effect.withSpan('Presets.list'),
      );

      const get = Effect.fn('Presets.get')(function* (slug: string) {
        const builtin = Arr.findFirst(shipped(), (p) => p.slug === slug);
        if (Option.isSome(builtin)) return builtin.value;
        const row = yield* found(slug);
        return fromStored(row);
      });

      const use = Effect.fn('Presets.use')(function* (slug: string) {
        const builtin = shippedOf(slug);
        if (Option.isSome(builtin)) return { id: slug, compiled: builtin.value.compiled, held: false };
        const row = yield* found(slug);
        const compiled = compile(row.source);
        if (!compiled.ok) return yield* invalid(compiled.diagnostics);
        return { id: slug, compiled, held: row.origin === 'file' };
      });

      const create = Effect.fn('Presets.create')(function* (source: string) {
        const compiled = yield* saved(source);
        return yield* transact(
          Effect.gen(function* () {
            const now = yield* taken;
            if (now.name(compiled.name)) return yield* nameTaken(compiled.name);
            return yield* insert({ name: compiled.name, source, origin: 'local', slugs: now.slugs });
          }),
        );
      });

      const importFile = Effect.fn('Presets.importFile')(function* (source: string) {
        const compiled = yield* saved(source);
        yield* allowed(compiled);
        return yield* transact(
          Effect.gen(function* () {
            const now = yield* taken;
            if (!now.name(compiled.name)) {
              return yield* insert({ name: compiled.name, source, origin: 'file', slugs: now.slugs });
            }
            const name = freeCopy(compiled.name, (n) => now.name(n));
            return yield* insert({ name, source: renamed({ source, name }), origin: 'file', slugs: now.slugs });
          }),
        );
      });

      const update = Effect.fn('Presets.update')(function* (change: {
        readonly slug: string;
        readonly source: string;
      }) {
        const compiled = yield* saved(change.source);
        return yield* transact(
          Effect.gen(function* () {
            const row = yield* storedOf(change.slug);
            if (row.origin === 'file') yield* allowed(compiled);
            const now = yield* taken;
            if (now.name(compiled.name, change.slug)) return yield* nameTaken(compiled.name);
            const updated = yield* repo.update({ slug: change.slug, name: compiled.name, source: change.source });
            return fromStored(updated);
          }),
        );
      });

      const remove = Effect.fn('Presets.remove')(function* (slug: string) {
        yield* transact(
          Effect.gen(function* () {
            yield* storedOf(slug);
            yield* repo.remove(slug);
          }),
        );
      });

      const duplicate = Effect.fn('Presets.duplicate')(function* (slug: string) {
        return yield* transact(
          Effect.gen(function* () {
            const builtin = shippedOf(slug);
            const from = Option.isSome(builtin) ? builtin.value : yield* found(slug);
            const now = yield* taken;
            const name = freeCopy(from.name, (n) => now.name(n));
            const source = renamed({ source: from.source, name });
            return yield* insert({ name, source, origin: 'local', slugs: now.slugs });
          }),
        );
      });

      return Presets.of({ list, get, use, create, importFile, update, remove, duplicate });
    }),
  );
}
