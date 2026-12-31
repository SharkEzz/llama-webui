import { Array as Arr, Effect, Option, Schema, String as Str } from 'effect';
import { SqlClient, type SqlError, SqlSchema } from 'effect/sql';

/** A table rebuild left a link pointing to no row: the migration is rolled back. */
export class BrokenForeignKeys extends Schema.TaggedError<
  BrokenForeignKeys,
  { readonly BrokenForeignKeys: unique symbol }
>()('BrokenForeignKeys', { message: Schema.String }) {}

/** A migration: its statements, run one at a time in the migrator's transaction. */
type Migration = Effect.Effect<void, SqlError.SqlError | BrokenForeignKeys, SqlClient.SqlClient>;

const statements = (...sqls: ReadonlyArray<string>): Migration =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    for (const text of sqls) yield* sql.unsafe(text);
  });

/** The links that point to no row, as `<table>:<rowid>:<foreign key>`. */
const violations = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const rows = yield* SqlSchema.findAll({
    Request: Schema.Void,
    // `rowid` is NULL for a table WITHOUT ROWID.
    Result: Schema.Struct({ table: Schema.String, rowid: Schema.NullOr(Schema.Int), fkid: Schema.Int }),
    execute: () => sql`PRAGMA foreign_key_check`,
  })().pipe(Effect.catchTag('SchemaError', Effect.die));
  return Arr.map(rows, (v) => `${v.table}:${v.rowid}:${v.fkid}`);
});

/**
 * A table rebuild (`CREATE … _v2`, copy, `DROP`, `RENAME`). It runs with the foreign keys off (`Db` sets them
 * around the migrator: `PRAGMA foreign_keys` does nothing inside a transaction): with them on, the `DROP TABLE` of a
 * parent deletes its rows first, and `ON DELETE SET NULL` would empty every link to it. A violation already there (an
 * old database) is not the rebuild's: only new ones abort it.
 */
export const rebuild = ({
  version,
  sqls,
}: {
  readonly version: number;
  readonly sqls: ReadonlyArray<string>;
}): Migration =>
  Effect.gen(function* () {
    const before = yield* violations;
    yield* statements(...sqls);
    const after = yield* violations;
    const broken = Arr.difference(after, before);
    if (Arr.isArrayNonEmpty(broken)) {
      return yield* BrokenForeignKeys.make({
        message: `migration ${version}: broken foreign keys (${Arr.join(broken, ', ')})`,
      });
    }
  });

const DRAFT_FLAGS: ReadonlyArray<string> = ['-md', '--model-draft', '--spec-draft-model'];
const SPEC_TYPE_FLAG = '--spec-type';

/**
 * Frozen with migration 18: what `-md` and `--spec-type` in stored arguments become. Each occurrence of a draft flag
 * (`-md`, `--model-draft`, `--spec-draft-model`) or of `--spec-type`, as `flag value` or `flag=value`, leaves the
 * arguments: the value of the last draft flag is the draft, the values of `--spec-type` are joined by `,` in order. A
 * flag that is the last argument (no value) stays where it is; an empty value leaves with its flag and sets nothing.
 */
const liftDraft = (
  args: ReadonlyArray<string>,
): { args: Array<string>; draft: string | null; specType: string | null } => {
  const kept: Array<string> = [];
  let draft: string | null = null;
  const specTypes: Array<string> = [];
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!;
    const eq = Str.indexOf('=')(arg);
    const flag = Option.match(eq, { onNone: () => arg, onSome: (at) => Str.slice(0, at)(arg) });
    const isDraft = Arr.contains(DRAFT_FLAGS, flag);
    if (!isDraft && flag !== SPEC_TYPE_FLAG) {
      kept.push(arg);
      continue;
    }
    // The value after `=`, or the next argument; none for a flag that ends the arguments.
    const value = Option.match(eq, {
      onSome: (at) => Option.some(Str.slice(at + 1)(arg)),
      onNone: () => (i + 1 < args.length ? Option.some(args[++i]!) : Option.none()),
    });
    if (Option.isNone(value)) kept.push(arg);
    else if (Str.isEmpty(value.value)) continue;
    else if (isDraft) draft = value.value;
    else specTypes.push(value.value);
  }
  return { args: kept, draft, specType: Arr.isArrayNonEmpty(specTypes) ? Arr.join(specTypes, ',') : null };
};

