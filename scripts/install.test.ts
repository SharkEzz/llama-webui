// The install script (scripts/install.sh), in a home of its own: it copies the build of this run
// (app/server/testing/build.ts). pnpm, systemctl, journalctl and loginctl are stand-ins that write down their calls.
import { spawnSync } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join } from 'node:path';
import { afterAll, expect, test } from 'vitest';

const INSTALL = join(import.meta.dirname, 'install.sh');

const temps: string[] = [];
afterAll(() => {
  for (const dir of temps) rmSync(dir, { recursive: true, force: true });
});

const FAKES = {
  pnpm: `[ "$1" = "\${FAKE_PNPM_FAILS:-}" ] && { echo "fake pnpm: $1 failed" >&2; exit 1; }; exit 0`,
  systemctl: `case "$*" in
  *show-environment*) exit "\${FAKE_NO_USER_MANAGER:-0}" ;;
  *ActiveState*) echo "\${FAKE_STATE:-active}" ;;
esac`,
  journalctl: `echo "\${FAKE_JOURNAL-INFO ready (v1.2.3) on http://127.0.0.1:7860}"`,
  sleep: '',
  loginctl: `case "$1" in show-user) echo "\${FAKE_LINGER:-no}" ;; esac`,
};

/** An empty home (its name has a space and a `%`, which systemd would expand) and what the script finds in `PATH`. */
function machine() {
  const root = mkdtempSync(join(tmpdir(), 'install-test-'));
  temps.push(root);
  const home = join(root, 'my 100% home');
  const fakes = join(root, 'fakes');
  const calls = join(root, 'calls');
  mkdirSync(home);
  mkdirSync(fakes);
  writeFileSync(calls, '');
  for (const [name, body] of Object.entries(FAKES)) {
    writeFileSync(join(fakes, name), `#!/bin/bash\necho "${name} $*" >> '${calls}'\n${body}\n`);
    chmodSync(join(fakes, name), 0o755);
  }
  const bin = join(home, '.local/bin');
  const units = join(home, '.config/systemd/user');
  return {
    home,
    fakes,
    command: join(bin, 'llama-webui'),
    lib: join(home, '.local/lib/llama-webui'),
    unit: join(units, 'llama-webui.service'),
    dropIns: join(units, 'llama-webui.service.d'),
    /** Runs the script; `calls` holds the commands of this run only. */
    install(args: string[] = [], env: Record<string, string> = {}) {
      writeFileSync(calls, '');
      const r = spawnSync(INSTALL, args, {
        cwd: home,
        encoding: 'utf8',
        env: { HOME: home, PATH: [fakes, bin, dirname(process.execPath), '/usr/bin', '/bin'].join(delimiter), ...env },
      });
      return { code: r.status, stdout: r.stdout, stderr: r.stderr, calls: readFileSync(calls, 'utf8') };
    },
  };
}

test('installs the command, the build and a service that restarts after a crash', () => {
  const m = machine();
  const r = m.install();
  expect(r.code, r.stderr).toBe(0);
  expect(r.stdout).toContain('http://127.0.0.1:7860');
  expect(r.calls).toMatch(/pnpm install --frozen-lockfile\n(?:.*\n)*pnpm build\n/);

  // The command runs without Node in the PATH, as in a service.
  const version = spawnSync(m.command, ['--version'], {
    encoding: 'utf8',
    env: { HOME: m.home, PATH: '/usr/bin:/bin' },
  });
  expect(version.stdout, version.stderr).toMatch(/^llama-webui v\S+/);
  expect(readdirSync(m.lib)).toEqual(expect.arrayContaining(['llama-webui.mjs', 'public', 'server']));
  // Nothing left of the copy that was tried first.
  expect(readdirSync(dirname(m.lib))).toEqual(['llama-webui']);

  const unit = readFileSync(m.unit, 'utf8');
  expect(unit).toContain(`ExecStart="${m.command.replace('%', '%%')}"\n`);
  expect(unit).toContain(`WorkingDirectory=${m.lib.replace('%', '%%')}\n`);
  for (const line of ['Restart=on-failure', 'RestartSec=2', 'KillMode=mixed', 'OOMPolicy=continue'])
    expect(unit).toContain(`${line}\n`);
  expect(r.calls).toMatch(
    /systemctl --user daemon-reload\n(?:.*\n)*systemctl --user enable .*llama-webui.*\n(?:.*\n)*systemctl --user restart llama-webui/,
  );
  // Lingering changes the account: only on request, with a reminder otherwise.
  expect(r.calls).not.toContain('enable-linger');
  expect(r.stdout).toContain('loginctl enable-linger');
  expect(existsSync(m.dropIns)).toBe(false);
});

