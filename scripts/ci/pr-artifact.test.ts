import { expect, test } from 'vitest';
import { combineTestAndCoverageReport, formatTestSummary, publishArtifact } from './pr-artifact.ts';

test('publishArtifact sends PUT with commit_oid and builds the PR artifact URL', async () => {
  const calls: { url: string; init: RequestInit }[] = [];
  const fakeFetch: typeof fetch = (input, init) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    calls.push({ url, init: init ?? {} });
    return Promise.resolve(
      new Response(JSON.stringify({ id: 99, number: 7, name: 'profiling-wire.html' }), { status: 201 }),
    );
  };

  const result = await publishArtifact({
    repo: 'SharkEzz/llama-webui',
    pr: 230,
    name: 'profiling-wire.html',
    type: 'embedded_html',
    body: '<!doctype html><html><body>ok</body></html>',
    commitOid: '0123456789abcdef0123456789abcdef01234567',
    token: 'secret-token',
    fetchImpl: fakeFetch,
  });

  expect(result).toEqual({
    number: 7,
    url: 'https://github.com/SharkEzz/llama-webui/pull/230/artifacts/7',
    created: true,
  });
  expect(calls).toHaveLength(1);
  expect(calls[0]?.url).toBe(
    'https://api.github.com/repos/SharkEzz/llama-webui/pulls/230/artifacts/profiling-wire.html',
  );
  expect(calls[0]?.init.method).toBe('PUT');
  const rawBody = calls[0]?.init.body;
  expect(typeof rawBody).toBe('string');
  expect(JSON.parse(typeof rawBody === 'string' ? rawBody : '')).toEqual({
    type: 'embedded_html',
    body: '<!doctype html><html><body>ok</body></html>',
    commit_oid: '0123456789abcdef0123456789abcdef01234567',
  });
});

test('publishArtifact marks 200 OK as updated and surfaces API errors', async () => {
  const okFetch: typeof fetch = () => Promise.resolve(new Response(JSON.stringify({ number: 3 }), { status: 200 }));
  const updated = await publishArtifact({
    repo: 'SharkEzz/llama-webui',
    pr: 12,
    name: 'tests-and-coverage.md',
    type: 'generic',
    body: '# Report\n',
    token: 'tok',
    fetchImpl: okFetch,
  });
  expect(updated.created).toBe(false);
  expect(updated.url).toBe('https://github.com/SharkEzz/llama-webui/pull/12/artifacts/3');

  const failFetch: typeof fetch = () => Promise.resolve(new Response('forbidden', { status: 403 }));
  await expect(
    publishArtifact({
      repo: 'SharkEzz/llama-webui',
      pr: 12,
      name: 'tests-and-coverage.md',
      type: 'generic',
      body: '# Report\n',
      token: 'tok',
      fetchImpl: failFetch,
    }),
  ).rejects.toThrow('HTTP 403');
});

test('formatTestSummary summarizes passing Vitest JSON output', () => {
  const md = formatTestSummary({
    success: true,
    numTotalTestSuites: 226,
    numPassedTestSuites: 226,
    numFailedTestSuites: 0,
    numPendingTestSuites: 0,
    numTotalTests: 1450,
    numPassedTests: 1439,
    numFailedTests: 0,
    numPendingTests: 11,
    numTodoTests: 0,
    testResults: [],
  });

  expect(md).toContain('## Test results (Passed)');
  expect(md).toContain('| Test files | 226 | 0 | 0 | 226 |');
  expect(md).toContain('| Tests | 1439 | 0 | 11 | 1450 |');
  expect(md).not.toContain('### Failed tests');
});

test('formatTestSummary lists failing tests with workspace-relative paths and plain messages', () => {
  const md = formatTestSummary(
    {
      success: false,
      numTotalTestSuites: 2,
      numPassedTestSuites: 1,
      numFailedTestSuites: 1,
      numPendingTestSuites: 0,
      numTotalTests: 5,
      numPassedTests: 4,
      numFailedTests: 1,
      numPendingTests: 0,
      numTodoTests: 0,
      testResults: [
        {
          name: '/work/repo/app/server/demo.test.ts',
          status: 'failed',
          assertionResults: [
            {
              status: 'failed',
              fullName: 'demo rejects bad input',
              failureMessages: ['\u001B[31mAssertionError: expected 1 to be 2\u001B[39m\n```bad```'],
            },
          ],
        },
      ],
    },
    '/work/repo',
  );

  expect(md).toContain('## Test results (Failed)');
  expect(md).toContain('### Failed tests');
  expect(md).toContain('**`app/server/demo.test.ts`** — demo rejects bad input');
  expect(md).toContain("AssertionError: expected 1 to be 2\n'''bad'''");
  expect(md).not.toContain('\u001B[');
});

test('combineTestAndCoverageReport joins non-empty sections cleanly', () => {
  expect(combineTestAndCoverageReport('## Tests\n', '## Coverage\n')).toBe('## Tests\n\n---\n\n## Coverage\n');
  expect(combineTestAndCoverageReport('## Tests\n', '   ')).toBe('## Tests\n');
  expect(combineTestAndCoverageReport(null, null)).toBe('');
});
