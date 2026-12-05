// `pnpm profiling <scenario…>`: build, start what the scenarios need, run them in order, undo, write the report. With
// `--base <ref>`, two passes: the base ref, checked out and built in a worktree, then the working tree compared with it.
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { availableParallelism, release, totalmem } from 'node:os';
import type { Browser } from 'puppeteer-core';
import { affectedScenarios, changedFiles } from './affected.ts';
import { startBrowser } from './browser.ts';
import { compare } from './compare.ts';
import { copyDataDir, repoDataDir } from './datadir.ts';
import {
  checkoutBase,
  defaultProfileId,
  type Instance,
  ours,
  portAnswers,
  prepareBuild,
  startInstance,
  startTime,
  stopCommands,
  type Undone,
  undo,
} from './instance.ts';
import { arr, isRecord, str } from './json.ts';
import type { Context } from './measure.ts';
import { baseRunName, type Options, SCENARIOS, UsageError } from './options.ts';
import { llamaServers } from './procs.ts';
import { renderReport } from './report/render.ts';
import {
  RESULTS_VERSION,
  type Results,
  type RunInfo,
  SCENARIO_NAMES,
  type ScenarioName,
  type ScenarioResults,
} from './results.ts';
import { PROFILING_ROOT, type RunDir, runDir } from './run-dir.ts';
import { SCENARIO_RUNNERS } from './scenarios/index.ts';
import { summary } from './summary.ts';
import { commitOf, HEAD, type Target, targetAt } from './target.ts';

const say = (line: string) => process.stdout.write(`${line}\n`);

const report = (prefix: string, { done, failed }: Undone) => {
  for (const line of done) say(`${prefix}${line}`);
  for (const line of failed) say(`${prefix}${line}`);
};

/**
 * Undoes every earlier run whose state.json still lists something (the tool was killed). A run whose tool still runs
 * (another `pnpm profiling`) is not left behind: it is skipped, and its port is then refused below.
 */
async function cleanLeftovers(): Promise<void> {
  if (!existsSync(PROFILING_ROOT)) return;
  for (const entry of readdirSync(PROFILING_ROOT, { withFileTypes: true })) {
    const left = runDir(entry.name);
    if (!entry.isDirectory() || !existsSync(left.file('state.json'))) continue;
    const { toolPid, toolStart } = left.readState();
    if (ours(toolPid, toolStart)) {
      say(`profiling: run ${entry.name} is still running (pid ${String(toolPid)}): left as is`);
      continue;
    }
    report(`profiling: run ${entry.name} was left behind: `, await undo(left));
  }
}

function cpuModel(): string {
  try {
    return /^model name\s*:\s*(.+)$/m.exec(readFileSync('/proc/cpuinfo', 'utf8'))?.[1]?.trim() ?? 'unknown';
  } catch {
    return 'unknown';
  }
}

function runInfo(options: Options, name: string): RunInfo {
  return {
    name,
    startedAt: new Date().toISOString(),
    endedAt: null,
    scenarios: options.scenarios,
    options: {
      host: options.host,
      port: options.port,
      dataDir: options.dataDir,
      profileId: options.profile,
      chrome: options.chrome,
      build: options.build,
    },
    versions: { app: 'unknown', node: process.version, chromium: null, kernel: release() },
    machine: {
      cpu: cpuModel(),
      threads: availableParallelism(),
      memoryGb: Math.round(totalmem() / 1024 ** 3),
      gpus: [],
    },
    profile: null,
    gpuCompositing: null,
    symbolicated: options.build,
  };
}

const writeRunInfo = (run: RunDir, info: RunInfo) => {
  mkdirSync(run.path, { recursive: true });
  writeFileSync(run.file('run.json'), `${JSON.stringify(info, null, 2)}\n`);
};

function setResult<K extends ScenarioName>(results: Results, name: K, value: ScenarioResults[K]): void {
  results.scenarios[name] = value;
}

/** The profile a model scenario will launch: --profile, else the instance's default, read from a short start. */
async function profileToLaunch(run: RunDir, options: Options, target: Target): Promise<number> {
  if (options.profile !== null) return options.profile;
  const instance = await startInstance(run, options, target);
  try {
    const id = await defaultProfileId(instance.baseUrl);
    if (id === null)
      throw new UsageError('no profile to launch: pass --profile <id> or set a default profile in the app');
    return id;
  } finally {
    await instance.stop();
  }
}

/** One side measured: its run on disk, the build it measures, and the run its report is compared with. */
interface Pass {
  run: RunDir;
  target: Target;
  compare: string | null;
  /** the data directory its server is given: `--data-dir`, or with `--base` this side's copy */
  dataDir: string | null;
  info: RunInfo;
  results: Results;
  /** the deterministic figures that grew against the reference, once the pass is written out */
  grown: number;
}

