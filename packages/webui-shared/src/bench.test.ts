import { Exit, Option, Schema } from 'effect';
import { expect, test } from 'vitest';
import { issuesOf } from './api/errors.ts';
import {
  BenchParams,
  BenchSpec,
  benchArgIssue,
  benchArgs,
  ctxFromArgs,
  ignoredByBench,
  isOomError,
  joinOverrides,
  OOM_ERROR,
  overrideRules,
  paramsFromServerArgs,
  StoredBenchSpec,
  serverArgIssue,
  serverArgs,
} from './bench.ts';
import { STRICT } from './profile.ts';
import { StoredSweepSpec } from './sweep.ts';

test('paramsFromServerArgs splits a real profile into fields and the rest', () => {
  expect(
    paramsFromServerArgs([
      '--jinja',
      '-fa',
      'on',
      '-np',
      '1',
      '-c',
      '40000',
      '--spec-type',
      'draft-mtp',
      '-ngl',
      'all',
      '--device=CUDA0,Vulkan3',
      '-ot',
      'exps=CPU',
      '--override-tensor',
      'a=CUDA0,b=CPU',
      '-ts',
      '3,1',
      '--cache-type-k',
      'q8_0',
      '-fa',
    ]),
  ).toEqual({
    params: {
      fa: 'on',
      ngl: 'all',
      dev: ['CUDA0', 'Vulkan3'],
      ot: ['exps=CPU', 'a=CUDA0', 'b=CPU'],
      ts: [3, 1],
      ctk: 'q8_0',
    },
    rest: ['--jinja', '-np', '1', '-c', '40000', '--spec-type', 'draft-mtp'],
  });
});

test('names with underscores and the other words of a value are read as llama-server does (#264)', () => {
  expect(paramsFromServerArgs(['--n_gpu_layers', '20', '--cache_type_k=q8_0', '-fa', '1', '--jinja'])).toEqual({
    params: { ngl: 20, ctk: 'q8_0', fa: 'on' },
    rest: ['--jinja'],
  });
  expect(paramsFromServerArgs(['-ngl', '-1', '-fa', 'disabled']).params).toEqual({ ngl: 'auto', fa: 'off' });
  expect(paramsFromServerArgs(['-ngl', '-2', '-fa', '-1']).params).toEqual({ ngl: 'all', fa: 'auto' });
  expect(serverArgIssue({ arg: '--n_gpu_layers' })).toEqual(Option.some('--n-gpu-layers: use the -ngl field'));
  expect(benchArgIssue({ arg: '--n_prompt' })._tag).toBe('Some');
  expect(ctxFromArgs(['--ctx_size', '4096'])).toBe(4096);
  expect(ctxFromArgs(['--ctx-size=8192'])).toBe(8192);
});

test('ignoredByBench knows a short name by those the catalogue gives it (#264)', () => {
  const args = ['-ctkd', 'q8_0', '--threads-draft', '4'];
  expect(ignoredByBench({ args }).map((i) => i.flag)).toEqual(['--threads-draft']);
  const namesOf = (flag: string) => (flag === '-ctkd' ? ['-ctkd', '--cache-type-k-draft'] : [flag]);
  expect(ignoredByBench({ args, namesOf }).map((i) => i.flag)).toEqual(['-ctkd', '--threads-draft']);
});

test('the rules of an -ot value are separated by commas or line breaks (#271)', () => {
  expect(overrideRules('a=CUDA0,b=CPU')).toEqual(['a=CUDA0', 'b=CPU']);
  expect(overrideRules(' a=CUDA0 , b=CPU,\r\n\nc=CPU\n')).toEqual(['a=CUDA0', 'b=CPU', 'c=CPU']);
  expect(overrideRules(' , ')).toEqual([]);
  expect(paramsFromServerArgs(['-ot', 'a=CUDA0, b=CPU,']).params).toEqual({ ot: ['a=CUDA0', 'b=CPU'] });
});

