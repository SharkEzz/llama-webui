import { CMAKE_NAME, type CmakeOption, type CmakeValues } from '@llama-webui/shared';
import {
  Array as Arr,
  Effect,
  FileSystem,
  Option,
  Order,
  Path,
  Predicate,
  Record as Rec,
  Schema,
  String as Str,
} from 'effect';

/*
 * What CMake says of a build folder, through its File API: the client writes empty query files, and a configuration
 * writes JSON replies beside them (cmake-file-api(7)).
 */

/** The programs a build makes. */
export const TARGETS = ['llama-server', 'llama-bench', 'llama-fit-params'] as const;

/** The option that makes programs look for their libraries beside them: a build is moved once made. */
const RELATIVE = 'CMAKE_BUILD_RPATH_USE_ORIGIN';

const API = ['.cmake', 'api', 'v1'] as const;
const QUERIES = ['cache-v2', 'codemodel-v2'] as const;

const FileRef = Schema.Struct({ jsonFile: Schema.String });
const Index = Schema.Struct({ reply: Schema.Struct({ 'cache-v2': FileRef, 'codemodel-v2': FileRef }) });
const Property = Schema.Struct({ name: Schema.String, value: Schema.String });
const CacheEntry = Schema.Struct({
  name: Schema.String,
  value: Schema.String,
  type: Schema.String,
  properties: Schema.Array(Property),
});
type CacheEntry = typeof CacheEntry.Type;
const Cache = Schema.Struct({ entries: Schema.Array(CacheEntry) });
const TargetRef = Schema.Struct({ id: Schema.String, name: Schema.String, jsonFile: Schema.String });
const Codemodel = Schema.Struct({
  configurations: Schema.NonEmptyArray(Schema.Struct({ targets: Schema.Array(TargetRef) })),
});
const Artifact = Schema.Struct({ path: Schema.String });
const Dependency = Schema.Struct({ id: Schema.String });
const Target = Schema.Struct({
  type: Schema.String,
  artifacts: Artifact.pipe(Schema.Array, Schema.optionalKey),
  dependencies: Dependency.pipe(Schema.Array, Schema.optionalKey),
});

/** Asks the next configuration of the build folder `dir` for the replies read here. */
export const askReplies = Effect.fn('cmake.askReplies')(function* (dir: string) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const query = path.join(dir, ...API, 'query');
  yield* fs.makeDirectory(query, { recursive: true });
  yield* Effect.forEach(QUERIES, (name) => fs.writeFileString(path.join(query, name), ''), { discard: true });
});

const replyDir = (path: Path.Path, dir: string) => path.join(dir, ...API, 'reply');

const readJson = <S extends Schema.Constraint>(schema: S) => {
  const decode = Schema.decodeEffect(Schema.fromJsonString(schema));
  return Effect.fnUntraced(function* (file: string) {
    const fs = yield* FileSystem.FileSystem;
    return yield* Effect.flatMap(fs.readFileString(file), decode);
  });
};
const readIndex = readJson(Index);
const readCache = readJson(Cache);
const readCodemodel = readJson(Codemodel);
const readTarget = readJson(Target);

/** The replies of the last configuration of `dir`: the index whose name is last names them. */
const lastReplies = Effect.fnUntraced(function* (dir: string) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const reply = replyDir(path, dir);
  const names = yield* fs.readDirectory(reply);
  const newest = Arr.last(Arr.sort(Arr.filter(names, Str.startsWith('index-')), Order.String));
  const index = yield* readIndex(
    path.join(
      reply,
      Option.getOrElse(newest, () => 'index.json'),
    ),
  );
  const files = index.reply;
  return {
    cache: path.join(reply, files['cache-v2'].jsonFile),
    codemodel: path.join(reply, files['codemodel-v2'].jsonFile),
  };
});

const isShown = Schema.is(Schema.Literals(['BOOL', 'STRING', 'PATH', 'FILEPATH']));
const property = (entry: CacheEntry, name: string): string =>
  Arr.findFirst(entry.properties, (p) => p.name === name).pipe(
    Option.map((p) => p.value),
    Option.getOrElse(() => ''),
  );

