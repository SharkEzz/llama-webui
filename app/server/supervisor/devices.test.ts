import { assert, describe, it } from '@effect/vitest';
import { missingDevices, requestedDevices } from './devices.ts';

describe('requestedDevices', () => {
  const of = (args: ReadonlyArray<string>, env: Record<string, string> = {}) => requestedDevices({ args, env });

  it('the devices of the model, the draft model and the projector, once each (#214)', () => {
    assert.deepStrictEqual(of(['-c', '4096', '-dev', 'CUDA0,CUDA1', '-devd', 'CUDA1', '-mmdev', 'Vulkan3']), [
      'CUDA0',
      'CUDA1',
      'Vulkan3',
    ]);
    assert.deepStrictEqual(of(['--device', 'ROCm0'], { LLAMA_ARG_DEVICE: 'CUDA2' }), ['CUDA2', 'ROCm0']);
  });

  it('none alone asks for no device, nor does a command without the flag', () => {
    assert.deepStrictEqual(of(['-dev', 'none']), []);
    assert.deepStrictEqual(of(['-ngl', '99', '-dev']), []);
    assert.deepStrictEqual(of(['-dev', 'CUDA0,none']), ['CUDA0', 'none']);
  });
});

describe('missingDevices', () => {
  it('names are compared whatever the case, and in whole, as llama-server does (#214)', () => {
    const listed = ['CUDA0', 'CUDA1'];
    assert.deepStrictEqual(missingDevices({ requested: ['cuda0', 'CUDA1'], listed }), []);
    assert.deepStrictEqual(missingDevices({ requested: ['CUDA0', ' CUDA1', 'CUDA10', ''], listed }), [
      ' CUDA1',
      'CUDA10',
      '',
    ]);
  });

  it('a device of another machine is not reported: the list does not hold it', () => {
    assert.deepStrictEqual(missingDevices({ requested: ['RPC0', 'Vulkan3'], listed: ['CUDA0'] }), ['Vulkan3']);
  });
});
