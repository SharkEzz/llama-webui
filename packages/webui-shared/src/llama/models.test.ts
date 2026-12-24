import { describe, expect, test } from 'vitest';
import { parseModelsSseEvent } from './models.ts';

describe('parseModelsSseEvent', () => {
  test('parses status_change loading progress, including stage-only mmproj announcement', () => {
    expect(
      parseModelsSseEvent({
        model: 'qwen',
        event: 'status_change',
        data: {
          status: 'loading',
          progress: { stages: ['text_model', 'mmproj_model'], current: 'text_model', value: 0.42 },
        },
      }),
    ).toStrictEqual({
      event: 'status_change',
      model: 'qwen',
      status: 'loading',
      progress: { stages: ['text_model', 'mmproj_model'], current: 'text_model', value: 0.42 },
    });
    expect(
      parseModelsSseEvent({
        model: 'qwen',
        event: 'status_change',
        data: { status: 'loading', progress: { stage: 'mmproj_model' } },
      }),
    ).toStrictEqual({
      event: 'status_change',
      model: 'qwen',
      status: 'loading',
      progress: { stages: [], current: 'mmproj_model', value: null },
    });
    expect(parseModelsSseEvent({ model: 'qwen', event: 'status_change', data: { status: 'loading' } })).toStrictEqual({
      event: 'status_change',
      model: 'qwen',
      status: 'loading',
    });
  });

  test('parses status_change loaded with info and memory, sleeping, and unloaded with exit_code', () => {
    expect(
      parseModelsSseEvent({
        model: 'qwen',
        event: 'status_change',
        data: {
          status: 'loaded',
          info: { id: 'qwen' },
          memory: {
            n_ctx: 8192,
            devices: [
              {
                kind: 'device',
                name: 'CUDA0',
                total: 24_000,
                free: 10_000,
                model: 12_000,
                context: 1500,
                compute: 500,
              },
              { kind: 'host', name: 'Host', model: 0, context: 0, compute: 128 },
            ],
          },
        },
      }),
    ).toStrictEqual({
      event: 'status_change',
      model: 'qwen',
      status: 'loaded',
      info: { id: 'qwen' },
      memory: {
        n_ctx: 8192,
        devices: [
          { kind: 'device', name: 'CUDA0', total: 24_000, free: 10_000, model: 12_000, context: 1500, compute: 500 },
          { kind: 'host', name: 'Host', model: 0, context: 0, compute: 128 },
        ],
      },
    });
    expect(parseModelsSseEvent({ model: 'qwen', event: 'status_change', data: { status: 'sleeping' } })).toStrictEqual({
      event: 'status_change',
      model: 'qwen',
      status: 'sleeping',
    });
    expect(
      parseModelsSseEvent({ model: 'qwen', event: 'status_change', data: { status: 'unloaded', exit_code: 1 } }),
    ).toStrictEqual({
      event: 'status_change',
      model: 'qwen',
      status: 'unloaded',
      exitCode: 1,
    });
  });

  test('parses download events and ignores malformed or unknown events', () => {
    expect(
      parseModelsSseEvent({
        model: 'hf/repo',
        event: 'download_progress',
        data: { progress: { 'https://example/m.gguf': { done: 50, total: 100 } } },
      }),
    ).toStrictEqual({
      event: 'download_progress',
      model: 'hf/repo',
      progress: { 'https://example/m.gguf': { done: 50, total: 100 } },
    });
    expect(
      parseModelsSseEvent({
        model: 'hf/repo',
        event: 'download_failed',
        data: { stopped: true },
      }),
    ).toStrictEqual({ event: 'download_failed', model: 'hf/repo', stopped: true });
    expect(parseModelsSseEvent(null)).toBe(null);
    expect(parseModelsSseEvent({ model: 'qwen', event: 'unknown_event' })).toBe(null);
    expect(parseModelsSseEvent({ model: 'qwen', event: 'status_change', data: { status: 'bogus' } })).toBe(null);
  });
});