/** One of llama.cpp's own options, by its name and type: the paths CMake found by itself are not. */
const isOwn = (name: string, type: CmakeOption['type']) =>
  /^(GGML|LLAMA)_/.test(name) && (type === 'BOOL' || type === 'STRING');

/** The options a person can set, llama.cpp's own first, each group by name. */
export const optionsOf = (entries: ReadonlyArray<CacheEntry>): ReadonlyArray<CmakeOption> => {
  const options = Arr.flatMap(entries, (entry): ReadonlyArray<CmakeOption> => {
    const { name, type, value } = entry;
    if (!isShown(type) || !CMAKE_NAME.test(name)) return [];
    const advanced = property(entry, 'ADVANCED') === '1' || !isOwn(name, type);
    const choices = Arr.filter(Str.split(property(entry, 'STRINGS'), ';'), Str.isNonEmpty);
    return [{ name, type, value, help: property(entry, 'HELPSTRING'), choices, advanced }];
  });
  return Arr.sort(
    options,
    Order.combine(
      Order.mapInput(Order.Boolean, (o: CmakeOption) => o.advanced),
      Order.mapInput(Order.String, (o: CmakeOption) => o.name),
    ),
  );
};

/** The options of the build folder `dir`, configured once. */
export const readOptions = Effect.fn('cmake.readOptions')(function* (dir: string) {
  const { cache } = yield* lastReplies(dir);
  const { entries } = yield* readCache(cache);
  return optionsOf(entries);
});

const COPIED = new Set(['EXECUTABLE', 'SHARED_LIBRARY', 'MODULE_LIBRARY']);

/**
 * The files `TARGETS` need at run time, relative to the build folder `dir`: themselves, the libraries they link, and
 * the backends they load (`GGML_BACKEND_DL`), which CMake lists as dependencies too.
 */
export const readArtifacts = Effect.fn('cmake.readArtifacts')(function* (dir: string) {
  const path = yield* Path.Path;
  const { codemodel } = yield* lastReplies(dir);
  const { configurations } = yield* readCodemodel(codemodel);
  const { targets } = Arr.headNonEmpty(configurations);
  const files = new Map(Arr.map(targets, ({ id, jsonFile }) => [id, jsonFile] as const));
  const wanted = new Set<string>(TARGETS);
  const artifacts: Array<string> = [];
  const seen = new Set<string>();
  let next: ReadonlyArray<string> = Arr.flatMap(targets, ({ id, name }) => (wanted.has(name) ? [id] : []));
  while (Arr.isReadonlyArrayNonEmpty(next)) {
    for (const id of next) seen.add(id);
    const found = yield* Effect.forEach(
      Arr.flatMap(next, (id) => Option.toArray(Option.fromNullishOr(files.get(id)))),
      (file) => readTarget(path.join(replyDir(path, dir), file)),
      { concurrency: 16 },
    );
    for (const target of found) {
      if (COPIED.has(target.type)) artifacts.push(...Arr.map(target.artifacts ?? [], (a) => a.path));
    }
    next = Arr.filter(
      Arr.dedupe(Arr.flatMap(found, (target) => Arr.map(target.dependencies ?? [], ({ id }) => id))),
      (id) => !seen.has(id),
    );
  }
  return Arr.dedupe(artifacts);
});

/** The arguments that configure `source` in the build folder `dir`, starting over but for what is compiled already. */
export const configureArgs = (options: {
  readonly source: string;
  readonly dir: string;
  readonly ninja: boolean;
  readonly values: CmakeValues;
}): ReadonlyArray<string> => [
  '--fresh',
  '-S',
  options.source,
  '-B',
  options.dir,
  '-G',
  options.ninja ? 'Ninja' : 'Unix Makefiles',
  ...Arr.map(Rec.toEntries(options.values), ([name, value]) => `-D${name}=${value}`),
  // Last, so that it wins.
  `-D${RELATIVE}=ON`,
];

export const compileArgs = (options: { readonly dir: string; readonly jobs: number }): ReadonlyArray<string> => [
  '--build',
  options.dir,
  '--parallel',
  String(options.jobs),
  '--target',
  ...TARGETS,
];