function newPass(options: Options, name: string, target: Target, reference: string | null): Pass {
  const info = runInfo(options, name);
  return {
    run: runDir(name),
    target,
    compare: reference,
    dataDir: options.dataDir,
    info,
    results: { version: RESULTS_VERSION, run: info, scenarios: {}, failed: [] },
    grown: 0,
  };
}

const never = (): Promise<number> => new Promise<number>(() => undefined);

/**
 * `--affected`: the candidate scenarios that the diff against the base moves, each said with the file that brought
 * it. Null when it moves none: the command then measures nothing.
 */
function affectedOptions(options: Options, base: string): Options | null {
  const files = changedFiles(base);
  const { scenarios, why, unknown } = affectedScenarios(files);
  for (const file of unknown)
    say(`profiling: ${file} is in no entry of scripts/profiling/affected.ts: counted as moving every scenario`);
  const chosen = options.scenarios.filter((name) => scenarios.includes(name));
  if (chosen.length === 0) {
    const named =
      options.scenarios.length === SCENARIO_NAMES.length ? 'no scenario' : `none of ${options.scenarios.join(', ')}`;
    say(
      `profiling: the diff against ${options.base ?? base} (${String(files.length)} files) moves ${named}: nothing to measure`,
    );
    for (const file of files.slice(0, 20)) say(`  ${file}`);
    if (files.length > 20) say(`  and ${String(files.length - 20)} more`);
    return null;
  }
  for (const name of chosen) say(`[affected] ${name}: ${why[name] ?? ''}`);
  return { ...options, scenarios: chosen };
}

/** What the command measures, once its checks passed: nothing has started yet. */
interface Plan {
  options: Options;
  /** the commit `--base` names */
  baseCommit: string | null;
  /** the run the base is measured as */
  baseName: string | null;
  needsModel: boolean;
}

/**
 * The checks before anything starts: the base names a commit, `--affected` narrows the scenarios, the runs are new,
 * the reference exists, earlier runs are undone, the port is free and, for a model, no llama-server runs. Null when
 * `--affected` leaves nothing to measure.
 */
async function preflight(asked: Options): Promise<Plan | null> {
  const baseCommit = asked.base === null ? null : commitOf(asked.base);
  if (asked.base !== null && baseCommit === null)
    throw new UsageError(`--base: ${asked.base} names no commit of this repository`);
  const options = asked.affected && baseCommit !== null ? affectedOptions(asked, baseCommit) : asked;
  if (options === null) return null;
  const baseName = options.base === null ? null : baseRunName(options.name);
  for (const name of baseName === null ? [options.name] : [options.name, baseName]) {
    const dir = runDir(name);
    if (existsSync(dir.path)) throw new UsageError(`a run named ${name} exists (${dir.path}): pick another --name`);
  }
  if (options.compare !== null && !runDir(options.compare).exists())
    throw new UsageError(
      `no reference run ${options.compare}: ${runDir(options.compare).file('results.json')} does not exist`,
    );
  await cleanLeftovers();
  if (await portAnswers(options.host, options.port))
    throw new UsageError(`port ${String(options.port)} is in use: stop the instance that runs there first`);
  const needsModel = options.scenarios.some((s) => SCENARIOS[s].needsModel);
  if (needsModel) {
    const running = llamaServers();
    if (running.length > 0)
      throw new UsageError(
        `a llama-server is running (pid ${running.join(', ')}): stop it first, a scenario with a model needs the GPUs to itself`,
      );
  }
  return { options, baseCommit, baseName, needsModel };
}

/** What the pass under measure has started: a signal undoes it from here. */
interface Live {
  pass: Pass;
  instance: Instance | null;
  browser: Browser | null;
}

/**
 * Writes a pass out: its GPUs, the browser closed, its undo, its run.json and results.json, then its report and, with
 * a reference, its summary. Returns the report's path.
 */
async function writeOut(pass: Pass, live: Live): Promise<string> {
  const { run, info, results } = pass;
  const mine = live.pass === pass;
  // The GPUs are listed once the monitor has sampled them, so at the end rather than at the start.
  if (mine && live.instance !== null && info.machine.gpus.length === 0) {
    const system = await live.instance.api('/api/system/info').catch(() => null);
    if (isRecord(system))
      info.machine.gpus = arr(system.gpus).flatMap((g) => (isRecord(g) ? [str(g.name, 'GPU')] : []));
  }
  if (mine && live.browser !== null) {
    await live.browser.close().catch(() => undefined);
    live.browser = null;
    run.writeState({ ...run.readState(), chromePid: null, chromeStart: null });
  }
  report('profiling: ', await undo(run));
  if (mine) live.instance = null;
  info.endedAt = new Date().toISOString();
  writeRunInfo(run, info);
  run.writeResults(results);
  // A base that was never measured has no results: the head's report is then written without comparison.
  const reference = pass.compare !== null && runDir(pass.compare).exists() ? runDir(pass.compare).readResults() : null;
  const comparison = reference === null ? null : compare(results, reference);
  pass.grown = comparison?.grown.length ?? 0;
  const out = run.file('report.html');
  writeFileSync(out, renderReport(results, comparison));
  if (reference !== null && comparison !== null)
    writeFileSync(run.file('summary.md'), summary(results, reference, comparison));
  return out;
}

