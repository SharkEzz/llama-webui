import { type CompatCheck, type CompatGroup, type CompatReport, sameBuild } from '@llama-webui/shared';
import { fmt, plural } from '@/lib/format';

/** What each group of checks is about, as the page names it. */
export const GROUP_LABEL: Record<CompatGroup, string> = {
  binary: 'llama-server binary',
  bench: 'llama-bench',
  server: 'Running llama-server',
};

/** The checks of a report by outcome: the two columns of the page, and what did not run. */
export function columns(report: CompatReport): { pass: CompatCheck[]; fail: CompatCheck[]; skipped: CompatCheck[] } {
  const of = (status: CompatCheck['status']) => report.checks.filter((check) => check.status === status);
  return { pass: of('pass'), fail: of('fail'), skipped: of('skipped') };
}

const GROUP_ORDER: ReadonlyArray<CompatGroup> = ['binary', 'bench', 'server'];

/** The checks of a column under what they are about, in the order of the page; a group without a check is left out. */
export function byGroup(checks: ReadonlyArray<CompatCheck>): { group: CompatGroup; checks: CompatCheck[] }[] {
  return GROUP_ORDER.map((group) => ({ group, checks: checks.filter((check) => check.group === group) })).filter(
    (entry) => entry.checks.length > 0,
  );
}

/** The checks that did not run, one entry per reason, in the order the reasons first appear. */
export function skippedByReason(checks: ReadonlyArray<CompatCheck>): { reason: string; checks: CompatCheck[] }[] {
  const byReason = new Map<string, CompatCheck[]>();
  for (const check of checks) {
    const reason = check.detail ?? 'not run';
    const same = byReason.get(reason);
    if (same) same.push(check);
    else byReason.set(reason, [check]);
  }
  return [...byReason].map(([reason, same]) => ({ reason, checks: same }));
}

/** all: every check that ran passes; some: at least one fails; none: nothing ran, there is no score. */
export type ScoreTone = 'all' | 'some' | 'none';

export const scoreTone = (report: CompatReport): ScoreTone =>
  report.score === null ? 'none' : report.failed === 0 ? 'all' : 'some';

/** The score as the page shows it: “94%”, or a dash when no check ran. */
export const scoreText = (report: CompatReport) => (report.score === null ? '—' : `${fmt(report.score, 0)}%`);

/** “13 of 15 checks pass, 2 fail, 3 skipped”: the counts behind the score. */
export function summary(report: CompatReport): string {
  const ran = report.passed + report.failed;
  const parts = [
    ran === 0
      ? 'No check ran'
      : `${fmt(report.passed, 0)} of ${fmt(ran, 0)} ${plural(ran, 'check')} ${plural(ran, 'passes', 'pass')}`,
    ...(report.failed > 0 ? [`${fmt(report.failed, 0)} ${plural(report.failed, 'fails', 'fail')}`] : []),
    ...(report.skipped > 0 ? [`${fmt(report.skipped, 0)} skipped`] : []),
  ];
  return parts.join(', ');
}

/**
 * What the checks ran on: llama-webui's version, the llama.cpp build of the binary setting when `--version` gave it,
 * and the build the running llama-server reports when it is another one.
 */
export function versions(report: CompatReport): string {
  const { build, serverBuild } = report;
  const other = serverBuild !== null && (build === null || !sameBuild(build, serverBuild));
  return [
    `llama-webui ${report.version}`,
    ...(build !== null ? [`llama.cpp ${build}`] : []),
    ...(other ? [`running ${serverBuild}`] : []),
  ].join(' · ');
}

/** A check as a Markdown list item: what it is about, what it checks, and its detail in parentheses. */
const item = (check: CompatCheck) =>
  `- ${GROUP_LABEL[check.group]}: ${check.label}${check.detail !== null ? ` (${check.detail})` : ''}`;

/**
 * The report in Markdown, to paste in an issue: the score, the versions and the counts, then the checks that fail,
 * those that pass, and what was skipped by reason.
 */
export function reportMarkdown(report: CompatReport): string {
  const { pass, fail, skipped } = columns(report);
  const section = (title: string, lines: string[]) => (lines.length > 0 ? [`**${title}**`, '', ...lines, ''] : []);
  return [
    `### llama-webui compatibility: ${scoreText(report)}`,
    '',
    versions(report),
    summary(report),
    '',
    ...section('Incompatible', fail.map(item)),
    ...section('Compatible', pass.map(item)),
    ...section(
      'Skipped',
      skippedByReason(skipped).map((group) => `- ${group.reason}: ${group.checks.map((c) => c.label).join(', ')}`),
    ),
  ]
    .join('\n')
    .trimEnd()
    .concat('\n');
}