test('an update keeps the address and the edits of the service, and restarts it', () => {
  const m = machine();
  expect(m.install(['--host', '0.0.0.0', '--port', '7870']).code).toBe(0);
  const conf = (name: string) => readFileSync(join(m.dropIns, name), 'utf8');
  expect(conf('10-host.conf')).toContain('Environment=LLAMA_WEBUI_HOST=0.0.0.0\n');
  expect(conf('10-port.conf')).toContain('Environment=LLAMA_WEBUI_PORT=7870\n');
  writeFileSync(join(m.dropIns, 'override.conf'), '[Service]\nEnvironment=HF_TOKEN=x\n');
  writeFileSync(join(m.lib, 'stale.js'), '');

  const r = m.install(['--port', '7871']);
  expect(r.code, r.stderr).toBe(0);
  expect(r.calls).toContain('systemctl --user restart llama-webui');
  expect(conf('10-host.conf')).toContain('LLAMA_WEBUI_HOST=0.0.0.0');
  expect(conf('10-port.conf')).toContain('LLAMA_WEBUI_PORT=7871');
  expect(conf('override.conf')).toContain('HF_TOKEN=x');
  expect(existsSync(join(m.lib, 'stale.js'))).toBe(false);
});

test('a failed build leaves the installed version alone', () => {
  const m = machine();
  expect(m.install().code).toBe(0);
  writeFileSync(join(m.lib, 'witness'), '');
  for (const step of ['install', 'build']) {
    const r = m.install([], { FAKE_PNPM_FAILS: step });
    expect(r.code).not.toBe(0);
    expect(r.calls).not.toContain('restart');
    expect(existsSync(join(m.lib, 'witness'))).toBe(true);
  }
});

test('refuses to replace a command or a service it did not write, before building', () => {
  const npm = machine();
  mkdirSync(dirname(npm.command), { recursive: true });
  // What `npm install -g` leaves with the prefix ~/.local.
  const target = join(npm.home, 'package.mjs');
  writeFileSync(target, '#!/usr/bin/env node\n');
  symlinkSync(target, npm.command);
  const command = npm.install();
  expect(command.code).toBe(1);
  expect(command.stderr).toContain(npm.command);
  expect(command.calls).not.toContain('pnpm');
  expect(readFileSync(target, 'utf8')).toBe('#!/usr/bin/env node\n');

  const written = machine();
  mkdirSync(dirname(written.unit), { recursive: true });
  writeFileSync(written.unit, '[Service]\nExecStart=/usr/bin/node\n');
  const service = written.install();
  expect(service.code).toBe(1);
  expect(service.stderr).toContain(written.unit);
  expect(service.calls).not.toContain('pnpm');

  const folder = machine();
  mkdirSync(folder.lib, { recursive: true });
  writeFileSync(join(folder.lib, 'notes.txt'), '');
  expect(folder.install().code).toBe(1);
  expect(folder.install(['--uninstall']).code).toBe(1);
  expect(existsSync(join(folder.lib, 'notes.txt'))).toBe(true);
});