/** How far a line of Ninja (`[12/345] …`, as `NINJA_STATUS` sets it) or make (`[ 12%] …`) says the build is. */
export const progressOf = (line: string): Option.Option<{ readonly done: number; readonly total: number }> => {
  const [, done, total, percent] = /^\[(?:(\d+)\/(\d+)| *(\d+)%)\]/.exec(line) ?? [];
  if (percent !== undefined) return Option.some({ done: Number(percent), total: 100 });
  return done === undefined || total === undefined
    ? Option.none()
    : Option.some({ done: Number(done), total: Number(total) });
};

/** What is kept of an output to tell why its program failed: the output itself can be very long. */
export interface Failure {
  /** CMake's first error and the lines that follow it, `CMAKE_ERROR_LINES` at most; empty without one. */
  readonly cmake: ReadonlyArray<string>;
  /** The first error of a compiler, a linker or make. */
  readonly other: Option.Option<string>;
}

export const noFailure: Failure = { cmake: [], other: Option.none() };

const CMAKE_ERROR_LINES = 20;

/** What is kept once `lines` are written too. */
export const readFailure =
  (lines: ReadonlyArray<string>) =>
  (seen: Failure): Failure => ({
    cmake: Arr.take(
      Arr.isReadonlyArrayNonEmpty(seen.cmake)
        ? Arr.appendAll(seen.cmake, lines)
        : Arr.dropWhile(lines, (line) => !Str.startsWith('CMake Error')(line)),
      CMAKE_ERROR_LINES,
    ),
    other: Option.orElse(seen.other, () =>
      Arr.findFirst(lines, (line) => /\berror\s*:|undefined reference|cannot find -l|\*\*\* /i.test(line)),
    ),
  });

/** Why a step failed: CMake's first error with what it says of it, else a compiler's first one. */
export const failureOf = ({ cmake, other }: Failure): Option.Option<string> =>
  Option.match(Arr.head(cmake), {
    onNone: () => other,
    onSome: (title) => {
      const said = Arr.takeWhile(Arr.drop(cmake, 1), (line) => /^\s/.test(line) || line === '');
      const words = Arr.filter(Arr.map(said, Str.trim), Str.isNonEmpty);
      const text = Arr.join(Arr.take(words, 4), ' ');
      return Option.some(text === '' ? title : text);
    },
  });

/** An entry of a `CMakeCache.txt`. */
export interface CachedValue {
  readonly name: string;
  readonly type: string;
  readonly value: string;
}

/** The entries of a `CMakeCache.txt`: `NAME:TYPE=value`, the comments and the headings left out. */
export const parseCache = (text: string): ReadonlyArray<CachedValue> =>
  Arr.flatMap(Str.split(text, '\n'), (line) => {
    const [, name, type, value] = /^([A-Za-z_]\w*):([A-Z]+)=(.*?)\r?$/.exec(line) ?? [];
    return name === undefined || type === undefined || value === undefined ? [] : [{ name, type, value }];
  });

const isOn = (value: string) => /^(1|ON|YES|TRUE|Y)$/i.test(value);
const isSame = (option: CmakeOption, value: string) =>
  option.type === 'BOOL' ? isOn(option.value) === isOn(value) : option.value === value;

/** Paths CMake finds by itself, but which a person also chooses. */
const COMPILERS = new Set(['CMAKE_C_COMPILER', 'CMAKE_CXX_COMPILER']);

/**
 * The values of another build folder worth setting again: the variables given to CMake by hand that no project declares
 * (it keeps them `UNINITIALIZED`), and those of `options` whose value differs. A path CMake found is not one of them:
 * it finds it again.
 */
export const importedValues = (options: {
  readonly cache: ReadonlyArray<CachedValue>;
  readonly options: ReadonlyArray<CmakeOption>;
}): CmakeValues => {
  const known = new Map(Arr.map(options.options, (option) => [option.name, option] as const));
  return Rec.fromEntries(
    Arr.flatMap(options.cache, ({ name, type, value }) => {
      if (type === 'UNINITIALIZED') return name === RELATIVE ? [] : [[name, value] as const];
      const option = known.get(name);
      if (Predicate.isUndefined(option) || isSame(option, value)) return [];
      const found = option.type === 'PATH' || option.type === 'FILEPATH';
      return found && !COMPILERS.has(name) ? [] : [[name, value] as const];
    }),
  );
};
