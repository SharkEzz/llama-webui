import { expect, test } from 'vitest';
import { classifyChanges, formatGithubOutputs, MAX_PR_FILES } from './changes.ts';

test('non-PR events run everything, except site on push to master (handled by site-deploy.yml)', () => {
  expect(classifyChanges([], 'push')).toEqual({
    tests: true,
    build: true,
    site: false,
  });
  expect(classifyChanges([], 'workflow_dispatch')).toEqual({
    tests: true,
    build: true,
    site: true,
  });
});

test('a docs-only or Claude-workflow PR skips tests, build and site', () => {
  expect(
    classifyChanges(['README.md', 'CLAUDE.md', 'docs/design.md', '.github/workflows/claude.yml'], 'pull_request'),
  ).toEqual({
    tests: false,
    build: false,
    site: false,
  });
});

test('a site-only PR runs tests and site, skipping build', () => {
  expect(classifyChanges(['site/content/docs/server.mdx'], 'pull_request')).toEqual({
    tests: true,
    build: false,
    site: true,
  });
});

test('a server test-only PR runs tests without rebuilding the package or the site', () => {
  expect(classifyChanges(['app/server/models/http.test.ts', 'testdata/sample.json'], 'pull_request')).toEqual({
    tests: true,
    build: false,
    site: false,
  });
});

test('a server runtime change runs tests and build, and triggers site when OpenAPI docs change', () => {
  expect(classifyChanges(['app/server/models/http.ts'], 'pull_request')).toEqual({
    tests: true,
    build: true,
    site: false,
  });
  expect(classifyChanges(['app/server/http/OpenApiDocs.ts'], 'pull_request')).toEqual({
    tests: true,
    build: true,
    site: true,
  });
});

test('shared packages trigger the exact downstream jobs that depend on them', () => {
  expect(classifyChanges(['packages/webui-shared/src/ws.ts'], 'pull_request')).toEqual({
    tests: true,
    build: true,
    site: true,
  });
  expect(classifyChanges(['packages/webui-theme/theme.css'], 'pull_request')).toEqual({
    tests: true,
    build: true,
    site: true,
  });
});

test('shared lockfile, setup action and ci.yml trigger the right jobs', () => {
  expect(classifyChanges(['pnpm-lock.yaml'], 'pull_request')).toEqual({
    tests: true,
    build: true,
    site: true,
  });
  expect(classifyChanges(['.github/actions/setup/action.yml'], 'pull_request')).toEqual({
    tests: true,
    build: true,
    site: true,
  });
  expect(classifyChanges(['.github/workflows/ci.yml'], 'pull_request')).toEqual({
    tests: true,
    build: true,
    site: true,
  });
});

test('empty or truncated PR file lists fall back to running every job', () => {
  const all = { tests: true, build: true, site: true };
  expect(classifyChanges([], 'pull_request')).toEqual(all);
  expect(
    classifyChanges(
      Array.from({ length: MAX_PR_FILES }, (_, i) => `docs/file-${i}.md`),
      'pull_request',
    ),
  ).toEqual(all);
});

test('formatGithubOutputs emits key=value lines', () => {
  expect(formatGithubOutputs({ tests: true, build: false, site: true })).toBe('tests=true\nbuild=false\nsite=true\n');
});