test('the tensor overrides typed after a comma and a space join the first ones (#271)', () => {
  expect(joinOverrides(['-ot', 'a=CUDA0,b=CPU', '-c', '4096'])).toEqual(['-ot', 'a=CUDA0,b=CPU', '-c', '4096']);
  expect(joinOverrides(['-ot', 'a=CUDA0,', 'b=CPU', ',', 'c=CPU', '-c', '1'])).toEqual([
    '-ot',
    'a=CUDA0,b=CPU,c=CPU',
    '-c',
    '1',
  ]);
  for (const flag of ['--override_tensor', '-otd', '--override-tensor-draft', '--spec-draft-override-tensor'])
    expect(joinOverrides([flag, 'a=CUDA0, b=CPU,'])).toEqual([flag, 'a=CUDA0,b=CPU']);
});

test('joinOverrides leaves the next flag, a value without a comma and the other flags as they are (#271)', () => {
  for (const args of [
    ['-ot', 'a=CPU', 'b=CPU'],
    ['-ot', '-c', '4096'],
    ['-ot'],
    ['-ot', ','],
    ['-dev', 'CUDA0,', 'CUDA1'],
    ['--override-tensor=a=CPU,', 'b=CPU'],
  ])
    expect(joinOverrides(args)).toEqual(args);
  expect(joinOverrides(['-ot', 'a=CPU,', '-c', '1'])).toEqual(['-ot', 'a=CPU', '-c', '1']);
});

test('an unreadable value stays in the rest with its flag', () => {
  expect(paramsFromServerArgs(['-ngl', 'beaucoup', '-t', '8'])).toEqual({
    params: { t: 8 },
    rest: ['-ngl', 'beaucoup'],
  });
});

test('each tool gets its own separators', () => {
  const p: BenchParams = { ngl: 'all', dev: ['CUDA0', 'CUDA1'], ts: [3, 1], ot: ['exps=CPU', 'a=CUDA0'], fa: 'on' };
  expect(benchArgs(p)).toEqual([
    '-ngl',
    '999',
    '-ot',
    'exps=CPU;a=CUDA0',
    '-dev',
    'CUDA0/CUDA1',
    '-ts',
    '3/1',
    '-fa',
    'on',
  ]);
  expect(serverArgs(p)).toEqual([
    '-ngl',
    'all',
    '-ot',
    'exps=CPU,a=CUDA0',
    '-dev',
    'CUDA0,CUDA1',
    '-ts',
    '3,1',
    '-fa',
    'on',
  ]);
  expect(paramsFromServerArgs(serverArgs(p)).params).toEqual(p);
});

test('ignoredByBench flags every speculative flag, not only --spec-type (#30)', () => {
  const args = ['--spec-draft-n-max', '16', '--spec-default', '-md', 'd.gguf', '--n-gpu-layers-draft', '99', '-t', '8'];
  expect(ignoredByBench({ args }).map((i) => i.flag)).toEqual([
    '--spec-draft-n-max',
    '--spec-default',
    '-md',
    '--n-gpu-layers-draft',
  ]);
});

test('ignoredByBench names the MoE cache, which llama-bench does not have (#213)', () => {
  expect(ignoredByBench({ args: ['-cmoe', '--moe-cache-fit', '--moe-cache-mib', '4096'] }).map((i) => i.flag)).toEqual([
    '-cmoe',
    '--moe-cache-fit',
    '--moe-cache-mib',
  ]);
});

test('ignoredByBench names context and speculative decoding', () => {
  expect(ignoredByBench({ args: ['-c', '40000', '--spec-type', 'draft-mtp', '--jinja'] }).map((i) => i.flag)).toEqual([
    '-c',
    '--spec-type',
  ]);
});

