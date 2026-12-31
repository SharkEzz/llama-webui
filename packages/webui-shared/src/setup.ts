import { Array as Arr, Schema } from 'effect';
import { BenchDevice } from './bench.ts';
import { isUnixSocket, listenAddresses } from './llama/health.ts';

const Listen = Schema.Struct({
  host: Schema.String,
  /** Listening on a non-loopback address. */
  exposed: Schema.Boolean,
}).annotate({
  identifier: 'ListenExposure',
  description: 'Configured listen host and whether it is exposed beyond loopback.',
});

/** First-run checklist: what llama-webui needs, and what makes it work better. */
export const SetupReport = Schema.Struct({
  binary: Schema.Struct({
    /** The `binary` setting as typed. */
    setting: Schema.String,
    /** Resolved absolute path, null when it cannot be found. */
    path: Schema.NullOr(Schema.String),
    /** “b12119 (6f1e65437)”, null when `--version` cannot be read. */
    version: Schema.NullOr(Schema.String),
  }),
  bench: Schema.Struct({
    /** `llama-bench` derived from the server binary. */
    path: Schema.String,
    /** Empty when llama-bench is missing or fails. */
    devices: Schema.Array(BenchDevice),
  }),
  models: Schema.Struct({
    /** The `modelsDir` setting as typed. */
    setting: Schema.String,
    /** Expanded path. */
    dir: Schema.String,
    exists: Schema.Boolean,
    /** Readable models (projectors and draft models excluded). */
    count: Schema.Int,
    bytes: Schema.Finite,
  }),
  /** GPUs and DRAM bandwidth come from the live monitor snapshot (NVML lists its cards after the first tick). */
  telemetry: Schema.Struct({
    nvidiaSource: Schema.Literals(['nvml', 'nvidia-smi']),
    /** `kernel.perf_event_paranoid`, null when unreadable. */
    perfParanoid: Schema.NullOr(Schema.Int),
  }),
  listen: Listen,
  /** The default `--host` of llama-server (Settings), exposed when it is not loopback. */
  llamaListen: Listen,
  /** The required steps pass: the binary is found and the models folder exists. */
  ready: Schema.Boolean,
}).annotate({
  identifier: 'SetupReport',
  description:
    'First-run readiness checklist covering llama-server, llama-bench, models folder, telemetry and network exposure.',
});
export type SetupReport = typeof SetupReport.Type;

const LOOPBACK = /^(127\.|::1$|localhost$|\[::1\]$)/;

/** Whether a `--host` only listens on this machine: each of its addresses does, as a UNIX socket. */
export const isLoopback = (host: string): boolean => {
  const all = listenAddresses(host);
  return all.length > 0 && Arr.every(all, (address) => isUnixSocket(address) || LOOPBACK.test(address));
};
