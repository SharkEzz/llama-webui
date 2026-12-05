// A comparison in Markdown, short enough for a pull request comment: the figures outside the noise, what failed on
// either side and the comparison's notes. It names versions, scenarios and figures, nothing of the machine; only a
// failed scenario's message may hold a path.
import type { Comparison } from './compare.ts';
import { type Figure, figures } from './figures.ts';
import { delta, num, value } from './report/format.ts';
import type { Results } from './results.ts';

/** The most figures a summary lists: a comment stays readable, and far under GitHub's size limit. */
export const SUMMARY_ROWS = 40;

/** A table cell: one line, no column break. */
const cell = (text: string): string => text.replaceAll('|', '\\|').replaceAll(/\s+/g, ' ').trim();

const plural = (n: number, one: string, many: string): string => `${num(n)} ${n === 1 ? one : many}`;

function relative(r: number | null): string {
  if (r === null) return '';
  const pct = Math.round(Math.abs(r) * 100);
  return ` (${r < 0 ? '−' : '+'}${num(pct)}%)`;
}

const HEAD = ['| Scenario | Figure | Base | Head | Difference |', '| --- | --- | --- | --- | --- |'];

/** The title, then the scenarios, the profile and a warning when Chromium composited in software. */
function intro(results: Results, reference: Results): string[] {
  const version = (r: Results) => `\`${r.run.versions.app}\``;
  const facts = [`Scenarios: ${results.run.scenarios.map((s) => `\`${s}\``).join(', ') || 'none'}`];
  if (results.run.profile !== null) facts.push(`profile #${String(results.run.profile.id)}`);
  if (results.run.gpuCompositing !== null && results.run.gpuCompositing !== 'enabled')
    facts.push(`**Chromium composited in software (${results.run.gpuCompositing}): page and GPU figures overstate**`);
  return [`## Profiling: ${version(results)} against ${version(reference)}`, '', `${facts.join(' · ')}.`, ''];
}

/** At most `rows` rows of these figures, then how many more the report has. */
function table(list: Figure[], comparison: Comparison, rows: number): string[] {
  const lines: string[] = [];
  for (const f of list.slice(0, rows)) {
    const d = comparison.byId.get(f.id);
    if (d === undefined) continue;
    lines.push(
      `| ${f.scenario} | ${cell(f.label)} | ${value(d.reference, f.kind)} | ${value(f.value, f.kind)} | ${delta(d.delta, f.kind)}${relative(d.relative)} |`,
    );
  }
  if (list.length > rows) lines.push('', `${num(list.length - rows)} more in the report.`);
  return lines;
}

/** First: the figures that do not depend on the machine and grew, what `--fail-on-growth` fails on. */
function grownSection(comparison: Comparison, rows: number): string[] {
  const { grown } = comparison;
  if (grown.length === 0) return [];
  return [
    `**${plural(grown.length, 'deterministic figure grew', 'deterministic figures grew')} past ${grown.length === 1 ? 'its threshold' : 'their thresholds'}.**`,
    '',
    ...HEAD,
    ...table(grown, comparison, rows),
    '',
    '### Every change',
    '',
  ];
}

/** How the figures outside the noise follow the grown ones listed above. */
function changedLead(changed: number, others: number): string {
  if (others === changed) return ', the largest excess first.';
  if (others === 0) return ': the ones above.';
  return ': the ones above, then these, the largest excess first.';
}

/** Every figure outside its noise threshold, those already listed above left out. */
function changesSection(comparison: Comparison, rows: number): string[] {
  const compared = comparison.byId.size;
  const { changed } = comparison;
  if (compared === 0) return ['No figure could be compared: the two sides share no scenario that ran.'];
  if (changed.length === 0)
    return [
      `None of the ${plural(compared, 'compared figure is', 'compared figures are')} outside its noise threshold.`,
    ];
  const grown = new Set(comparison.grown.map((f) => f.id));
  const others = changed.filter((f) => !grown.has(f.id));
  const lines = [
    `**${num(changed.length)} of ${plural(compared, 'compared figure', 'compared figures')} outside the noise thresholds**${changedLead(changed.length, others.length)}`,
  ];
  if (others.length > 0) lines.push('', ...HEAD, ...table(others, comparison, rows));
  return lines;
}

/** What failed on either side, one line each. */
function failedSection(results: Results, reference: Results): string[] {
  const failed = [
    ...reference.failed.map((f) => ({ ...f, side: 'base' })),
    ...results.failed.map((f) => ({ ...f, side: 'head' })),
  ];
  if (failed.length === 0) return [];
  return ['', '### Failed', '', ...failed.map((f) => `- \`${f.scenario}\` on the ${f.side}: ${cell(f.error)}`)];
}

function notesSection(comparison: Comparison): string[] {
  if (comparison.notes.length === 0) return [];
  return ['', '### Notes', '', ...comparison.notes.map((n) => `- \`${n.scenario}\`: ${cell(n.note)}`)];
}

/** Every figure of the run that the base does not have is shown without comparison: say how many, not which. */
function aloneLine(results: Results, compared: number): string[] {
  const alone = figures(results).length - compared;
  if (alone <= 0 || compared <= 0) return [];
  return [
    '',
    `${plural(alone, 'figure has', 'figures have')} no counterpart on the base and ${alone === 1 ? 'is' : 'are'} not compared.`,
  ];
}

export function summary(results: Results, reference: Results, comparison: Comparison, rows = SUMMARY_ROWS): string {
  const lines = [
    ...intro(results, reference),
    ...grownSection(comparison, rows),
    ...changesSection(comparison, rows),
    ...failedSection(results, reference),
    ...notesSection(comparison),
    ...aloneLine(results, comparison.byId.size),
  ];
  return `${lines.join('\n')}\n`;
}
