import { deviceFlags, DeviceNotFound } from '@llama-webui/shared';
import { Array as Arr, Effect, Option, Record, String as Str } from 'effect';
import { BenchHardware } from '../bench/BenchHardware.ts';
import { Flags } from '../flags/Flags.ts';
import { serverCommand } from '../memory/serverArgs.ts';
import { type BuiltCommand, variablesInEnvironment } from './command.ts';

/**
 * The flags that take a list of devices: of the model, of the draft model, of the projector. `--help` gives those of the
 * build (`deviceFlags`); these are known without it.
 */
export const DEVICE_FLAGS: ReadonlyArray<string> = [
  '-dev',
  '--device',
  '-devd',
  '--device-draft',
  '--spec-draft-device',
  '-mmdev',
  '--mmproj-device',
];
export const DEVICE_VARIABLES: ReadonlyArray<string> = ['LLAMA_ARG_DEVICE', 'MTMD_BACKEND_DEVICE'];

/** The flags and the variables that name devices. */
interface DeviceNames {
  readonly names: ReadonlyArray<string>;
  readonly variables: ReadonlyArray<string>;
}
const KNOWN: DeviceNames = { names: DEVICE_FLAGS, variables: DEVICE_VARIABLES };

/** Those known without `--help`, and those the configured llama-server lists besides; the first alone when it lists none. */
const deviceNames = Effect.gen(function* () {
  const flags = yield* Flags;
  const catalog = yield* Effect.option(flags.catalog);
  return Option.match(catalog, {
    onNone: () => KNOWN,
    onSome: (listed) => {
      const { names, variables } = deviceFlags(listed);
      return {
        names: Arr.union(KNOWN.names, names),
        variables: Arr.union(KNOWN.variables, variables),
      };
    },
  });
});

/** A device of another machine (`--rpc`): `--list-devices` alone does not know it. */
const isRemote = (device: string): boolean => /^RPC/i.test(device);

/**
 * The devices the arguments of a llama-server and its variables name, once each. llama-server looks up every list it is
 * given, also one that a later argument replaces; `none` alone means no device.
 */
export const requestedDevices = (launch: {
  readonly args: ReadonlyArray<string>;
  readonly env: Readonly<Record<string, string>>;
  readonly known?: DeviceNames;
}): ReadonlyArray<string> => {
  const { args, env, known = KNOWN } = launch;
  const lists = [
    ...Arr.flatMap(known.variables, (variable) => Option.toArray(Record.get(env, variable))),
    ...Arr.flatMap(args, (arg, i) => (Arr.contains(known.names, arg) ? Option.toArray(Arr.get(args, i + 1)) : [])),
  ];
  return Arr.dedupe(Arr.flatMap(lists, (list) => (list === 'none' ? [] : Str.split(list, ','))));
};

/** The `requested` devices that are not `listed`: llama-server compares their names whatever the case. */
export const missingDevices = (devices: {
  readonly requested: ReadonlyArray<string>;
  readonly listed: ReadonlyArray<string>;
}): ReadonlyArray<string> => {
  const { requested, listed } = devices;
  const known = Arr.map(listed, Str.toLowerCase);
  return Arr.filter(requested, (device) => !isRemote(device) && !Arr.contains(known, Str.toLowerCase(device)));
};

/** A name as the message shows it: in quotes when a space or nothing at all would not be seen. */
const shown = (device: string): string => (/^\S+$/.test(device) ? device : `“${device}”`);

const messageOf = (missing: ReadonlyArray<string>, available: ReadonlyArray<string>): string => {
  const names = Arr.join(Arr.map(missing, shown), ', ');
  const has = Arr.isReadonlyArrayNonEmpty(available) ? `it lists ${Arr.join(available, ', ')}` : 'it lists none';
  return `llama-server has no device ${names} (${has}): change the devices of the profile, or the llama.cpp build`;
};

/**
 * Refuses the launch of `cmd` when it names a device llama-server does not list in the environment of the launch: it
 * would exit at once with `invalid device`, seen in its log only. A listing that fails refuses nothing (recent builds can
 * crash there while another llama-server runs), and a command that names no device asks for none.
 */
export const checkDevices = Effect.fn('supervisor.checkDevices')(function* (cmd: BuiltCommand) {
  const { binary, args } = serverCommand(cmd.argv);
  const known = yield* deviceNames;
  const inherited = yield* variablesInEnvironment(known.variables);
  const requested = requestedDevices({ args, env: { ...inherited, ...cmd.env }, known });
  if (!Arr.isReadonlyArrayNonEmpty(requested)) return;
  const hardware = yield* BenchHardware;
  const { devices, error } = yield* hardware.devicesOf({
    binary,
    cwd: cmd.cwd,
    env: cmd.env,
    // llama-server reads them before it lists: one that names a missing device would fail the listing itself
    unset: known.variables,
  });
  if (error !== null) return yield* Effect.logWarning(`devices of the profile not checked: ${error}`);
  const available = Arr.map(devices, (device) => device.id);
  const missing = missingDevices({ requested, listed: available });
  if (Arr.isReadonlyArrayNonEmpty(missing))
    return yield* DeviceNotFound.make({ message: messageOf(missing, available), missing, available });
});
