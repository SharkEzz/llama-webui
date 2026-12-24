import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { AFFECTED, affectedScenarios, CODE_ROOTS, entryOf } from './affected.ts';
import { SCENARIO_NAMES } from './results.ts';
import { REPO } from './target.ts';

const tracked = execFileSync('git', ['-C', REPO, 'ls-files'], { encoding: 'utf8' }).split('\n').filter(Boolean);

test('every folder of code has its own entry in the table (#108)', () => {
  const folders = new Set<string>();
  for (const file of tracked)
    for (const root of CODE_ROOTS) {
      if (!file.startsWith(root)) continue;
      const [child, ...rest] = file.slice(root.length).split('/');
      if (child !== undefined && rest.length > 0) folders.add(`${root}${child}/`);
    }
  // A root inside another (app/src/features/) is covered by its own subfolders' entries.
  const listed = new Set<string>([...AFFECTED.map((e) => e.path), ...CODE_ROOTS]);
  expect([...folders].filter((folder) => !listed.has(folder)).toSorted()).toEqual([]);
});

test('every entry names a path of the repository, once (#108)', () => {
  expect(AFFECTED.map((e) => e.path).filter((path) => !existsSync(join(REPO, path)))).toEqual([]);
  expect(new Set(AFFECTED.map((e) => e.path)).size).toBe(AFFECTED.length);
});

test('every tracked file outside the tests is covered by an entry (#108)', () => {
  expect(affectedScenarios(tracked).unknown).toEqual([]);
});

test('the longest path decides, a file is matched whole (#108)', () => {
  expect(entryOf('app/server/main.ts')?.path).toBe('app/server/');
  expect(entryOf('app/server/chat/Chat.ts')?.path).toBe('app/server/chat/');
  expect(entryOf('package.json')?.path).toBe('package.json');
  expect(entryOf('app/package.json')?.path).toBe('app/package.json');
  expect(entryOf('package.json.bak')).toBeNull();
});

test('a diff gives the scenarios its files move, in the order of the list, with the file that brought each (#108)', () => {
  const a = affectedScenarios(['app/server/chat/Chat.ts', 'app/src/features/chat/ChatPage.tsx']);
  expect(a.scenarios).toEqual(['wire', 'generation', 'chat', 'pages']);
  expect(a.why).toEqual({
    wire: 'app/src/features/chat/ChatPage.tsx',
    generation: 'app/server/chat/Chat.ts',
    chat: 'app/server/chat/Chat.ts',
    pages: 'app/src/features/chat/ChatPage.tsx',
  });
});

test('tests, docs, the site and the tools move nothing (#108)', () => {
  const files = [
    'app/server/chat/Chat.test.ts',
    'app/src/lib/format.test.tsx',
    'site/content/docs/index.mdx',
    'CLAUDE.md',
    'scripts/profiling/run.ts',
    'app/server/oxlint.config.ts',
    'packages/webui-shared/src/llama/flags.test.ts',
    'app/server/testing/llama.ts',
    '.github/workflows/ci.yml',
  ];
  expect(affectedScenarios(files)).toEqual({ scenarios: [], why: {}, unknown: [] });
});

test('the Node.js version, the lockfile and a file no entry covers move every scenario (#108)', () => {
  const runtime = affectedScenarios(['.node-version']);
  expect(runtime.unknown).toEqual([]);
  expect(runtime.scenarios).toEqual([...SCENARIO_NAMES]);
  expect(affectedScenarios(['pnpm-lock.yaml']).scenarios).toEqual([...SCENARIO_NAMES]);
  const unknown = affectedScenarios(['new-top-level.ts']);
  expect(unknown.scenarios).toEqual([...SCENARIO_NAMES]);
  expect(unknown.unknown).toEqual(['new-top-level.ts']);
});