const ArgsJson = Schema.String.pipe(Schema.Array, Schema.fromJsonString);
const decodeArgs = Schema.decodeUnknownEffect(ArgsJson);
const encodeArgs = Schema.encodeEffect(ArgsJson);

/**
 * Migration 18: a profile's draft model and speculative types get columns of their own (`-md` and `--spec-type`
 * became reserved flags, emitted by the supervisor from these fields), and the flags stored in its arguments move to
 * them, so that the profile starts with the same command and saves again. A row whose arguments are not a JSON array
 * of strings is left as it is.
 */
const profilesDraft: Migration = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql.unsafe(`ALTER TABLE profiles ADD COLUMN draft_path TEXT;`);
  yield* sql.unsafe(`ALTER TABLE profiles ADD COLUMN spec_type TEXT;`);
  const rows = yield* SqlSchema.findAll({
    Request: Schema.Void,
    // Unknown: arguments that are not JSON text are left as they are, like arguments that do not decode.
    Result: Schema.Struct({ id: Schema.Int, args_json: Schema.Unknown }),
    execute: () => sql`SELECT id, args_json FROM profiles`,
  })().pipe(Effect.catchTag('SchemaError', Effect.die));
  for (const row of rows) {
    const args = yield* decodeArgs(row.args_json).pipe(Effect.option);
    if (Option.isNone(args)) continue;
    const lifted = liftDraft(args.value);
    if (lifted.args.length === args.value.length) continue;
    const json = yield* encodeArgs(lifted.args).pipe(Effect.orDie);
    yield* sql`UPDATE profiles SET args_json = ${json}, draft_path = ${lifted.draft}, spec_type = ${lifted.specType}
      WHERE id = ${row.id}`;
  }
});

/**
 * The 17 migrations of the Nitro server, one for one, keyed `0001_<name>` … `0017_<name>` for `Migrator.fromRecord`,
 * the SQL text unchanged (`sqlite_schema` keeps it as written), then the Effect server's. Never change a migration
 * that has shipped, add one.
 */
