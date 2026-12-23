import { expect, test } from 'vitest';
import { classifyChanges, formatGithubOutputs, MAX_PR_FILES } from './changes.ts';

test('non-PR events run everything, except site on push to master (handled by site-deploy.yml)', () => {
  expect(classifyChanges([], 'push')).toEqual({
    tests: true,
    build: true,
    site: false,
    llamacpp_node24: true,
  });
  expect(classifyChanges([], 'workflow_dispatch')).toEqual({
    tests: true,
    build: true,
    site: true,
    llamacpp_node24: true,
  });
});

test('a docs-only or Claude-workflow PR skips tests, build, site and llamacpp-js Node 24', () => {
  expect(
    classifyChanges(['README.md', 'CLAUDE.md', 'docs/design.md', '.github/workflows/claude.yml'], 'pull_request'),
  ).toEqual({
    tests: false,
    build: false,
    site: false,
    llamacpp_node24: false,
  });
});

test('a site-only PR runs tests and site, skipping build and llamacpp-js Node 24', () => {
  expect(classifyChanges(['site/content/docs/server.mdx'], 'pull_request')).toEqual({
    tests: true,
    build: false,
    site: true,
    llamacpp_node24: false,
  });
});

test('a server test-only PR runs tests without rebuilding the package or the site', () => {
  expect(classifyChanges(['app/server/models/http.test.ts', 'testdata/sample.json'], 'pull_request')).toEqual({
    tests: true,
    build: false,
    site: false,
    llamacpp_node24: false,
  });
});

test('a server runtime change runs tests and build, and triggers site when OpenAPI docs change', () => {
  expect(classifyChanges(['app/server/models/http.ts'], 'pull_request')).toEqual({
    tests: true,
    build: true,
    site: false,
    llamacpp_node24: false,
  });
  expect(classifyChanges(['app/server/http/OpenApiDocs.ts'], 'pull_request')).toEqual({
    tests: true,
    build: true,
    site: true,
    llamacpp_node24: false,
  });
});

test('shared packages trigger the exact downstream jobs that depend on them', () => {
  expect(classifyChanges(['packages/llamacpp-js/src/client.ts'], 'pull_request')).toEqual({
    tests: true,
    build: true,
    site: false,
    llamacpp_node24: true,
  });
  expect(classifyChanges(['packages/webui-shared/src/ws.ts'], 'pull_request')).toEqual({
    tests: true,
    build: true,
    site: true,
    llamacpp_node24: false,
  });
  expect(classifyChanges(['packages/webui-theme/theme.css'], 'pull_request')).toEqual({
    tests: true,
    build: true,
    site: true,
    llamacpp_node24: false,
  });
});

test('shared lockfile, setup action and ci.yml trigger the right jobs', () => {
  expect(classifyChanges(['pnpm-lock.yaml'], 'pull_request')).toEqual({
    tests: true,
    build: true,
    site: true,
    llamacpp_node24: false,
  });
  expect(classifyChanges(['.github/actions/setup/action.yml'], 'pull_request')).toEqual({
    tests: true,
    build: true,
    site: true,
    llamacpp_node24: false,
  });
  expect(classifyChanges(['.github/workflows/ci.yml'], 'pull_request')).toEqual({
    tests: true,
    build: true,
    site: true,
    llamacpp_node24: true,
  });
});

test('empty or truncated PR file lists fall back to running every job', () => {
  const all = { tests: true, build: true, site: true, llamacpp_node24: true };
  expect(classifyChanges([], 'pull_request')).toEqual(all);
  expect(
    classifyChanges(
      Array.from({ length: MAX_PR_FILES }, (_, i) => `docs/file-${i}.md`),
      'pull_request',
    ),
  ).toEqual(all);
});

test('formatGithubOutputs emits key=value lines', () => {
  expect(formatGithubOutputs({ tests: true, build: false, site: true, llamacpp_node24: false })).toBe(
    'tests=true\nbuild=false\nsite=true\nllamacpp_node24=false\n',
  );
});