/** What the command and its signal handlers share while the passes run. */
interface Session {
  live: Live;
  /** Writes a pass out, once: a later call waits for the first. */
  finish: (pass: Pass) => Promise<string>;
  /** Undoes the passes that were not written out: the worktree of a base that was never measured. */
  undoRest: () => Promise<void>;
  /** A signal came: read through a function so the checks of the callers are not narrowed away. */
  stopping: () => boolean;
  listen: () => void;
  unlisten: () => void;
}

function newSession(passes: Pass[], head: Pass): Session {
  const live: Live = { pass: head, instance: null, browser: null };
  // Once per pass: a signal that arrives while a pass is being written out waits for it instead of undoing it twice.
  const written = new Map<Pass, Promise<string>>();
  const finish = (pass: Pass): Promise<string> => {
    let out = written.get(pass);
    if (out === undefined) {
      out = writeOut(pass, live);
      written.set(pass, out);
    }
    return out;
  };
  const undoRest = async (): Promise<void> => {
    for (const pass of passes) if (!written.has(pass)) report('profiling: ', await undo(pass.run));
  };
  // Set by a signal handler.
  const signalled = { stopping: false };
  const stopping = () => signalled.stopping;
  const onSignal = (signal: NodeJS.Signals) => {
    if (stopping()) process.exit(130);
    signalled.stopping = true;
    say(`profiling: ${signal}: undoing, then writing what was measured (again to quit at once)`);
    stopCommands();
    finish(live.pass)
      .then(async (out) => {
        await undoRest();
        return out;
      })
      .then(
        (out) => {
          say(out);
          process.exit(130);
        },
        (error: unknown) => {
          process.stderr.write(`profiling: ${error instanceof Error ? error.message : String(error)}\n`);
          process.exit(130);
        },
      );
  };
  return {
    live,
    finish,
    undoRest,
    stopping,
    listen: () => {
      process.on('SIGINT', onSignal);
      process.on('SIGTERM', onSignal);
    },
    unlisten: () => {
      process.off('SIGINT', onSignal);
      process.off('SIGTERM', onSignal);
    },
  };
}

/** A failure outside a scenario, charged to the first one asked. */
function fail(pass: Pass, options: Options, error: unknown): void {
  const message = error instanceof Error ? error.message : String(error);
  say(`profiling: ${message}`);
  pass.results.failed.push({
    scenario: SCENARIO_NAMES.find((s) => options.scenarios.includes(s)) ?? 'startup',
    error: message,
  });
}

/**
 * Everything checked out and built before the first measure, so a build that fails stops the command there and the
 * two sides are measured one right after the other. Returns the profile a model scenario launches.
 */
async function preparePasses(plan: Plan, passes: Pass[], base: Pass | null, head: Pass): Promise<number | null> {
  const { options, baseCommit, needsModel } = plan;
  if (base !== null && baseCommit !== null) {
    say(`profiling: checking out ${options.base ?? ''} (${baseCommit.slice(0, 9)}) in a worktree and installing it`);
    await checkoutBase(base.run, base.target, baseCommit);
    const source = repoDataDir(options.dataDir);
    say(`profiling: each side runs on its own copy of the data directory ${source}`);
    for (const pass of passes) pass.dataDir = copyDataDir(pass.run, source);
  }
  for (const pass of passes) {
    const side = base === null ? '' : pass === base ? ' the base' : ' the working tree';
    say(options.build ? `profiling: building${side} with hidden source maps` : 'profiling: reusing the existing build');
    pass.info.symbolicated = (await prepareBuild(pass.run, options.build, pass.target)).symbolicated;
  }
  // Under the signal handlers: the short start that reads the default profile is undone too.
  const profileId = needsModel
    ? await profileToLaunch(head.run, { ...options, dataDir: head.dataDir }, head.target)
    : options.profile;
  for (const pass of passes) {
    pass.info.options.profileId = profileId;
    writeRunInfo(pass.run, pass.info);
  }
  return profileId;
}

