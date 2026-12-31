// llama-server's address and what its `/health` says.
import type { Health } from '../monitor.ts';

/** The addresses of a `--host`, as llama-server reads it: separated by commas, each an address or a UNIX socket. */
export const listenAddresses = (host: string): string[] =>
  host
    .split(',')
    .map((address) => address.trim())
    .filter((address) => address !== '');

/** A `--host` entry that is a UNIX socket, not an address. */
export const isUnixSocket = (address: string): boolean => address.endsWith('.sock');

/** Whether a `--host` only names UNIX sockets: llama-webui sends its requests to an address, so it reaches none. */
export const onlyUnixSockets = (host: string): boolean => {
  const all = listenAddresses(host);
  return all.length > 0 && all.every(isUnixSocket);
};

export const UNIX_SOCKET_MESSAGE = 'llama-webui needs an IP address: it does not reach a UNIX socket';

/**
 * Base URL to reach a llama-server listening on `host`:`port` from this machine. A wildcard address (`0.0.0.0`, `::`)
 * or none means loopback; a specific address (a LAN IP) is used as is, since llama-server then refuses loopback
 * connections (#28). Of several addresses, the first one. IPv6 addresses get their brackets. `https` for a llama-server started with `--ssl-key-file` and
 * `--ssl-cert-file`, which then refuses plain HTTP. `prefix` is its `--api-prefix`, before every path.
 */
export function probeUrl(
  host: string | null | undefined,
  port: number,
  o: { https?: boolean; prefix?: string } = {},
): string {
  const address = listenAddresses(host ?? '').find((a) => !isUnixSocket(a)) ?? '';
  const h = address.replaceAll(/^\[|\]$/g, '');
  const target = h === '' || h === '0.0.0.0' ? '127.0.0.1' : h === '::' ? '::1' : h;
  return `${o.https ? 'https' : 'http'}://${target.includes(':') ? `[${target}]` : target}:${port}${o.prefix ?? ''}`;
}

/** Whether a `/health` JSON body is llama-server's: `{"status":…}`, or `{"error":{"type":"unavailable_error"}}` while loading. */
export function isLlamaHealthBody(body: unknown): boolean {
  if (!body || typeof body !== 'object') return false;
  if ('status' in body && typeof body.status === 'string') return true;
  const error = 'error' in body ? body.error : undefined;
  return typeof error === 'object' && error !== null && 'type' in error && error.type === 'unavailable_error';
}

/** The state a `/health` status says: 200 `ok` (loaded), 503 `loading`, any other `error`. */
export function healthOf(status: number): Health {
  return status === 200 ? 'ok' : status === 503 ? 'loading' : 'error';
}
