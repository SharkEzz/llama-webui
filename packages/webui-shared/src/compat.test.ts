import { describe, expect, test } from 'vitest';
import { compatReport, sameBuild } from './compat.ts';

describe('sameBuild', () => {
  test('the build of --version and the build_info of /props of one build are the same (#219)', () => {
    expect(sameBuild('b13468 (87a9305f0)', 'b13468-87a9305f0')).toBe(true);
    expect(sameBuild('b4242 (abc1234)', 'b4242-abc1234')).toBe(true);
  });

  test('another build number or another commit is another build (#219)', () => {
    expect(sameBuild('b13468 (87a9305f0)', 'b13469-87a9305f0')).toBe(false);
    expect(sameBuild('b13468 (87a9305f0)', 'b13468-0000000')).toBe(false);
    expect(sameBuild('b13468 (87a9305f0)', 'b13468')).toBe(false);
  });
});

describe('compatReport', () => {
  test('the score leaves the skipped checks out, and the builds are carried as given (#219)', () => {
    const report = compatReport(
      [
        { id: 'binary.found', group: 'binary', label: 'found', status: 'pass', detail: null },
        { id: 'binary.help', group: 'binary', label: 'help', status: 'fail', detail: 'x' },
        { id: 'server.health', group: 'server', label: 'health', status: 'skipped', detail: 'y' },
      ],
      { version: 'dev', build: 'b1 (a)', serverBuild: 'b2-b' },
    );
    expect(report).toMatchObject({ score: 50, passed: 1, failed: 1, skipped: 1, build: 'b1 (a)', serverBuild: 'b2-b' });
  });
});
