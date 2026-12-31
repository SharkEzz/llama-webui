import { assert, layer } from '@effect/vitest';
import { P2P_LOG_LINE, type Profile, type ProfileInput } from '@llama-webui/shared';
import { Array as Arr, Effect, Path, String as Str } from 'effect';
import {
  apiKeyInEnvironment,
  commandOf,
  launchLines,
  p2pInEnvironment,
  profilePaths,
  type SslFiles,
  sslFilesInEnvironment,
} from './command.ts';

const settings = { binary: 'llama-server', host: '0.0.0.0', port: 8080, apiKey: '', env: {} };
const p = (input: Omit<ProfileInput, 'args' | 'env'> & Partial<Pick<ProfileInput, 'args' | 'env'>>): Profile => ({
  args: [],
  env: {},
  ...input,
  id: 1,
  source: 'ui',
  createdAt: 0,
  updatedAt: 0,
});
const HOME = '/home/x';
const CWD = '/srv/llama-webui';
const NO_SSL: SslFiles = { key: null, cert: null };

/** `commandOf` with the home and working directory of these tests, and nothing of llama.cpp in the environment. */
const commandWith = (
  profile: Profile,
  overrides: Partial<typeof settings> & {
    p2pInEnvironment?: boolean;
    apiKeyInEnvironment?: string;
    ssl?: SslFiles;
    prefix?: string;
  } = {},
) =>
  Effect.map(Path.Path, (path) => {
    const {
      p2pInEnvironment: p2p = false,
      apiKeyInEnvironment: key = null,
      ssl = NO_SSL,
      prefix = null,
      ...own
    } = overrides;
    return commandOf({
      profile,
      settings: { ...settings, ...own },
      home: HOME,
      cwd: CWD,
      p2pInEnvironment: p2p,
      apiKeyInEnvironment: key,
      sslFilesInEnvironment: ssl,
      prefixInEnvironment: prefix,
      path,
    });
  });

