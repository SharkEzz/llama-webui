// wire: what each page of the app loads, without a timing: its requests, its JS and CSS, the frames `/ws` sends it at
// connect, and the body of every GET the pages make. Figures that do not depend on the machine: the CI job compares
// them with the pull request's base on a hosted runner, with no model (`.github/workflows/profiling-ci.yml`).
import { closePage, loadAndKeep } from '../browser.ts';
import type { Scenario } from '../measure.ts';
import type { ScenarioResults } from '../results.ts';
import { replayable } from './api.ts';
import { PAGE_PATHS } from './pages.ts';

export const wire: Scenario<'wire'> = {
  name: 'wire',
  run: async (ctx) => {
    const pages: ScenarioResults['wire']['pages'] = [];
    const urls = new Set<string>();
    for (const path of PAGE_PATHS) {
      const { load, page, apiCalls, connect } = await loadAndKeep(ctx, path, 'cold');
      await closePage(page);
      for (const c of apiCalls) urls.add(c.url);
      pages.push({
        path,
        requests: load.requests,
        apiRequests: load.byKind.api.count,
        jsRequests: load.byKind.js.count,
        jsBytes: load.byKind.js.bytes,
        cssBytes: load.byKind.css.bytes,
        connect,
      });
      const frames = Object.entries(connect)
        .map(([type, f]) => `${String(f.count)} ${type}`)
        .join(', ');
      ctx.log(
        `${path}: ${String(load.requests)} requests (${String(load.byKind.api.count)} API), JS ${(load.byKind.js.bytes / 1024).toFixed(0)} KiB, CSS ${(load.byKind.css.bytes / 1024).toFixed(0)} KiB, /ws at connect: ${frames || 'none'}`,
      );
    }
    const routes: ScenarioResults['wire']['routes'] = [];
    for (const url of [...urls].filter(replayable).toSorted()) {
      // An error is kept with its body: with no llama-server (a hosted runner), `/api/flags` answers 503 on both sides.
      const get = async () => {
        const res = await fetch(`${ctx.instance.baseUrl}${url}`, { signal: AbortSignal.timeout(30_000) });
        return { status: res.status, bytes: (await res.arrayBuffer()).byteLength };
      };
      // The first call may fill a cache of the server (a GGUF read, the flags of --help): the second is the one kept.
      await get();
      const { status, bytes } = await get();
      routes.push({ url, status, bytes });
      ctx.log(`${url}: ${String(bytes)} B${status === 200 ? '' : ` (${String(status)})`}`);
    }
    return { pages, routes };
  },
};
