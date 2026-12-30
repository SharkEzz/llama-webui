import { type BenchDevice, type ServerState, serverArgIssue, specTypeFor } from '@llama-webui/shared';
import { describe, expect, test, vi } from 'vitest';
import { type BenchForm, EMPTY_FORM } from '@/lib/bench';
import {
  argsFieldError,
  confirmName,
  draftPatch,
  envFieldError,
  fieldProps,
  ignoredFlags,
  KIND_HINTS,
  runDisabled,
  shownDevices,
  toggleDevice,
} from './benchFormLook';

const device = (o: Partial<BenchDevice> & Pick<BenchDevice, 'id' | 'name'>): BenchDevice => ({
  totalMib: 15_872,
  freeMib: 15_000,
  backend: o.id.replace(/\d+$/, ''),
  ...o,
});

describe('shownDevices', () => {
  const gpu = device({ id: 'CUDA0', name: 'NVIDIA GeForce RTX 5070 Ti' });
  const big = device({ id: 'CUDA1', name: 'NVIDIA GeForce RTX 4090', totalMib: 24_576 });
  const igpu = device({ id: 'Vulkan1', name: 'AMD Ryzen 5 9600X 6-Core Processor', totalMib: 8192 });
  const cpu = device({ id: 'CPU', name: 'CPU', totalMib: 0 });

  test('nothing while the devices are being read', () => {
    expect(shownDevices(null, [])).toEqual([]);
  });

  test('each device with memory, its size in GiB and the badge of its role', () => {
    expect(shownDevices([gpu, big, igpu, cpu], [])).toEqual([
      { id: 'CUDA0', label: 'NVIDIA GeForce RTX 5070 Ti · 15.5 GiB', badge: null },
      { id: 'CUDA1', label: 'NVIDIA GeForce RTX 4090 · 24 GiB', badge: null },
      { id: 'Vulkan1', label: 'AMD Ryzen 5 9600X 6-Core Processor · 8 GiB', badge: 'iGPU' },
    ]);
  });

  test('the copy of a card seen through another backend is marked duplicate', () => {
    const copy = device({ id: 'Vulkan0', name: 'NVIDIA GeForce RTX 5070 Ti' });
    expect(shownDevices([gpu, copy], [])[1]).toMatchObject({ id: 'Vulkan0', badge: 'duplicate' });
  });

  test('a -dev the list lacks stays listed after the devices, so it can be removed', () => {
    expect(shownDevices([gpu], ['ROCm0', 'CUDA0'])).toEqual([
      { id: 'CUDA0', label: 'NVIDIA GeForce RTX 5070 Ti · 15.5 GiB', badge: null },
      { id: 'ROCm0', label: 'missing from --list-devices', badge: null },
    ]);
    expect(shownDevices(null, ['ROCm0'])).toEqual([{ id: 'ROCm0', label: 'missing from --list-devices', badge: null }]);
  });
});

describe('toggleDevice', () => {
  test('a device checked goes last, in the order checked; one unchecked leaves the others in place', () => {
    expect(toggleDevice(['CUDA1'], 'CUDA0', true)).toEqual(['CUDA1', 'CUDA0']);
    expect(toggleDevice(['CUDA1', 'CUDA0', 'ROCm0'], 'CUDA0', false)).toEqual(['CUDA1', 'ROCm0']);
  });
});

describe('argsFieldError', () => {
  test('no error under a field whose editor already shows the problem', () => {
    expect(argsFieldError('--jinja "open', serverArgIssue, 'bad')).toBeUndefined();
    expect(argsFieldError('--port 9000', serverArgIssue, 'bad')).toBeUndefined();
  });

  test('the error of the store otherwise', () => {
    expect(argsFieldError('--jinja -c 4096', serverArgIssue, 'bad')).toBe('bad');
    expect(argsFieldError('--jinja', serverArgIssue, undefined)).toBeUndefined();
  });
});