test('a service that does not start is a failure, with its journal', () => {
  const r = machine().install([], {
    FAKE_STATE: 'failed',
    FAKE_JOURNAL: 'llama-webui: cannot listen on 127.0.0.1:7860: the port is already in use',
  });
  expect(r.code).toBe(1);
  expect(r.stderr).toContain('the port is already in use');
});

test('a service that runs is not a failure when its journal cannot be read', () => {
  const m = machine();
  const r = m.install([], { FAKE_JOURNAL: '' });
  expect(r.code, r.stderr).toBe(0);
  expect(r.stdout).toContain('journal cannot be read');
  // Between two crashes, neither failed nor active.
  expect(m.install([], { FAKE_JOURNAL: '', FAKE_STATE: 'activating' }).code).toBe(1);
});

test('--linger keeps the service without a session', () => {
  const r = machine().install(['--linger']);
  expect(r.code, r.stderr).toBe(0);
  expect(r.calls).toContain('loginctl enable-linger');
});

test('--no-service and --bin-dir install the command only, where asked', () => {
  const m = machine();
  const r = m.install(['--no-service', '--bin-dir', 'tools'], { FAKE_NO_USER_MANAGER: '1' });
  expect(r.code, r.stderr).toBe(0);
  expect(existsSync(join(m.home, 'tools/llama-webui'))).toBe(true);
  expect(existsSync(m.unit)).toBe(false);
  expect(r.calls).not.toContain('systemctl');
  expect(r.stdout).toContain('PATH');
});

test('without a systemd user session, says so before building', () => {
  const r = machine().install([], { FAKE_NO_USER_MANAGER: '1' });
  expect(r.code).toBe(1);
  expect(r.stderr).toContain('--no-service');
  expect(r.calls).not.toContain('pnpm');
});

test('refuses a Node.js older than the package asks for', () => {
  const m = machine();
  const node = join(m.fakes, 'node');
  writeFileSync(node, `#!/bin/bash\ncase "$*" in *engines*) echo '>=26.13' ;; *) echo 22.4.0 ;; esac\n`);
  chmodSync(node, 0o755);
  const r = m.install();
  expect(r.code).toBe(1);
  expect(r.stderr).toContain('26.13');
  expect(r.stderr).toContain('22.4.0');
  expect(r.calls).not.toContain('pnpm');
});

test('--uninstall removes what it installed and keeps the data', () => {
  const m = machine();
  expect(m.install(['--port', '7870']).code).toBe(0);
  const data = join(m.home, '.local/share/llama-webui/llama-webui.sqlite');
  mkdirSync(dirname(data), { recursive: true });
  writeFileSync(data, '');
  const r = m.install(['--uninstall']);
  expect(r.code, r.stderr).toBe(0);
  expect(r.calls).toContain('systemctl --user disable --now llama-webui');
  expect(r.calls).not.toContain('pnpm');
  for (const gone of [m.command, m.lib, m.unit, m.dropIns]) expect(existsSync(gone), gone).toBe(false);
  expect(existsSync(data)).toBe(true);
  // Nothing left to remove: not an error.
  expect(m.install(['--uninstall']).code).toBe(0);
});

test.each([
  [['--port', '70000']],
  [['--port', 'http']],
  [['--port']],
  [['--host', 'a b']],
  [['--host', '']],
  [['--unknown']],
  [['--no-service', '--port', '7870']],
  [['--no-service', '--linger']],
  [['--uninstall', '--linger']],
  [['--uninstall', '--no-service']],
])('refuses %j', (args) => {
  const r = machine().install(args);
  expect(r.code).toBe(2);
  expect(r.stderr).toContain('install.sh:');
  expect(r.calls).toBe('');
});

test('--help lists the options', () => {
  const r = machine().install(['--help']);
  expect(r.code).toBe(0);
  for (const option of ['--bin-dir', '--no-service', '--host', '--port', '--linger', '--uninstall'])
    expect(r.stdout).toContain(option);
  expect(r.calls).toBe('');
});