test('BenchSpecSchema refuses managed flags in serverArgs at their index', () => {
  const exit = Schema.decodeExit(
    BenchSpec,
    STRICT,
  )({
    kind: 'server',
    modelPath: '/m/a.gguf',
    mmprojPath: null,
    profileId: null,
    params: {},
    serverArgs: ['--jinja', '-ngl', '20', '--port', '9'],
  });
  const error = Exit.findErrorOption(exit);
  expect(error._tag === 'Some' && issuesOf(error.value.issue)).toEqual([
    { path: ['serverArgs', '1'], message: '-ngl: use the -ngl field' },
    { path: ['serverArgs', '3'], message: '--port is managed by llama-webui (use the profile fields)' },
  ]);
});

test('isOomError recognizes the current and the legacy out-of-memory errors', () => {
  expect(isOomError(`${OOM_ERROR}: unable to allocate CUDA1 buffer`)).toBe(true);
  expect(isOomError('Mémoire insuffisante : unable to allocate CUDA1 buffer')).toBe(true);
  expect(isOomError('llama-bench exited (code 2)')).toBe(false);
  expect(isOomError(null)).toBe(false);
});

test('the f8_e4m3 KV cache type is accepted by the schema and read from the server flags', () => {
  expect(paramsFromServerArgs(['-ctk', 'f8_e4m3', '--cache-type-v', 'f8_e4m3']).params).toEqual({
    ctk: 'f8_e4m3',
    ctv: 'f8_e4m3',
  });
  expect(benchArgs({ ctk: 'f8_e4m3', ctv: 'f8_e4m3' })).toEqual(['-ctk', 'f8_e4m3', '-ctv', 'f8_e4m3']);
  expect(Schema.decodeExit(BenchParams, STRICT)({ ctk: 'f8_e4m3', ctv: 'f8_e4m3' })).toEqual(
    Exit.succeed({ ctk: 'f8_e4m3', ctv: 'f8_e4m3' }),
  );
});

const base = { kind: 'bench', modelPath: '/m/a.gguf' };

/** The issues of a spec the schema refuses (the idiom of the test above), none when it decodes. */
const issuesFor = (input: unknown) => {
  const error = Exit.findErrorOption(Schema.decodeUnknownExit(BenchSpec, STRICT)(input));
  return error._tag === 'Some' ? issuesOf(error.value.issue) : [];
};

test('a spec defaults its variables and its llama-bench flags (#175)', () => {
  const exit = Schema.decodeUnknownExit(BenchSpec, STRICT)(base);
  expect(Exit.isSuccess(exit) && exit.value.env).toEqual({});
  expect(Exit.isSuccess(exit) && exit.value.benchArgs).toEqual([]);
});

test('benchArgs refuses what llama-webui sets, a flag with its own field and a list of values (#175)', () => {
  const issues = (args: string[]) => issuesFor({ ...base, benchArgs: args });
  expect(issues(['--numa', 'distribute', '--prio', '-1'])).toEqual([]);
  expect(issues(['--output=csv'])).toEqual([
    { path: ['benchArgs', '0'], message: '--output is set by llama-webui for every llama-bench run' },
  ]);
  expect(issues(['--poll', '50', '--threads', '8'])).toEqual([
    { path: ['benchArgs', '2'], message: '--threads: use the -t field' },
  ]);
  expect(issues(['--poll', '0,50'])).toEqual([
    { path: ['benchArgs', '1'], message: 'one value only: a list would run several tests' },
  ]);
});

test('benchArgs refuses a range: llama-bench would run each of its values', () => {
  for (const range of ['0-50', '0-50+10', '1-64*2'])
    expect(issuesFor({ ...base, benchArgs: ['--poll', range] })).toEqual([
      { path: ['benchArgs', '1'], message: 'one value only: a range would run several tests' },
    ]);
});