export const MIGRATIONS: Record<string, Migration> = {
  // key/value settings
  '0001_settings': statements(`CREATE TABLE settings(key TEXT PRIMARY KEY, value_json TEXT NOT NULL);`),
  // llama-server profiles
  '0002_profiles': statements(`CREATE TABLE profiles(
    id INTEGER PRIMARY KEY,
    name TEXT NOT NULL UNIQUE,
    model_path TEXT NOT NULL,
    mmproj_path TEXT,
    cwd TEXT,
    host TEXT,
    port INTEGER,
    args_json TEXT NOT NULL,
    env_json TEXT NOT NULL,
    source TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  );`),
  // cached GGUF summaries (key: path; stamp: mtime and size of each part)
  '0003_model_cache': statements(
    `CREATE TABLE model_cache(path TEXT PRIMARY KEY, stamp TEXT NOT NULL, summary_json TEXT NOT NULL, read_at INTEGER NOT NULL);`,
  ),
  // chat conversations
  '0004_conversations': statements(`CREATE TABLE conversations(
    id INTEGER PRIMARY KEY,
    title TEXT NOT NULL,
    profile_id INTEGER REFERENCES profiles(id) ON DELETE SET NULL,
    model_path TEXT,
    sampling_json TEXT NOT NULL,
    system_prompt TEXT NOT NULL,
    thinking INTEGER NOT NULL DEFAULT 1,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  );`),
  // messages (reasoning kept separate, generation status, stats taken from the timings)
  '0005_messages': statements(`CREATE TABLE messages(
    id INTEGER PRIMARY KEY,
    conversation_id INTEGER NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
    role TEXT NOT NULL,
    content TEXT NOT NULL,
    reasoning TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL,
    error TEXT,
    stats_json TEXT,
    model_path TEXT,
    created_at INTEGER NOT NULL
  );`),
  '0006_messages_by_conversation': statements(
    `CREATE INDEX messages_by_conversation ON messages(conversation_id, id);`,
  ),
  // benchmark runs (args_json = BenchSpec, frozen hardware, stats_json = { pp, tg, draftAcceptPct })
  '0007_bench_runs': statements(`CREATE TABLE bench_runs(
    id INTEGER PRIMARY KEY,
    kind TEXT NOT NULL,
    status TEXT NOT NULL,
    model_path TEXT NOT NULL,
    profile_id INTEGER REFERENCES profiles(id) ON DELETE SET NULL,
    args_json TEXT NOT NULL,
    command TEXT NOT NULL,
    hardware_json TEXT NOT NULL,
    pp_tps REAL,
    tg_tps REAL,
    stats_json TEXT,
    vram_mib_json TEXT NOT NULL,
    error TEXT,
    log_excerpt TEXT NOT NULL DEFAULT '',
    duration_ms INTEGER,
    sweep_id INTEGER,
    created_at INTEGER NOT NULL
  );`),
  '0008_bench_runs_by_date': statements(`CREATE INDEX bench_runs_by_date ON bench_runs(created_at DESC);`),
  // sweeps (spec_json = SweepSpec); best_run_id targets bench_runs by name, rebuilt right after
  '0009_sweeps': statements(`CREATE TABLE sweeps(
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    status TEXT NOT NULL,
    model_path TEXT NOT NULL,
    profile_id INTEGER REFERENCES profiles(id) ON DELETE SET NULL,
    spec_json TEXT NOT NULL,
    best_run_id INTEGER REFERENCES bench_runs(id) ON DELETE SET NULL,
    created_at INTEGER NOT NULL,
    finished_at INTEGER
  );`),
  // 10–14: bench_runs rebuilt with AUTOINCREMENT (a deleted id is never reused: sweeps.best_run_id relies on it), with sweep membership (sweep_id, label, estimator verdict). The milestone 5 rows are copied over.
  '0010_bench_runs_v2': statements(`CREATE TABLE bench_runs_v2(
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    kind TEXT NOT NULL,
    status TEXT NOT NULL,
    model_path TEXT NOT NULL,
    profile_id INTEGER REFERENCES profiles(id) ON DELETE SET NULL,
    args_json TEXT NOT NULL,
    command TEXT NOT NULL,
    hardware_json TEXT NOT NULL,
    pp_tps REAL,
    tg_tps REAL,
    stats_json TEXT,
    vram_mib_json TEXT NOT NULL,
    error TEXT,
    log_excerpt TEXT NOT NULL DEFAULT '',
    duration_ms INTEGER,
    sweep_id INTEGER REFERENCES sweeps(id) ON DELETE CASCADE,
    sweep_label TEXT,
    fit TEXT,
    created_at INTEGER NOT NULL
  );`),
  '0011_bench_runs_v2_copy': statements(
    `INSERT INTO bench_runs_v2(id, kind, status, model_path, profile_id, args_json, command, hardware_json, pp_tps, tg_tps, stats_json, vram_mib_json, error, log_excerpt, duration_ms, sweep_id, created_at) SELECT id, kind, status, model_path, profile_id, args_json, command, hardware_json, pp_tps, tg_tps, stats_json, vram_mib_json, error, log_excerpt, duration_ms, sweep_id, created_at FROM bench_runs;`,
  ),
  '0012_bench_runs_drop': statements(`DROP TABLE bench_runs;`),
  '0013_bench_runs_v2_rename': statements(`ALTER TABLE bench_runs_v2 RENAME TO bench_runs;`),
  '0014_bench_runs_v2_by_date': statements(`CREATE INDEX bench_runs_by_date ON bench_runs(created_at DESC);`),
  '0015_bench_runs_by_sweep': statements(`CREATE INDEX bench_runs_by_sweep ON bench_runs(sweep_id, id);`),
  // Hugging Face download queue (files_json = DownloadFile[]; dir = absolute destination folder)
  '0016_downloads': statements(`CREATE TABLE downloads(
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    repo TEXT NOT NULL,
    revision TEXT NOT NULL,
    variant_key TEXT NOT NULL,
    name TEXT NOT NULL,
    quant TEXT,
    kind TEXT NOT NULL,
    dir TEXT NOT NULL,
    files_json TEXT NOT NULL,
    status TEXT NOT NULL,
    bytes_done INTEGER NOT NULL DEFAULT 0,
    total_bytes INTEGER NOT NULL,
    error TEXT,
    code TEXT,
    created_at INTEGER NOT NULL,
    finished_at INTEGER
  );`),
  // profiles rebuilt with AUTOINCREMENT, ids kept: a deleted profile's id is never given to a new one, so a run, a
  // sweep, a conversation or the last started profile never points to another profile.
  '0017_profiles_autoincrement': rebuild({
    version: 17,
    sqls: [
      `CREATE TABLE profiles_v2(
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        name TEXT NOT NULL UNIQUE,
        model_path TEXT NOT NULL,
        mmproj_path TEXT,
        cwd TEXT,
        host TEXT,
        port INTEGER,
        args_json TEXT NOT NULL,
        env_json TEXT NOT NULL,
        source TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );`,
      `INSERT INTO profiles_v2(id, name, model_path, mmproj_path, cwd, host, port, args_json, env_json, source, created_at, updated_at) SELECT id, name, model_path, mmproj_path, cwd, host, port, args_json, env_json, source, created_at, updated_at FROM profiles;`,
      `DROP TABLE profiles;`,
      `ALTER TABLE profiles_v2 RENAME TO profiles;`,
    ],
  }),
  // the draft model and the speculative types of a profile, out of its arguments (#174)
  '0018_profiles_draft': profilesDraft,
  // quality benchmark runs (sampling_json = QualitySamplingStored, server_json = QualityServer, error_json = { tag,
  // message }, total_items = the items planned) and their items, one per sample of a question, written as each ends
  '0019_quality': statements(
    `CREATE TABLE quality_runs(
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    benchmark TEXT NOT NULL,
    size INTEGER NOT NULL,
    samples INTEGER NOT NULL,
    concurrency INTEGER NOT NULL,
    sampling_json TEXT NOT NULL,
    status TEXT NOT NULL,
    error_json TEXT,
    server_json TEXT NOT NULL,
    model_path TEXT,
    profile_id INTEGER REFERENCES profiles(id) ON DELETE SET NULL,
    dataset_version TEXT NOT NULL,
    prompt_version INTEGER NOT NULL,
    total_items INTEGER NOT NULL,
    created_at INTEGER NOT NULL,
    started_at INTEGER,
    finished_at INTEGER
  );`,
    `CREATE TABLE quality_items(
    run_id INTEGER NOT NULL REFERENCES quality_runs(id) ON DELETE CASCADE,
    question_id TEXT NOT NULL,
    sample INTEGER NOT NULL,
    status TEXT NOT NULL,
    extracted TEXT,
    expected TEXT NOT NULL,
    tokens INTEGER,
    duration_ms INTEGER NOT NULL,
    content TEXT NOT NULL,
    PRIMARY KEY(run_id, question_id, sample)
  );`,
  ),
  // the time a quality run spent stopped before its resumes, left out of its duration
  '0020_quality_paused': statements(`ALTER TABLE quality_runs ADD COLUMN paused_ms INTEGER NOT NULL DEFAULT 0;`),
  // where each downloaded file comes from (key: its path), filled from the finished downloads still in the queue: the
  // last one that names a path wins; `mtime` is unknown for those
  '0021_model_sources': statements(
    `CREATE TABLE model_sources(
    path TEXT PRIMARY KEY,
    repo TEXT NOT NULL,
    revision TEXT,
    repo_path TEXT NOT NULL,
    size INTEGER NOT NULL,
    sha256 TEXT,
    mtime INTEGER,
    downloaded_at INTEGER NOT NULL
  );`,
    `INSERT OR REPLACE INTO model_sources(path, repo, revision, repo_path, size, sha256, mtime, downloaded_at)
    SELECT d.dir || '/' || json_extract(f.value, '$.path'), d.repo, d.revision, json_extract(f.value, '$.path'),
      json_extract(f.value, '$.size'), json_extract(f.value, '$.sha256'), NULL, COALESCE(d.finished_at, d.created_at)
    FROM downloads d, json_each(CASE WHEN json_valid(d.files_json) THEN d.files_json ELSE '[]' END) f
    WHERE d.status = 'done' AND f.type = 'object' AND json_type(f.value, '$.path') = 'text'
      AND json_type(f.value, '$.size') = 'integer'
    ORDER BY d.id;`,
  ),
  // a download that replaces the version on disk (an update): its files go in place together, once all are checked
  '0022_downloads_replaces': statements(`ALTER TABLE downloads ADD COLUMN replaces INTEGER NOT NULL DEFAULT 0;`),
  // the models whose quantization had no name yet are read again
  '0023_model_cache_quant': statements(`DELETE FROM model_cache WHERE summary_json LIKE '%"quant":"?"%';`),
  // the version of the file each `.part` holds the start of: resumed for the same one only
  '0024_download_parts': statements(`CREATE TABLE download_parts(
    path TEXT PRIMARY KEY,
    version TEXT NOT NULL
  );`),
  // every model is read again: heads given per layer were read as one, a truncated file as a whole one
  '0025_model_cache_heads': statements(`DELETE FROM model_cache;`),
  // conversations and messages rebuilt with AUTOINCREMENT, ids kept: a deleted conversation's id is never given to a
  // new one, which a tab still open on the old one would write into.
  '0026_chat_autoincrement': rebuild({
    version: 26,
    sqls: [
      `CREATE TABLE conversations_v2(
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        title TEXT NOT NULL,
        profile_id INTEGER REFERENCES profiles(id) ON DELETE SET NULL,
        model_path TEXT,
        sampling_json TEXT NOT NULL,
        system_prompt TEXT NOT NULL,
        thinking INTEGER NOT NULL DEFAULT 1,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );`,
      `INSERT INTO conversations_v2(id, title, profile_id, model_path, sampling_json, system_prompt, thinking, created_at, updated_at) SELECT id, title, profile_id, model_path, sampling_json, system_prompt, thinking, created_at, updated_at FROM conversations;`,
      `DROP TABLE conversations;`,
      `ALTER TABLE conversations_v2 RENAME TO conversations;`,
      `CREATE TABLE messages_v2(
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        conversation_id INTEGER NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
        role TEXT NOT NULL,
        content TEXT NOT NULL,
        reasoning TEXT NOT NULL DEFAULT '',
        status TEXT NOT NULL,
        error TEXT,
        stats_json TEXT,
        model_path TEXT,
        created_at INTEGER NOT NULL
      );`,
      `INSERT INTO messages_v2(id, conversation_id, role, content, reasoning, status, error, stats_json, model_path, created_at) SELECT id, conversation_id, role, content, reasoning, status, error, stats_json, model_path, created_at FROM messages;`,
      `DROP TABLE messages;`,
      `ALTER TABLE messages_v2 RENAME TO messages;`,
      `CREATE INDEX messages_by_conversation ON messages(conversation_id, id);`,
    ],
  }),
};