/** One pass: `startup` first, then the server and the browser, the scenarios without a model, then those with one. */
async function measurePass(session: Session, pass: Pass, options: Options, profileId: number | null): Promise<void> {
  const { live, stopping } = session;
  const { run, info, results, target } = pass;
  const passOptions: Options = { ...options, name: info.name, profile: profileId, dataDir: pass.dataDir };
  const context = (scenario: ScenarioName): Context => ({
    run,
    target,
    options: passOptions,
    get instance(): Instance {
      if (live.instance === null) throw new Error('the server is not started');
      return live.instance;
    },
    browser: live.browser,
    scenario,
    log: (line) => say(`[${scenario}] ${line}`),
  });
  const runScenario = async (name: ScenarioName) => {
    if (stopping()) return;
    say(`[${name}] ${SCENARIOS[name].summary}`);
    const t0 = Date.now();
    try {
      setResult(results, name, await SCENARIO_RUNNERS[name].run(context(name)));
      say(`[${name}] done in ${String(Math.round((Date.now() - t0) / 1000))} s`);
    } catch (error) {
      if (stopping()) return;
      const message = error instanceof Error ? error.message : String(error);
      results.failed.push({ scenario: name, error: message });
      say(`[${name}] failed: ${message}`);
    }
    run.writeResults(results);
  };

  if (options.scenarios.includes('startup')) await runScenario('startup');
  const rest = options.scenarios.filter((s) => s !== 'startup');
  if (rest.length === 0 || stopping()) return;
  const instance = await startInstance(run, passOptions, target);
  live.instance = instance;
  const health = await instance.api('/api/health');
  info.versions.app = isRecord(health) ? str(health.version, 'unknown') : 'unknown';
  if (rest.some((s) => SCENARIOS[s].needsBrowser)) {
    const chromium = await startBrowser(run, options.chrome);
    live.browser = chromium.browser;
    info.versions.chromium = chromium.version;
    info.gpuCompositing = chromium.gpuCompositing;
  }
  writeRunInfo(run, info);
  for (const name of rest.filter((s) => !SCENARIOS[s].needsModel)) await runScenario(name);
  const withModel = rest.filter((s) => SCENARIOS[s].needsModel);
  if (withModel.length > 0 && profileId !== null && !stopping()) {
    if (!withModel.includes('launch')) {
      const { readyMs } = await instance.startProfile();
      say(`profiling: profile #${String(profileId)} ready in ${(readyMs / 1000).toFixed(1)} s`);
    }
    const profile = await instance.api(`/api/profiles/${String(profileId)}`);
    info.profile = { id: profileId, name: isRecord(profile) ? str(profile.name, `#${String(profileId)}`) : '' };
    for (const name of withModel) await runScenario(name);
  }
}

/** 1 when a scenario failed on either side, 3 when a deterministic figure grew under `--fail-on-growth`, else 0. */
function exitCode(passes: Pass[], options: Options, head: Pass): number {
  if (passes.some((pass) => pass.results.failed.length > 0)) return 1;
  if (options.failOnGrowth && head.grown > 0) {
    say(`profiling: ${String(head.grown)} deterministic figure(s) grew past their threshold (--fail-on-growth)`);
    return 3;
  }
  return 0;
}

export async function runCommand(asked: Options): Promise<number> {
  // A closed stdout (piped to head) must not stop a run before its undo.
  process.stdout.on('error', () => undefined);
  const plan = await preflight(asked);
  if (plan === null) return 0;
  const { options, baseName } = plan;
  const head = newPass(options, options.name, HEAD, baseName ?? options.compare);
  const base = baseName === null ? null : newPass(options, baseName, targetAt(runDir(baseName).file('src')), null);
  const passes = base === null ? [head] : [base, head];
  for (const pass of passes) {
    // run.json first: an undo after a kill reads the address there.
    writeRunInfo(pass.run, pass.info);
    // Who owns the run: another `pnpm profiling` does not undo it while this one runs.
    pass.run.writeState({ ...pass.run.readState(), toolPid: process.pid, toolStart: startTime(process.pid) });
  }
  const session = newSession(passes, head);
  const { stopping } = session;
  session.listen();

  let profileId: number | null = options.profile;
  let ready = true;
  try {
    profileId = await preparePasses(plan, passes, base, head);
  } catch (error) {
    if (stopping()) return never();
    fail(head, options, error);
    ready = false;
  }
  if (ready)
    for (const pass of passes) {
      if (stopping()) return never();
      session.live.pass = pass;
      if (base !== null)
        say(`profiling: measuring ${pass === base ? `the base (${options.base ?? ''})` : 'the working tree'}`);
      try {
        await measurePass(session, pass, options, profileId);
      } catch (error) {
        if (stopping()) return never();
        fail(pass, options, error);
      }
      if (stopping()) return never();
      if (pass !== passes.at(-1)) say(await session.finish(pass));
    }
  if (stopping()) return never();
  session.unlisten();
  // The head first, while its server still answers; then what a failed preparation left of the base.
  const out = await session.finish(head);
  await session.undoRest();
  say(out);
  return exitCode(passes, options, head);
}