test('only llama-bench refuses a repeated flag, including mixed aliases', () => {
  for (const [args, index, name] of [
    [['-lzm', 'off', '--lazy-mode', 'on'], '2', '--lazy-mode'],
    [['--lazy_mode=off', '-lzm=on'], '1', '--lazy-mode'],
    [['--poll', '0', '--poll', '50'], '2', '--poll'],
    [['-mg', '0', '--main-gpu', '1'], '2', '--main-gpu'],
  ] as const) {
    expect(issuesFor({ ...base, benchArgs: args })).toEqual([
      { path: ['benchArgs', index], message: `set ${name} only once` },
    ]);
    expect(issuesFor({ ...base, serverArgs: args })).toEqual([]);
  }
});

test('a variable whose name is not a shell name is refused (#175)', () => {
  expect(issuesFor({ ...base, env: { 'A-B': '1' } })).toEqual([
    { path: ['env', 'A-B'], message: 'invalid variable name “A-B”' },
  ]);
});

test('a run refuses a variable that stands for a reserved flag, a stored one keeps it (#187)', () => {
  const env = { LLAMA_ARG_SPEC_TYPE: 'draft-mtp' };
  expect(issuesFor({ ...base, env })).toEqual([
    {
      path: ['env', 'LLAMA_ARG_SPEC_TYPE'],
      message: 'LLAMA_ARG_SPEC_TYPE: --spec-type is managed by llama-webui (use the profile fields)',
    },
  ]);
});

test('a spec stored before env and benchArgs still decodes (#175)', () => {
  const stored = {
    kind: 'bench',
    modelPath: '/m/a.gguf',
    mmprojPath: null,
    profileId: null,
    p: 512,
    n: 128,
    r: 3,
    params: {},
    serverArgs: [],
  };
  const exit = Schema.decodeUnknownExit(StoredBenchSpec)(stored);
  expect(Exit.isSuccess(exit) && exit.value.env).toEqual({});
  expect(Exit.isSuccess(exit) && exit.value.benchArgs).toEqual([]);
});

test('a run stored before draft models still decodes (#174)', () => {
  const stored = {
    kind: 'server',
    modelPath: '/m/a.gguf',
    mmprojPath: null,
    profileId: null,
    p: 512,
    n: 128,
    r: 3,
    params: {},
    serverArgs: [],
  };
  const run = Schema.decodeUnknownExit(StoredBenchSpec)(stored);
  expect(Exit.isSuccess(run) && [run.value.draftPath, run.value.specType]).toEqual([null, null]);
  const sweep = Schema.decodeExit(StoredSweepSpec)({
    name: 's',
    modelPath: '/m/a.gguf',
    mmprojPath: null,
    profileId: null,
    p: 512,
    n: 128,
    r: 3,
    preset: 'chat',
    base: {},
    space: {},
    serverArgs: [],
    includeUnfit: false,
  });
  expect(Exit.isSuccess(sweep) && [sweep.value.draftPath, sweep.value.specType]).toEqual([null, null]);
  const spec = Schema.decodeUnknownExit(BenchSpec, STRICT)(base);
  expect(Exit.isSuccess(spec) && [spec.value.draftPath, spec.value.specType]).toEqual([null, null]);
});

test('a server run refuses a draft flag among its other flags (#174)', () => {
  expect(issuesFor({ ...base, kind: 'server', serverArgs: ['-md', 'a.gguf'] })).toEqual([
    { path: ['serverArgs', '0'], message: '-md is managed by llama-webui (use the profile fields)' },
  ]);
});

test('paramsFromServerArgs reads -ts as llama.cpp cuts it, the last one given', () => {
  const ts = (...args: string[]) => paramsFromServerArgs(args).params.ts;
  expect(ts('-ts', '3/1')).toStrictEqual([3, 1]);
  expect(ts('-ts', '3, 1')).toStrictEqual([3, 1]);
  expect(ts('-ts', '.5,1.,0.25')).toStrictEqual([0.5, 1, 0.25]);
  expect(ts('-ts', '.,1')).toBeUndefined();
  expect(ts('-ts', '1,1', '--tensor_split', '3,1')).toStrictEqual([3, 1]);
  expect(ts('-ts', 'a,1')).toBeUndefined();
});
