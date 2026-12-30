// `--affected`: the scenarios a diff can move, from a table of the repository's paths. Every folder of code has its own
// entry (affected.test.ts fails otherwise), so a new folder is placed in the table by the change that adds it. A file
// that no entry covers counts as touching every scenario: measuring too much is safer than missing a change.
import { execFileSync } from 'node:child_process';
import { SCENARIO_NAMES, type ScenarioName } from './results.ts';
import { REPO } from './target.ts';

export type Moves = readonly ScenarioName[] | 'all';

export interface Entry {
  /** a path of the repository: a folder ends with `/`, anything else is one file */
  path: string;
  moves: Moves;
}

/** The folders whose every subfolder must have its own entry. */
export const CODE_ROOTS = ['app/server/', 'app/src/', 'app/src/features/', 'packages/'] as const;

/** What the app's shell (layout, sidebar, shared components) moves: every page and the Dashboard's figures. */
const SHELL: Moves = ['load', 'wire', 'dashboard', 'soak', 'aurora', 'chat', 'pages'];
const NONE: Moves = [];

export const AFFECTED: readonly Entry[] = [
  // The client
  { path: 'app/src/', moves: SHELL },
  { path: 'app/src/app/', moves: SHELL },
  { path: 'app/src/components/', moves: SHELL },
  { path: 'app/src/lib/', moves: SHELL },
  { path: 'app/src/features/bench/', moves: ['wire', 'pages'] },
  { path: 'app/src/features/chat/', moves: ['wire', 'chat', 'pages'] },
  {
    path: 'app/src/features/dashboard/',
    moves: ['load', 'wire', 'launch', 'dashboard', 'soak', 'aurora', 'generation'],
  },
  { path: 'app/src/features/home/', moves: ['load', 'wire', 'pages'] },
  { path: 'app/src/features/logs/', moves: ['wire', 'pages'] },
  { path: 'app/src/features/memory/', moves: ['wire', 'pages'] },
  { path: 'app/src/features/models/', moves: ['wire', 'pages'] },
  { path: 'app/src/features/_placeholder/', moves: ['wire', 'pages'] },
  { path: 'app/src/features/profiles/', moves: ['wire', 'pages'] },
  { path: 'app/src/features/quality/', moves: ['wire', 'pages'] },
  { path: 'app/src/features/server/', moves: ['wire', 'pages'] },
  { path: 'app/src/features/settings/', moves: ['wire', 'pages'] },
  { path: 'app/src/features/system/', moves: ['wire', 'pages'] },
  { path: 'app/src/features/topology/', moves: ['wire', 'pages'] },
  { path: 'app/src/features/tuning/', moves: ['wire', 'pages'] },
  // The server: its root files (main.ts, App.ts) start everything
  { path: 'app/server/', moves: ['startup', 'idle', 'wire', 'api'] },
  { path: 'app/server/bench/', moves: ['wire', 'api'] },
  { path: 'app/server/chat/', moves: ['generation', 'chat'] },
  { path: 'app/server/collectors/', moves: ['idle', 'wire', 'dashboard', 'soak', 'collectors'] },
  { path: 'app/server/compat/', moves: ['wire', 'api'] },
  { path: 'app/server/config/', moves: ['startup'] },
  { path: 'app/server/contract/', moves: NONE },
  { path: 'app/server/db/', moves: ['startup', 'wire', 'api'] },
  { path: 'app/server/downloads/', moves: ['wire', 'api'] },
  { path: 'app/server/flags/', moves: ['wire', 'launch', 'api'] },
  { path: 'app/server/hardware/', moves: ['wire', 'pages', 'api'] },
  { path: 'app/server/health/', moves: ['startup'] },
  { path: 'app/server/hf/', moves: ['wire', 'pages'] },
  { path: 'app/server/http/', moves: ['startup', 'load', 'wire', 'pages', 'api'] },
  { path: 'app/server/llama/', moves: ['launch', 'generation', 'chat', 'tps'] },
  { path: 'app/server/llamaBuild/', moves: ['wire', 'api'] },
  { path: 'app/server/logs/', moves: ['wire', 'launch', 'pages', 'api'] },
  { path: 'app/server/memory/', moves: ['wire', 'launch', 'pages', 'api'] },
  { path: 'app/server/models/', moves: ['wire', 'pages', 'api'] },
  { path: 'app/server/monitor/', moves: ['idle', 'wire', 'dashboard', 'soak'] },
  { path: 'app/server/process/', moves: ['startup', 'launch', 'collectors'] },
  { path: 'app/server/profiles/', moves: ['wire', 'launch', 'api'] },
  { path: 'app/server/quality/', moves: ['wire', 'api'] },
  { path: 'app/server/runtime/', moves: ['startup', 'idle'] },
  { path: 'app/server/settings/', moves: ['wire', 'api'] },
  { path: 'app/server/supervisor/', moves: ['launch', 'dashboard', 'tps'] },
  { path: 'app/server/testing/', moves: NONE },
  { path: 'app/server/tuning/', moves: ['wire', 'pages', 'api'] },
  { path: 'app/server/ws/', moves: ['idle', 'wire', 'launch', 'dashboard', 'soak'] },
  // The packages
  { path: 'packages/webui-shared/', moves: ['load', 'wire', 'dashboard', 'chat', 'pages', 'api'] },
  // The parsers of llama.cpp's formats: mostly the server's
  { path: 'packages/webui-shared/src/llama/', moves: ['launch', 'dashboard', 'tps', 'collectors'] },
  { path: 'packages/webui-theme/', moves: ['load', 'wire', 'dashboard', 'aurora', 'pages'] },
  // The runtime, build and dependencies can move every scenario.
  { path: '.node-version', moves: 'all' },
  { path: 'app/build/', moves: 'all' },
  { path: 'app/bin/', moves: ['startup'] },
  { path: 'app/index.html', moves: 'all' },
  { path: 'app/vite.config.ts', moves: 'all' },
  { path: 'app/package.json', moves: 'all' },
  { path: 'package.json', moves: 'all' },
  { path: 'pnpm-lock.yaml', moves: 'all' },
  { path: 'pnpm-workspace.yaml', moves: 'all' },
  // Nothing the app runs. scripts/profiling/ too: the head's copy of the tool measures both sides.
  { path: 'app/components.json', moves: NONE },
  { path: 'scripts/', moves: NONE },
  { path: 'site/', moves: NONE },
  { path: 'docs/', moves: NONE },
  { path: 'testdata/', moves: NONE },
  { path: '.github/', moves: NONE },
  { path: '.claude/', moves: NONE },
  { path: '.gitignore', moves: NONE },
  { path: '.git-blame-ignore-revs', moves: NONE },
  { path: 'LICENSE', moves: NONE },
  { path: 'skills-lock.json', moves: NONE },
  { path: 'vitest.config.ts', moves: NONE },
];