describe('envFieldError', () => {
  test('the error of the store only when the editor finds none itself', () => {
    expect(envFieldError('NOPE', 'bad')).toBeUndefined();
    expect(envFieldError('A=1', 'bad')).toBe('bad');
    expect(envFieldError('A=1', undefined)).toBeUndefined();
  });
});

describe('ignoredFlags', () => {
  test('the server flags llama-bench does not apply, none when the text does not parse', () => {
    expect(ignoredFlags('-c 40000 --jinja', null).map((i) => i.flag)).toEqual(['-c']);
    expect(ignoredFlags('-c "open', null)).toEqual([]);
    expect(ignoredFlags('', null)).toEqual([]);
  });
});

describe('runDisabled', () => {
  const clear = { live: null, launching: false, external: false, modelPath: '/m/a.gguf' };

  test('Run waits for a model and for nothing else to be running', () => {
    expect(runDisabled(clear)).toBe(false);
    expect(runDisabled({ ...clear, live: {} })).toBe(true);
    expect(runDisabled({ ...clear, launching: true })).toBe(true);
    expect(runDisabled({ ...clear, external: true })).toBe(true);
    expect(runDisabled({ ...clear, modelPath: '  ' })).toBe(true);
  });
});

describe('confirmName', () => {
  test('the profile that will be stopped, or the active one when the state has none', () => {
    const ready: ServerState = {
      kind: 'ready',
      profile: 'Qwen 32B',
      profileId: 3,
      pid: 7,
      host: '127.0.0.1',
      port: 8080,
      since: 0,
    };
    expect(confirmName(ready)).toBe('Qwen 32B');
    expect(confirmName({ kind: 'idle' })).toBe('the active profile');
    expect(confirmName(undefined)).toBe('the active profile');
  });
});

describe('draftPatch', () => {
  test('a draft picked fills an empty spec type with the one it calls for', () => {
    expect(draftPatch('/m/d.gguf', 'mtp', '  ')).toEqual({ draftPath: '/m/d.gguf', specType: specTypeFor('mtp') });
    expect(draftPatch('/m/d.gguf', null, '')).toEqual({ draftPath: '/m/d.gguf', specType: 'draft-simple' });
  });

  test('a spec type already typed is kept', () => {
    expect(draftPatch('/m/d.gguf', 'mtp', 'ngram-mod')).toEqual({ draftPath: '/m/d.gguf' });
  });
});

describe('fieldProps', () => {
  test('a text field of the form: its id, its value, invalid when it has an error, and its change patches the form', () => {
    const setForm = vi.fn<(patch: Partial<BenchForm>) => void>();
    const form = { ...EMPTY_FORM, ngl: '99' };
    const props = fieldProps(form, {}, setForm, 'ngl');
    expect(props).toMatchObject({ id: 'bench-ngl', value: '99', 'aria-invalid': undefined });
    expect(fieldProps(form, { ngl: 'bad' }, setForm, 'ngl')['aria-invalid']).toBe(true);
    props.onChange({ target: { value: 'all' } });
    expect(setForm).toHaveBeenCalledWith({ ngl: 'all' });
  });
});

describe('KIND_HINTS', () => {
  test('llama-bench: a raw measurement that ignores the server-only fields', () => {
    expect(KIND_HINTS.bench).toEqual({
      tool: 'Raw llama.cpp measurement: no speculative decoding, no profile context.',
      ignored: 'Ignored by llama-bench, kept for “Create profile” and “Rerun”.',
      serverArgs: 'Ignored by llama-bench (kept for a server run or a profile).',
      benchArgs: 'Passed as-is to llama-bench.',
    });
  });

  test('server: a real llama-server, which reads every field but the llama-bench flags', () => {
    expect(KIND_HINTS.server).toEqual({
      tool: 'A real llama-server: a warm-up, then r chat requests (≈ p text tokens + instruction, n generated tokens).',
      ignored: undefined,
      serverArgs: 'Passed as-is to llama-server.',
      benchArgs: 'Ignored by a server run (kept for a llama-bench run).',
    });
  });
});
