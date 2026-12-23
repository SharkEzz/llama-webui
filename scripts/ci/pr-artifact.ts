/**
 * Publishes GitHub Pull Request Artifacts (`PUT /repos/{owner}/{repo}/pulls/{pull_number}/artifacts/{name}`) and
 * builds the combined test + coverage Markdown report for `.github/workflows/ci.yml`.
 *
 *   node scripts/ci/pr-artifact.ts publish --repo owner/repo --pr 42 --name report.html \
 *     --type embedded_html --file report.html [--commit <sha>] [--if-missing ignore|fail] [--github-output url]
 *
 *   node scripts/ci/pr-artifact.ts test-coverage-report [--vitest-json test-results.json] \
 *     [--coverage-summary "$GITHUB_STEP_SUMMARY"] --out report.md [--prepend-step-summary "$GITHUB_STEP_SUMMARY"]
 */
import { appendFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { parseArgs } from 'node:util';

export type ArtifactType = 'generic' | 'embedded_html';

export interface PublishArtifactOptions {
  repo: string;
  pr: number;
  name: string;
  type: ArtifactType;
  body: string;
  commitOid?: string | undefined;
  token: string;
  apiBase?: string | undefined;
  serverUrl?: string | undefined;
  fetchImpl?: typeof fetch | undefined;
}

export interface PublishedArtifact {
  number: number;
  url: string;
  created: boolean;
}

interface FailedTestCase {
  file: string;
  title: string;
  message: string;
}

/** Reads a property off an unknown JSON value without unsafe casts. */
function field(json: unknown, key: string): unknown {
  return typeof json === 'object' && json !== null ? Reflect.get(json, key) : undefined;
}

function num(json: unknown, key: string): number {
  const value = field(json, key);
  return typeof value === 'number' && Number.isFinite(value) ? value : 0;
}

function str(json: unknown, key: string): string {
  const value = field(json, key);
  return typeof value === 'string' ? value : '';
}

function stripAnsi(text: string): string {
  // oxlint-disable-next-line no-control-regex -- ESC opens ANSI colour sequences in Vitest failure messages
  return text.replaceAll(/\u001B\[[0-9;]*[A-Za-z]/g, '');
}

/** Publishes or updates one pull request artifact via the GitHub REST API. */
export async function publishArtifact(options: PublishArtifactOptions): Promise<PublishedArtifact> {
  const [owner, repoName, extra] = options.repo.split('/');
  if (!owner || !repoName || extra !== undefined) {
    throw new Error(`pr-artifact: invalid repo “${options.repo}” (expected owner/name)`);
  }
  if (!Number.isInteger(options.pr) || options.pr <= 0) {
    throw new Error(`pr-artifact: invalid pull request number “${String(options.pr)}”`);
  }
  if (options.body.trim() === '') {
    throw new Error(`pr-artifact: refuse to publish empty body for “${options.name}”`);
  }

  const apiBase = (options.apiBase ?? 'https://api.github.com').replace(/\/+$/, '');
  const serverUrl = (options.serverUrl ?? 'https://github.com').replace(/\/+$/, '');
  const endpoint = `${apiBase}/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repoName)}/pulls/${options.pr}/artifacts/${encodeURIComponent(options.name)}`;

  const payload: { type: ArtifactType; body: string; commit_oid?: string } = {
    type: options.type,
    body: options.body,
  };
  if (options.commitOid) {
    payload.commit_oid = options.commitOid;
  }

  const doFetch = options.fetchImpl ?? fetch;
  const res = await doFetch(endpoint, {
    method: 'PUT',
    headers: {
      Accept: 'application/vnd.github+json',
      Authorization: `Bearer ${options.token}`,
      'Content-Type': 'application/json',
      'User-Agent': 'llama-webui-ci',
      'X-GitHub-Api-Version': '2022-11-28',
    },
    body: JSON.stringify(payload),
  });

  const text = await res.text();
  if (!res.ok) {
    throw new Error(`pr-artifact: PUT ${endpoint} failed with HTTP ${res.status}: ${text.slice(0, 500)}`);
  }

  const data: unknown = JSON.parse(text);
  const number = num(data, 'number');
  if (!Number.isInteger(number) || number <= 0) {
    throw new Error(`pr-artifact: API response missing artifact number: ${text.slice(0, 300)}`);
  }

  const htmlUrl = str(data, 'html_url');
  const url = htmlUrl.startsWith('https://')
    ? htmlUrl
    : `${serverUrl}/${owner}/${repoName}/pull/${options.pr}/artifacts/${number}`;
  return { number, url, created: res.status === 201 };
}

/** Strips workspace prefix from absolute Vitest paths for cleaner Markdown reports. */
function shortPath(filePath: string, workspace?: string): string {
  if (workspace) {
    const prefix = workspace.endsWith('/') ? workspace : `${workspace}/`;
    if (filePath.startsWith(prefix)) return filePath.slice(prefix.length);
  }
  return filePath;
}

/** Formats Vitest's `--reporter=json` output into a concise Markdown summary (plus failing tests, if any). */
export function formatTestSummary(vitestJson: unknown, workspace?: string): string {
  const totalSuites = num(vitestJson, 'numTotalTestSuites');
  const passedSuites = num(vitestJson, 'numPassedTestSuites');
  const failedSuites = num(vitestJson, 'numFailedTestSuites');
  const skippedSuites = num(vitestJson, 'numPendingTestSuites');

  const totalTests = num(vitestJson, 'numTotalTests');
  const passedTests = num(vitestJson, 'numPassedTests');
  const failedTests = num(vitestJson, 'numFailedTests');
  const skippedTests = num(vitestJson, 'numPendingTests') + num(vitestJson, 'numTodoTests');
  const success = field(vitestJson, 'success') === true && failedSuites === 0 && failedTests === 0;

  const failures: FailedTestCase[] = [];
  const rawResults = field(vitestJson, 'testResults');
  if (Array.isArray(rawResults)) {
    for (const suite of rawResults) {
      const file = shortPath(str(suite, 'name'), workspace);
      const assertions = field(suite, 'assertionResults');
      let foundCaseFailure = false;
      if (Array.isArray(assertions)) {
        for (const testCase of assertions) {
          if (str(testCase, 'status') !== 'failed') continue;
          foundCaseFailure = true;
          const rawMessages = field(testCase, 'failureMessages');
          const message = Array.isArray(rawMessages)
            ? rawMessages
                .filter((m): m is string => typeof m === 'string')
                .join('\n')
                .trim()
            : '';
          failures.push({
            file,
            title: str(testCase, 'fullName') || str(testCase, 'title') || '(unnamed test)',
            message: stripAnsi(message),
          });
        }
      }
      if (!foundCaseFailure && str(suite, 'status') === 'failed') {
        failures.push({
          file,
          title: 'Suite failed to load or close',
          message: stripAnsi(str(suite, 'message').trim()),
        });
      }
    }
  }

  const badge = success ? 'Passed' : 'Failed';
  const lines = [
    `## Test results (${badge})`,
    '',
    '| Scope | Passed | Failed | Skipped | Total |',
    '| --- | ---: | ---: | ---: | ---: |',
    `| Test files | ${passedSuites} | ${failedSuites} | ${skippedSuites} | ${totalSuites} |`,
    `| Tests | ${passedTests} | ${failedTests} | ${skippedTests} | ${totalTests} |`,
  ];

  if (failures.length > 0) {
    lines.push('', '### Failed tests', '');
    for (const failure of failures.slice(0, 30)) {
      lines.push(`- **\`${failure.file}\`** — ${failure.title}`);
      if (failure.message !== '') {
        const snippet = failure.message.slice(0, 1200).replaceAll('```', "'''");
        lines.push('', '```text', snippet, '```', '');
      }
    }
    if (failures.length > 30) {
      lines.push(`… and ${failures.length - 30} more failures (see the workflow run logs).`);
    }
  }

  return `${lines.join('\n').trimEnd()}\n`;
}

/** Joins the test results section and the coverage report into one Markdown document. */
export function combineTestAndCoverageReport(testMarkdown: string | null, coverageMarkdown: string | null): string {
  const parts = [testMarkdown?.trim(), coverageMarkdown?.trim()].filter(
    (part): part is string => part !== undefined && part !== '',
  );
  if (parts.length === 0) return '';
  return `${parts.join('\n\n---\n\n')}\n`;
}

async function runPublish(argv: string[], env: NodeJS.ProcessEnv): Promise<number> {
  const { values } = parseArgs({
    args: argv,
    options: {
      repo: { type: 'string' },
      pr: { type: 'string' },
      name: { type: 'string' },
      type: { type: 'string', default: 'generic' },
      file: { type: 'string' },
      commit: { type: 'string' },
      'if-missing': { type: 'string', default: 'fail' },
      'github-output': { type: 'string' },
    },
    strict: true,
    allowPositionals: false,
  });

  const repo = values.repo ?? env.GH_REPO ?? env.GITHUB_REPOSITORY ?? '';
  const prRaw = values.pr ?? '';
  const name = values.name ?? '';
  const file = values.file ?? '';
  const type = values.type;
  const ifMissing = values['if-missing'];
  const token = env.GH_TOKEN ?? env.GITHUB_TOKEN ?? '';

  if (type !== 'generic' && type !== 'embedded_html') {
    throw new Error(`pr-artifact: --type must be generic or embedded_html, got “${type}”`);
  }
  if (ifMissing !== 'fail' && ifMissing !== 'ignore') {
    throw new Error(`pr-artifact: --if-missing must be fail or ignore, got “${ifMissing}”`);
  }
  if (!file || !existsSync(file)) {
    if (ifMissing === 'ignore') {
      process.stdout.write(`pr-artifact: skipped “${name}” (missing file ${file || '<empty>'})\n`);
      return 0;
    }
    throw new Error(`pr-artifact: file not found: ${file || '<empty>'}`);
  }

  const body = readFileSync(file, 'utf8');
  if (body.trim() === '') {
    if (ifMissing === 'ignore') {
      process.stdout.write(`pr-artifact: skipped “${name}” (empty file ${file})\n`);
      return 0;
    }
    throw new Error(`pr-artifact: file is empty: ${file}`);
  }

  if (!token) {
    throw new Error('pr-artifact: missing GH_TOKEN or GITHUB_TOKEN');
  }
  if (!name) {
    throw new Error('pr-artifact: --name is required');
  }

  const published = await publishArtifact({
    repo,
    pr: Number(prRaw),
    name,
    type,
    body,
    commitOid: values.commit || undefined,
    token,
    apiBase: env.GITHUB_API_URL || undefined,
    serverUrl: env.GITHUB_SERVER_URL || undefined,
  });

  if (values['github-output'] && env.GITHUB_OUTPUT) {
    appendFileSync(env.GITHUB_OUTPUT, `${values['github-output']}=${published.url}\n`, 'utf8');
  }

  const action = published.created ? 'created' : 'updated';
  process.stdout.write(`pr-artifact: ${action} “${name}” (#${published.number}): ${published.url}\n`);
  return 0;
}

function runTestCoverageReport(argv: string[], env: NodeJS.ProcessEnv): number {
  const { values } = parseArgs({
    args: argv,
    options: {
      'vitest-json': { type: 'string' },
      'coverage-summary': { type: 'string' },
      out: { type: 'string' },
      'prepend-step-summary': { type: 'string' },
    },
    strict: true,
    allowPositionals: false,
  });

  if (!values.out) {
    throw new Error('pr-artifact: --out is required');
  }

  let testMarkdown: string | null = null;
  if (values['vitest-json'] && existsSync(values['vitest-json'])) {
    const parsed: unknown = JSON.parse(readFileSync(values['vitest-json'], 'utf8'));
    testMarkdown = formatTestSummary(parsed, env.GITHUB_WORKSPACE);
  }

  let coverageMarkdown: string | null = null;
  if (values['coverage-summary'] && existsSync(values['coverage-summary'])) {
    coverageMarkdown = readFileSync(values['coverage-summary'], 'utf8');
  }

  const combined = combineTestAndCoverageReport(testMarkdown, coverageMarkdown);
  writeFileSync(values.out, combined, 'utf8');

  if (values['prepend-step-summary'] && testMarkdown) {
    const current = existsSync(values['prepend-step-summary'])
      ? readFileSync(values['prepend-step-summary'], 'utf8')
      : '';
    writeFileSync(values['prepend-step-summary'], combineTestAndCoverageReport(testMarkdown, current), 'utf8');
  }

  return 0;
}

async function main(argv: string[], env: NodeJS.ProcessEnv): Promise<number> {
  const [command, ...rest] = argv;
  if (command === 'publish') return runPublish(rest, env);
  if (command === 'test-coverage-report') return runTestCoverageReport(rest, env);
  process.stderr.write('usage: node scripts/ci/pr-artifact.ts publish|test-coverage-report [options]\n');
  return 2;
}

if (import.meta.main) {
  process.exitCode = await main(process.argv.slice(2), process.env);
}
