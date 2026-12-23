/**
 * Path classifier for `.github/workflows/ci.yml`: decides which jobs a pull request needs from its changed files.
 *
 *   gh api --paginate "repos/$GH_REPO/pulls/$PR/files" --jq '.[].filename' \
 *     | node scripts/ci/changes.ts --event pull_request
 *
 * On `push` (master) every job runs except `site` (`site-deploy.yml` builds and link-checks the website on master);
 * on `workflow_dispatch` every job runs. When a pull request hits GitHub's 3000-file pagination cap or yields an empty
 * list, every job runs as a safe fallback.
 */
import { appendFileSync, readFileSync } from 'node:fs';
import { parseArgs } from 'node:util';

export interface ChangedJobs {
  tests: boolean;
  build: boolean;
  site: boolean;
  llamacpp_node24: boolean;
}

/** GitHub's `/pulls/{n}/files` endpoint caps at 3000 files: above that, run everything rather than miss a change. */
export const MAX_PR_FILES = 3000;

const SHARED_INFRA = new Set([
  'package.json',
  'pnpm-lock.yaml',
  'pnpm-workspace.yaml',
  '.node-version',
  '.github/workflows/ci.yml',
]);

const SITE_FILES = new Set(['app/build/siteOpenApi.ts', 'app/server/http/OpenApiDocs.ts']);

const BUILD_SCRIPTS = new Set(['scripts/prepack.ts', 'scripts/smoke.ts']);

const ROOT_TSCONFIG = /^tsconfig[^/]*\.json$/;
const NON_RUNTIME_FILE = /(?:^|\/)(?:testdata\/|[^/]+\.test\.tsx?$)|\.mdx?$/;

function isSharedInfra(file: string): boolean {
  return SHARED_INFRA.has(file) || file.startsWith('.github/actions/setup/');
}

/** Which conditional jobs of `ci.yml` need to run for `files` on `eventName`. */
export function classifyChanges(files: readonly string[], eventName: string): ChangedJobs {
  if (eventName !== 'pull_request') {
    return {
      tests: true,
      build: true,
      site: eventName === 'workflow_dispatch',
      llamacpp_node24: true,
    };
  }

  const normalized = files.map((line) => line.trim()).filter((line) => line !== '');
  if (normalized.length === 0 || normalized.length >= MAX_PR_FILES) {
    return { tests: true, build: true, site: true, llamacpp_node24: true };
  }

  const jobs: ChangedJobs = { tests: false, build: false, site: false, llamacpp_node24: false };

  for (const file of normalized) {
    if (isSharedInfra(file)) {
      jobs.tests = true;
      jobs.build = true;
      jobs.site = true;
    }

    if (ROOT_TSCONFIG.test(file)) {
      jobs.tests = true;
      jobs.build = true;
    }

    if (
      file === 'vitest.config.ts' ||
      file.startsWith('app/') ||
      file.startsWith('packages/') ||
      file.startsWith('scripts/') ||
      file.startsWith('site/') ||
      file.startsWith('testdata/')
    ) {
      jobs.tests = true;
    }

    if (
      BUILD_SCRIPTS.has(file) ||
      ((file.startsWith('app/') || file.startsWith('packages/')) && !NON_RUNTIME_FILE.test(file))
    ) {
      jobs.build = true;
    }

    if (
      SITE_FILES.has(file) ||
      file.startsWith('site/') ||
      file.startsWith('packages/webui-theme/') ||
      file.startsWith('packages/webui-shared/')
    ) {
      jobs.site = true;
    }

    if (file.startsWith('packages/llamacpp-js/') || file === '.github/workflows/ci.yml') {
      jobs.llamacpp_node24 = true;
    }
  }

  return jobs;
}

/** Formats `jobs` as GitHub Actions step outputs (`key=true|false`). */
export function formatGithubOutputs(jobs: ChangedJobs): string {
  const lines = [
    `tests=${String(jobs.tests)}`,
    `build=${String(jobs.build)}`,
    `site=${String(jobs.site)}`,
    `llamacpp_node24=${String(jobs.llamacpp_node24)}`,
  ];
  return `${lines.join('\n')}\n`;
}

function main(argv: string[], env: NodeJS.ProcessEnv): number {
  const { values } = parseArgs({
    args: argv,
    options: { event: { type: 'string' } },
    strict: true,
    allowPositionals: false,
  });

  const eventName = values.event ?? env.GITHUB_EVENT_NAME ?? 'pull_request';
  const files = eventName === 'pull_request' ? readFileSync(0, 'utf8').split(/\r?\n/) : [];
  const jobs = classifyChanges(files, eventName);
  const outputs = formatGithubOutputs(jobs);

  if (env.GITHUB_OUTPUT) {
    appendFileSync(env.GITHUB_OUTPUT, outputs, 'utf8');
  }

  process.stdout.write(`changes (${eventName}): ${outputs.trim().replaceAll('\n', ', ')}\n`);
  return 0;
}

if (import.meta.main) process.exitCode = main(process.argv.slice(2), process.env);
