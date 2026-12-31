// Command lines and programs of llama.cpp, from their text alone: no Node API, shared code runs in the browser too.

/** The last segment of a path (a bare name is its own). */
export const fileName = (path: string): string => path.slice(path.lastIndexOf('/') + 1);

/** The arguments of a `/proc/<pid>/cmdline` (NUL-separated). */
export function parseCmdline(raw: string): string[] {
  return raw.split('\0').filter((s) => s.length > 0);
}

/** The `--port` of a llama-server command line; 8080, its default, when it has none. */
function portFromArgv(argv: readonly string[]): number {
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    if (a === '--port' && argv[i + 1] !== undefined) return Number(argv[i + 1]);
    if (a.startsWith('--port=')) return Number(a.slice(7));
  }
  return 8080;
}

/** Whether a command line runs a program named `llama-server` with that `--port` (8080 when it names none). */
export function isLlamaServerOn(argv: readonly string[], port: number): boolean {
  return argv[0] !== undefined && fileName(argv[0]) === 'llama-server' && portFromArgv(argv) === port;
}

/** `tool` next to a llama-server binary (bare name → bare name, looked up in the PATH). */
function besideServer(serverBinary: string, tool: string): string {
  const name = fileName(serverBinary);
  return `${serverBinary.slice(0, serverBinary.length - name.length)}${name.replace('llama-server', tool)}`;
}

/** llama-bench next to a llama-server binary. */
export function benchBinary(serverBinary: string): string {
  return besideServer(serverBinary, 'llama-bench');
}

/** llama-fit-params next to a llama-server binary; null when its name does not hold `llama-server`. */
export function fitParamsBinary(serverBinary: string): string | null {
  return fileName(serverBinary).includes('llama-server') ? besideServer(serverBinary, 'llama-fit-params') : null;
}
