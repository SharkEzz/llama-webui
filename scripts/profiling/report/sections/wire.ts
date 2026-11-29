import type { Section } from '../cell.ts';
import { details, table } from '../charts.ts';
import { code } from '../format.ts';
import { section } from './common.ts';

export const wire: Section = (results, cell) => {
  const s = results.scenarios.wire;
  if (!s) return null;
  const rows = s.pages.map((p) => [
    code(p.path),
    cell(`wire.${p.path}.requests`),
    cell(`wire.${p.path}.apiRequests`),
    cell(`wire.${p.path}.jsRequests`),
    cell(`wire.${p.path}.jsBytes`),
    cell(`wire.${p.path}.cssBytes`),
  ]);
  const frames = s.pages.flatMap((p) =>
    Object.keys(p.connect)
      .toSorted()
      .map((type) => [
        code(p.path),
        code(type),
        cell(`wire.${p.path}.connect.${type}.count`),
        cell(`wire.${p.path}.connect.${type}.bytes`),
      ]),
  );
  const routes = s.routes.map((r) => [code(r.url), String(r.status), cell(`wire.${r.url}.bytes`)]);
  return section(
    'wire',
    'What each page loads',
    'Each page loaded cold, no timing: figures that do not depend on the machine, the ones the CI job compares with the base.',
    `${table(['Page', 'Requests', 'API', 'JS files', 'JS', 'CSS'], rows, [1, 2, 3, 4, 5])}
${table(['Route', 'Status', 'Body'], routes, [1, 2])}
${details('/ws frames at connect, up to and with the first snapshot', table(['Page', 'Type', 'Frames', 'Bytes'], frames, [2, 3]))}`,
  );
};
