import { type CompatCheck, type CompatReport, compatReport } from '@llama-webui/shared';
import { describe, expect, test } from 'vitest';
import {
  byGroup,
  columns,
  GROUP_LABEL,
  reportMarkdown,
  scoreText,
  scoreTone,
  skippedByReason,
  summary,
  versions,
} from './compatLook';

const check = (id: string, status: CompatCheck['status'], detail: string | null = null): CompatCheck => ({
  id,
  group: id.startsWith('server') ? 'server' : id.startsWith('bench') ? 'bench' : 'binary',
  label: `label of ${id}`,
  status,
  detail,
});

const report = (
  checks: CompatCheck[],
  build: string | null = 'b4242 (abc1234)',
  serverBuild: string | null = null,
): CompatReport => compatReport(checks, { version: 'v0.6.0', build, serverBuild });

const NO_SERVER = 'no llama-server is running';
const MIXED = report([
  check('binary.found', 'pass', '/usr/bin/llama-server'),
  check('binary.flags.managed', 'fail', 'missing: --props'),
  check('bench.found', 'pass'),
  check('bench.devices', 'skipped', 'llama-bench is not found'),
  check('server.health', 'skipped', NO_SERVER),
  check('server.metrics', 'skipped', NO_SERVER),
]);

describe('compatibility report look', () => {
  test('the checks go to the column of their outcome, in the order they ran (#219)', () => {
    const got = columns(MIXED);
    expect(got.pass.map((c) => c.id)).toEqual(['binary.found', 'bench.found']);
    expect(got.fail.map((c) => c.id)).toEqual(['binary.flags.managed']);
    expect(got.skipped.map((c) => c.id)).toEqual(['bench.devices', 'server.health', 'server.metrics']);
  });

  test('a column lists its checks under what they are about, without an empty group (#219)', () => {
    const { pass, fail } = columns(MIXED);
    expect(byGroup(pass).map((g) => [g.group, g.checks.map((c) => c.id)])).toEqual([
      ['binary', ['binary.found']],
      ['bench', ['bench.found']],
    ]);
    expect(byGroup(fail).map((g) => g.group)).toEqual(['binary']);
    expect(byGroup([])).toEqual([]);
  });

  test('the skipped checks are gathered under their reason (#219)', () => {
    expect(skippedByReason(columns(MIXED).skipped).map((g) => [g.reason, g.checks.map((c) => c.id)])).toEqual([
      ['llama-bench is not found', ['bench.devices']],
      [NO_SERVER, ['server.health', 'server.metrics']],
    ]);
    expect(skippedByReason([check('server.slots', 'skipped')])[0]?.reason).toBe('not run');
    expect(skippedByReason([])).toEqual([]);
  });

  test('the score, its tone and its counts (#219)', () => {
    expect([scoreText(MIXED), scoreTone(MIXED), summary(MIXED)]).toEqual([
      '66%',
      'some',
      '2 of 3 checks pass, 1 fails, 3 skipped',
    ]);
    const all = report([check('binary.found', 'pass')]);
    expect([scoreText(all), scoreTone(all), summary(all)]).toEqual(['100%', 'all', '1 of 1 check passes']);
    const two = report([check('binary.found', 'fail', 'x'), check('bench.found', 'fail', 'y')]);
    expect([scoreText(two), scoreTone(two), summary(two)]).toEqual(['0%', 'some', '0 of 2 checks pass, 2 fail']);
  });

  test('a report where nothing ran has no score (#219)', () => {
    const none = report([check('server.health', 'skipped', NO_SERVER)]);
    expect([scoreText(none), scoreTone(none), summary(none)]).toEqual(['—', 'none', 'No check ran, 1 skipped']);
  });

  test('the versions name the llama.cpp build only when it is known (#219)', () => {
    expect(versions(MIXED)).toBe('llama-webui v0.6.0 · llama.cpp b4242 (abc1234)');
    expect(versions(report([], null))).toBe('llama-webui v0.6.0');
  });

  test('the build the running server reports is named only when it is another one (#219)', () => {
    expect(versions(report([], 'b4242 (abc1234)', 'b4242-abc1234'))).toBe(
      'llama-webui v0.6.0 · llama.cpp b4242 (abc1234)',
    );
    expect(versions(report([], 'b4242 (abc1234)', 'b4200-0123456'))).toBe(
      'llama-webui v0.6.0 · llama.cpp b4242 (abc1234) · running b4200-0123456',
    );
    expect(versions(report([], null, 'b4200-0123456'))).toBe('llama-webui v0.6.0 · running b4200-0123456');
  });

  test('the report in Markdown lists the failures first, then the passes, then what was skipped (#219)', () => {
    expect(reportMarkdown(MIXED)).toBe(
      [
        '### llama-webui compatibility: 66%',
        '',
        'llama-webui v0.6.0 · llama.cpp b4242 (abc1234)',
        '2 of 3 checks pass, 1 fails, 3 skipped',
        '',
        '**Incompatible**',
        '',
        '- llama-server binary: label of binary.flags.managed (missing: --props)',
        '',
        '**Compatible**',
        '',
        '- llama-server binary: label of binary.found (/usr/bin/llama-server)',
        '- llama-bench: label of bench.found',
        '',
        '**Skipped**',
        '',
        '- llama-bench is not found: label of bench.devices',
        `- ${NO_SERVER}: label of server.health, label of server.metrics`,
        '',
      ].join('\n'),
    );
    const none = reportMarkdown(report([]));
    expect(none).toBe(
      '### llama-webui compatibility: —\n\nllama-webui v0.6.0 · llama.cpp b4242 (abc1234)\nNo check ran\n',
    );
  });

  test('every group has a name (#219)', () => {
    expect(Object.keys(GROUP_LABEL).toSorted()).toEqual(['bench', 'binary', 'server']);
  });
});