layer(Path.layer)('command', (it) => {
  it.effect('builds argv with pdeathsig and mandatory flags', () =>
    Effect.gen(function* () {
      const cmd = yield* commandWith(
        p({ name: 'q', model: 'm.gguf', mmproj: 'p.gguf', cwd: '~/Models', args: ['-c', '40000'] }),
      );
      assert.deepStrictEqual(cmd.argv, [
        'setpriv',
        '--pdeathsig',
        'KILL',
        '--',
        'llama-server',
        '-m',
        'm.gguf',
        '-mm',
        'p.gguf',
        '-c',
        '40000',
        '-lv',
        '4',
        '--host',
        '0.0.0.0',
        '--port',
        '8080',
        '--metrics',
        '--slots',
        '--props',
      ]);
      assert.strictEqual(cmd.cwd, '/home/x/Models');
      assert.strictEqual(cmd.port, 8080);
      assert.strictEqual(cmd.host, '0.0.0.0');
      assert.strictEqual(cmd.profileName, 'q');
      assert.strictEqual(cmd.profileId, 1);
    }),
  );

  it.effect('~ in model and mmproj is expanded for llama-server, which runs without a shell', () =>
    Effect.gen(function* () {
      const cmd = yield* commandWith(p({ name: 'q', model: '~/Models/m.gguf', mmproj: '~/Models/p.gguf' }));
      assert.deepStrictEqual(Arr.take(Arr.drop(cmd.argv, 5), 4), [
        '-m',
        '/home/x/Models/m.gguf',
        '-mm',
        '/home/x/Models/p.gguf',
      ]);
      assert.include(cmd.display, '-m /home/x/Models/m.gguf');
    }),
  );

  it.effect('profilePaths: the files as llama-server opens them, from its cwd, ~ expanded everywhere', () =>
    Effect.gen(function* () {
      const path = yield* Path.Path;
      const paths = (profile: Pick<Profile, 'model' | 'mmproj' | 'cwd'>) =>
        profilePaths({ profile, home: HOME, cwd: CWD, path });
      assert.deepStrictEqual(paths({ model: 'm.gguf', mmproj: 'sub/p.gguf', cwd: '~/Models' }), {
        cwd: '/home/x/Models',
        model: '/home/x/Models/m.gguf',
        mmproj: '/home/x/Models/sub/p.gguf',
        draft: null,
      });
      assert.deepStrictEqual(paths({ model: '~/Models/m.gguf' }), {
        cwd: CWD,
        model: '/home/x/Models/m.gguf',
        mmproj: null,
        draft: null,
      });
      assert.strictEqual(paths({ model: '/abs/m.gguf', cwd: '/elsewhere' }).model, '/abs/m.gguf');
    }),
  );

  it.effect('profile port/host override server', () =>
    Effect.gen(function* () {
      const cmd = yield* commandWith(p({ name: 'q', model: 'm', host: '127.0.0.1', port: 8091 }));
      assert.include(Arr.join(cmd.argv, ' '), '--host 127.0.0.1 --port 8091');
      assert.strictEqual(cmd.port, 8091);
    }),
  );

  it.effect('display omits setpriv prefix and quotes spaces', () =>
    Effect.gen(function* () {
      const cmd = yield* commandWith(p({ name: 'q', model: 'm.gguf', args: ['--alias', 'a b'] }));
      assert.isTrue(Str.startsWith('llama-server -m m.gguf')(cmd.display));
      assert.include(cmd.display, "'a b'");
    }),
  );

  it.effect('the settings variables then the profile ones are laid over the environment', () =>
    Effect.gen(function* () {
      const cmd = yield* commandWith(p({ name: 'q', model: 'm', env: { FOO: '1', BOTH: 'profile' } }), {
        env: { BAR: '2', BOTH: 'settings' },
      });
      assert.deepStrictEqual(cmd.env, { BAR: '2', BOTH: 'profile', FOO: '1' });
    }),
  );

  it.effect('cwd defaults to process.cwd()', () =>
    Effect.gen(function* () {
      const cmd = yield* commandWith(p({ name: 'q', model: 'm' }));
      assert.strictEqual(cmd.cwd, CWD);
    }),
  );

  it.effect('adds -lv 4 so the buffer sizes are logged, unless the profile sets a verbosity (#16)', () =>
    Effect.gen(function* () {
      const argv = (args: Array<string>, env: Record<string, string> = {}) =>
        Effect.map(commandWith(p({ name: 'q', model: 'm.gguf', args, env })), (cmd) => Arr.join(cmd.argv, ' '));
      const plain = yield* argv([]);
      assert.include(plain, ' -lv 4 --host');
      const own = yield* Effect.forEach(
        [['-lv', '2'], ['--verbosity', '5'], ['--log-verbosity=1'], ['--log_verbosity', '1'], ['-v'], ['--verbose']],
        (args) => argv(args),
      );
      for (const line of own) assert.notInclude(line, '-lv 4');
      const byEnv = yield* argv([], { LLAMA_ARG_LOG_VERBOSITY: '3' });
      assert.notInclude(byEnv, '-lv 4');
    }),
  );

  it.effect('the binary setting is run with ~ expanded (#32)', () =>
    Effect.gen(function* () {
      const profile = p({ name: 'q', model: 'm.gguf' });
      const built = yield* commandWith(profile, { binary: '~/llama.cpp/build/bin/llama-server' });
      const bare = yield* commandWith(profile, { binary: 'llama-server' });
      const other = yield* commandWith(profile, { binary: '~/b/llama-server' });
      assert.strictEqual(built.argv[4], '/home/x/llama.cpp/build/bin/llama-server');
      assert.strictEqual(bare.argv[4], 'llama-server');
      assert.strictEqual(other.argv[4], '/home/x/b/llama-server');
    }),
  );

  it.effect("GGML_CUDA_P2P counts in llama-webui's own environment whatever its value, an empty one too", () =>
    Effect.gen(function* () {
      for (const value of ['1', '0', '']) {
        const set = yield* p2pInEnvironment({ GGML_CUDA_P2P: value });
        assert.isTrue(set, `"${value}"`);
      }
      const other = yield* p2pInEnvironment({ GGML_CUDA_P2PX: '1', GGML: '1' });
      assert.isFalse(other);
    }),
  );

  it.effect(
    'launchLines: the launch line, plus the peer-to-peer one when GGML_CUDA_P2P is set, whatever its value',
    () =>
      Effect.gen(function* () {
        const plain = yield* commandWith(p({ name: 'q', model: 'm.gguf' }));
        assert.deepStrictEqual(launchLines(plain), [`[llama-webui] launch: ${plain.display}`]);
        // llama.cpp only checks that the variable exists: an empty value enables it too.
        const set = yield* Effect.forEach(['1', '0', ''], (value) =>
          commandWith(p({ name: 'q', model: 'm.gguf', env: { GGML_CUDA_P2P: value } })),
        );
        const inSettings = yield* commandWith(p({ name: 'q', model: 'm.gguf' }), { env: { GGML_CUDA_P2P: '1' } });
        const inEnvironment = yield* commandWith(p({ name: 'q', model: 'm.gguf' }), { p2pInEnvironment: true });
        for (const cmd of [...set, inSettings, inEnvironment]) {
          assert.deepStrictEqual(launchLines(cmd), [`[llama-webui] launch: ${cmd.display}`, P2P_LOG_LINE]);
        }
      }),
  );

  it.effect('the settings variables are in the environment, under the profile ones, and can set the verbosity', () =>
    Effect.gen(function* () {
      const cmd = yield* commandWith(p({ name: 'q', model: 'm.gguf', env: { GGML_CUDA_P2P: '0', B: 'profile' } }), {
        env: { GGML_CUDA_P2P: '1', A: 'global', LLAMA_ARG_LOG_VERBOSITY: '3' },
      });
      assert.deepStrictEqual(cmd.env, { A: 'global', B: 'profile', GGML_CUDA_P2P: '0', LLAMA_ARG_LOG_VERBOSITY: '3' });
      assert.notInclude(cmd.argv, '-lv');
    }),
  );

  it.effect('a stored profile is launched with its arguments as stored, a reserved flag included', () =>
    Effect.gen(function* () {
      // `ProfileInput` refuses `--port` on a write; a row read back has no input rule.
      const cmd = yield* commandWith(p({ name: 'q', model: 'm.gguf', args: ['--port', '9000', '-c', '512'] }));
      assert.include(Arr.join(cmd.argv, ' '), '-m m.gguf --port 9000 -c 512 -lv 4 --host 0.0.0.0 --port 8080');
    }),
  );

  it.effect("a profile's draft model and spec type are in the command (#174)", () =>
    Effect.gen(function* () {
      const path = yield* Path.Path;
      const build = (profile: Profile) =>
        commandOf({
          profile,
          settings,
          home: '/home/u',
          cwd: CWD,
          p2pInEnvironment: false,
          apiKeyInEnvironment: null,
          sslFilesInEnvironment: NO_SSL,
          prefixInEnvironment: null,
          path,
        });
      const cmd = build(
        p({
          name: 'q',
          model: 'm.gguf',
          mmproj: 'p.gguf',
          draft: '~/d/mtp-m.gguf',
          specType: 'draft-mtp,ngram-mod',
          args: ['-c', '4096'],
        }),
      );
      assert.include(
        cmd.display,
        '-m m.gguf -mm p.gguf -md /home/u/d/mtp-m.gguf --spec-type draft-mtp,ngram-mod -c 4096',
      );
      const plain = build(p({ name: 'q', model: 'm.gguf', args: ['-c', '4096'] }));
      assert.notInclude(plain.argv, '-md');
      assert.notInclude(plain.argv, '--spec-type');
      const paths = profilePaths({
        profile: { model: 'm.gguf', draft: 'MTP/mtp-m.gguf', cwd: '~/Models' },
        home: HOME,
        cwd: CWD,
        path,
      });
      assert.strictEqual(paths.draft, '/home/x/Models/MTP/mtp-m.gguf');
      assert.isNull(profilePaths({ profile: { model: 'm.gguf' }, home: HOME, cwd: CWD, path }).draft);
    }),
  );

  it.effect('the API key of the settings goes through the environment, never in the command (#236)', () =>
    Effect.gen(function* () {
      const cmd = yield* commandWith(p({ name: 'q', model: 'm' }), { apiKey: 'from-settings' });
      assert.strictEqual(cmd.apiKey, 'from-settings');
      assert.deepStrictEqual(cmd.env, { LLAMA_API_KEY: 'from-settings' });
      assert.notInclude(Arr.join(cmd.argv, ' '), 'from-settings');
      assert.notInclude(cmd.display, 'from-settings');
      const none = yield* commandWith(p({ name: 'q', model: 'm' }));
      assert.isNull(none.apiKey);
      assert.deepStrictEqual(none.env, {});
    }),
  );

  it.effect('the API key of the profile wins: its --api-key, then its LLAMA_API_KEY, the first of a list (#236)', () =>
    Effect.gen(function* () {
      const built = (own: Partial<Pick<ProfileInput, 'args' | 'env'>>, overrides: Partial<typeof settings> = {}) =>
        commandWith(p({ name: 'q', model: 'm', ...own }), {
          apiKey: 'from-settings',
          apiKeyInEnvironment: 'inherited',
          ...overrides,
        });
      const byArg = yield* built({ args: ['--api-key', 'arg1,arg2'], env: { LLAMA_API_KEY: 'env' } });
      assert.strictEqual(byArg.apiKey, 'arg1');
      const byArgOnly = yield* built({ args: ['--api-key=arg'] });
      const underscored = yield* built({ args: ['--api_key', 'arg'] });
      assert.strictEqual(underscored.apiKey, 'arg');
      assert.strictEqual(byArgOnly.apiKey, 'arg');
      // The server takes the profile's key alone, as its host and port replace those of the settings.
      assert.deepStrictEqual(byArgOnly.env, {});
      const byEnv = yield* built({ env: { LLAMA_API_KEY: 'env1,env2' } });
      assert.strictEqual(byEnv.apiKey, 'env1');
      assert.deepStrictEqual(byEnv.env, { LLAMA_API_KEY: 'env1,env2' });
      const bySettingsEnv = yield* built({}, { env: { LLAMA_API_KEY: 'global' } });
      assert.strictEqual(bySettingsEnv.apiKey, 'global');
      // An empty variable of the profile starts llama-server without a key.
      const opened = yield* built({ env: { LLAMA_API_KEY: '' } });
      assert.isNull(opened.apiKey);
    }),
  );

  it.effect("LLAMA_API_KEY of llama-webui's own environment, which llama-server inherits, is the last resort", () =>
    Effect.gen(function* () {
      const inherited = yield* commandWith(p({ name: 'q', model: 'm' }), { apiKeyInEnvironment: 'inherited,other' });
      assert.strictEqual(inherited.apiKey, 'inherited');
      assert.deepStrictEqual(inherited.env, {});
      const set = yield* apiKeyInEnvironment({ LLAMA_API_KEY: 'k' });
      const unset = yield* apiKeyInEnvironment({});
      assert.deepStrictEqual([set, unset], ['k', null]);
    }),
  );

  it.effect('prefix: the last --api-prefix, else its variable, as llama-server reads it', () =>
    Effect.gen(function* () {
      const prefix = (
        own: Partial<Pick<ProfileInput, 'args' | 'env'>>,
        overrides: Parameters<typeof commandWith>[1] = {},
      ) => Effect.map(commandWith(p({ name: 'q', model: 'm', ...own }), overrides), (cmd) => cmd.prefix);
      const variable = { LLAMA_ARG_API_PREFIX: '/env' };
      const answers = yield* Effect.all([
        prefix({}),
        prefix({ args: ['--api-prefix', '/a', '--api_prefix', '/b'], env: variable }),
        prefix({ env: variable }, { prefix: '/own' }),
        prefix({}, { prefix: '/own' }),
        prefix({ args: ['--api-prefix', ''] }, { prefix: '/own' }),
      ]);
      assert.deepStrictEqual(answers, ['', '/b', '/env', '/own', '']);
    }),
  );

  it.effect('https: llama-server speaks it once it has both a key and a certificate, as it reads them (#238)', () =>
    Effect.gen(function* () {
      const https = (
        own: Partial<Pick<ProfileInput, 'args' | 'env'>>,
        overrides: Parameters<typeof commandWith>[1] = {},
      ) => Effect.map(commandWith(p({ name: 'q', model: 'm', ...own }), overrides), (cmd) => cmd.https);
      const KEY = 'LLAMA_ARG_SSL_KEY_FILE';
      const CERT = 'LLAMA_ARG_SSL_CERT_FILE';
      const both = ['--ssl-key-file', 'k.pem', '--ssl-cert-file', 'c.pem'];
      const inherited: SslFiles = { key: 'k.pem', cert: 'c.pem' };
      const answers = yield* Effect.all({
        none: https({}),
        flags: https({ args: both }),
        // llama.cpp reads `_` as `-` in the name of a flag.
        underscores: https({ args: ['--ssl_key_file', 'k.pem', '--ssl_cert_file', 'c.pem'] }),
        keyOnly: https({ args: ['--ssl-key-file', 'k.pem'] }),
        certOnly: https({ args: ['--ssl-cert-file', 'c.pem'] }),
        noValue: https({ args: ['--ssl-cert-file', 'c.pem', '--ssl-key-file'] }),
        profile: https({ env: { [KEY]: 'k.pem', [CERT]: 'c.pem' } }),
        settings: https({}, { env: { [KEY]: 'k.pem', [CERT]: 'c.pem' } }),
        inherited: https({}, { ssl: inherited }),
        mixed: https({ args: ['--ssl-key-file', 'k.pem'], env: { [CERT]: 'c.pem' } }),
        // The last flag wins over the first one and over the variables, an empty value too.
        lastFlag: https({ args: [...both, '--ssl-key-file', ''] }),
        flagOverVariable: https({ args: ['--ssl-key-file', ''], env: { [KEY]: 'k.pem', [CERT]: 'c.pem' } }),
        emptyProfileVariable: https({ env: { [KEY]: '' } }, { ssl: inherited }),
      });
      assert.deepStrictEqual(answers, {
        none: false,
        flags: true,
        underscores: true,
        keyOnly: false,
        certOnly: false,
        noValue: false,
        profile: true,
        settings: true,
        inherited: true,
        mixed: true,
        lastFlag: false,
        flagOverVariable: false,
        emptyProfileVariable: false,
      });
      const read = yield* sslFilesInEnvironment({ [KEY]: 'k.pem' });
      assert.deepStrictEqual(read, { key: 'k.pem', cert: null });
    }),
  );
});
