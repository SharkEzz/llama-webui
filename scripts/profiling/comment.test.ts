import { expect, test } from 'vitest';
import { CI_MARKER, lastLines, parseComment, reply, withoutPaths } from './comment.ts';

const args = (body: string) => {
  const parsed = parseComment(body);
  return parsed.ok ? parsed.args : parsed.error;
};

test('a bare /profiling measures what the diff moves; scenarios and --profile are taken from the first line (#108)', () => {
  expect(args('/profiling')).toEqual(['--affected']);
  expect(args('/profiling --profile 6')).toEqual(['--affected', '--profile', '6']);
  expect(args('/profiling all')).toEqual(['all']);
  expect(args('/profiling chat  dashboard chat')).toEqual(['chat', 'dashboard']);
  expect(args('  /profiling all --profile 6\r\nand a word about why')).toEqual(['all', '--profile', '6']);
  expect(args('/profiling --profile=12 idle')).toEqual(['idle', '--profile', '12']);
});

test('anything that is not a scenario or --profile <integer> is refused, and never echoed', () => {
  expect(args('/profiling chat; rm -rf ~')).toBe('word 1 after `/profiling` is neither a scenario nor `--profile`');
  expect(args('/profiling $(id)')).toContain('word 1');
  expect(args('/profiling chat --name x')).toContain('word 2');
  expect(args('/profiling --base master')).toContain('word 1');
  expect(args('/profiling --profile')).toContain('`--profile` takes a profile id');
  expect(args('/profiling --profile -1')).toContain('`--profile` takes a profile id');
  expect(args('/profiling --profile 6;id')).toContain('`--profile` takes a profile id');
});

test('a comment that is not the command is refused', () => {
  expect(args('/profilingx')).toContain('does not start with');
  expect(args('please /profiling')).toContain('does not start with');
  expect(args('')).toContain('does not start with');
  expect(args('thanks\n/profiling')).toContain('does not start with');
});

test('every argument a comment yields is a scenario name, --profile or digits', () => {
  for (const body of ['/profiling', '/profiling all', '/profiling load pages --profile 3', '/profiling --profile=9'])
    for (const arg of args(body)) expect(arg).toMatch(/^([a-z]+|--affected|--profile|\d+)$/);
});

test('paths of the runner are replaced, the longest first', () => {
  const paths = { '<home>': '/home/me', '<repo>': '/home/me/work/repo', '<none>': undefined, '<root>': '/' };
  expect(withoutPaths('see /home/me/work/repo/.cache/x and /home/me/data', paths)).toBe(
    'see <repo>/.cache/x and <home>/data',
  );
});

test('the last lines of a log come without colours or blank lines', () => {
  expect(lastLines('one\n\n\u001B[33mtwo\u001B[0m\nthree\n', 2)).toBe('two\nthree');
});

const input = {
  summary: null,
  exitCode: null,
  log: '',
  sha: '0123456789abcdef',
  base: 'master',
  runUrl: 'https://example.invalid/run/1',
  reportUrl: null,
  paths: { '<home>': '/home/me' },
  ci: false,
};

test('the answer is the summary when the pass wrote one, with the commit and the run', () => {
  const text = reply({ ...input, summary: '## Profiling: `a` against `b`\n\nNone.\n', exitCode: 0 });
  expect(text).toBe(
    '## Profiling: `a` against `b`\n\nNone.\n\nCommit `012345678` against `master` · [workflow run](https://example.invalid/run/1)\n',
  );
  expect(reply({ ...input, summary: 'S\n', exitCode: 1 })).toContain('The command ended with exit code 1.');
});

test('the answer links the report when one was uploaded', () => {
  const text = reply({ ...input, summary: 'S\n', exitCode: 0, reportUrl: 'https://example.invalid/artifacts/2' });
  expect(text).toContain(
    '[workflow run](https://example.invalid/run/1) · [report](https://example.invalid/artifacts/2)\n',
  );
  expect(reply({ ...input, exitCode: 1, log: 'failed\n' })).not.toContain('[report]');
});

test('the answer of a pass without a comparison is why, from the end of its output, without the runner’s paths', () => {
  const refused = reply({ ...input, exitCode: 2, log: 'profiling: port 7870 is in use\n' });
  expect(refused).toContain('## Profiling refused to run');
  expect(refused).toContain('```text\nprofiling: port 7870 is in use\n```');
  const failed = reply({ ...input, exitCode: 1, log: 'vite failed: see /home/me/work/build.log\n```\n' });
  expect(failed).toContain('## Profiling failed');
  expect(failed).toContain('see <home>/work/build.log');
  expect(failed).not.toContain('/home/me');
  expect(failed.match(/```/g)).toHaveLength(2);
  expect(reply(input)).toContain('## Profiling did not start');
});

test('a pass that found nothing to measure says so, with the files it read (#108)', () => {
  const text = reply({
    ...input,
    exitCode: 0,
    log: 'profiling: the diff against master moves no scenario\n  site/x.mdx\n',
  });
  expect(text).toContain('## Nothing to measure');
  expect(text).toContain('`/profiling all`');
  expect(text).toContain('site/x.mdx');
});

test('the deterministic job’s comment starts with its marker, and says why it fails when a figure grew (#141)', () => {
  const grew = reply({ ...input, ci: true, summary: '## Profiling: `a` against `b`\n', exitCode: 3 });
  expect(grew.startsWith(`${CI_MARKER}\n## Profiling`)).toBe(true);
  expect(grew).toContain(
    'A deterministic figure grew past its threshold: the check fails. It is not required to merge',
  );
  const nothing = reply({ ...input, ci: true, exitCode: 0, log: 'profiling: the diff against x moves no scenario\n' });
  expect(nothing).toContain('The pull request changes nothing the `wire` scenario measures.');
  expect(nothing).not.toContain('/profiling all');
  expect(reply({ ...input, summary: 'S\n', exitCode: 0 })).not.toContain(CI_MARKER);
});