/** Files that never reach the build, wherever they are: tests, their data, Markdown, configs of the tools. */
const OUTSIDE_THE_APP = [
  /\.test\.tsx?$/,
  /(^|\/)testdata\//,
  /\.mdx?$/,
  /(^|\/)oxlint\.[^/]*\.ts$/,
  /(^|\/)oxfmt\.config\.ts$/,
  /(^|\/)tsconfig[^/]*\.json$/,
];

/** The entry that decides for a file: the longest path that is the file or one of its folders; null when none. */
export function entryOf(file: string, table: readonly Entry[] = AFFECTED): Entry | null {
  let best: Entry | null = null;
  for (const entry of table) {
    const covers = entry.path.endsWith('/') ? file.startsWith(entry.path) : file === entry.path;
    if (covers && (best === null || entry.path.length > best.path.length)) best = entry;
  }
  return best;
}

export interface Affected {
  /** in the order of SCENARIO_NAMES */
  scenarios: ScenarioName[];
  /** for each scenario, the first file that brought it */
  why: Partial<Record<ScenarioName, string>>;
  /** the files no entry covers: each one counted as touching every scenario */
  unknown: string[];
}

export function affectedScenarios(files: readonly string[], table: readonly Entry[] = AFFECTED): Affected {
  const why: Partial<Record<ScenarioName, string>> = {};
  const unknown: string[] = [];
  for (const file of files) {
    if (OUTSIDE_THE_APP.some((re) => re.test(file))) continue;
    const entry = entryOf(file, table);
    if (entry === null) unknown.push(file);
    const moves = entry === null ? 'all' : entry.moves;
    for (const name of moves === 'all' ? SCENARIO_NAMES : moves) why[name] ??= file;
  }
  return { scenarios: SCENARIO_NAMES.filter((name) => why[name] !== undefined), why, unknown };
}

const git = (args: string[], repo: string): string =>
  execFileSync('git', ['-C', repo, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });

/**
 * The files the working tree changes since it left `base`: from their merge base (what a pull request changes, not
 * what its base did since), staged, unstaged and untracked, a rename as both its names.
 */
export function changedFiles(base: string, repo = REPO): string[] {
  const from = git(['merge-base', base, 'HEAD'], repo).trim();
  const tracked = git(['diff', '--name-only', '--no-renames', from], repo);
  const untracked = git(['ls-files', '--others', '--exclude-standard'], repo);
  const files = `${tracked}\n${untracked}`.split('\n').filter((line) => line !== '');
  return [...new Set(files)].toSorted();
}
