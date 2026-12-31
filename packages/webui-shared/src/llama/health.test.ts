import { expect, test } from 'vitest';
import { healthOf, isLlamaHealthBody, onlyUnixSockets, probeUrl } from './health.ts';

test('probeUrl reaches a wildcard address on loopback and a specific one as is (#28)', () => {
  expect(probeUrl('0.0.0.0', 8080)).toBe('http://127.0.0.1:8080');
  expect(probeUrl(undefined, 8080)).toBe('http://127.0.0.1:8080');
  expect(probeUrl('192.168.0.20', 8080)).toBe('http://192.168.0.20:8080');
  expect(probeUrl('::', 8080)).toBe('http://[::1]:8080');
  expect(probeUrl('fe80::1', 8080)).toBe('http://[fe80::1]:8080');
  expect(probeUrl('[::1]', 8080)).toBe('http://[::1]:8080');
});

test('probeUrl of a llama-server started with a certificate is https (#238)', () => {
  expect(probeUrl('0.0.0.0', 8443, { https: true })).toBe('https://127.0.0.1:8443');
  expect(probeUrl('::1', 8443, { https: true })).toBe('https://[::1]:8443');
  expect(probeUrl(null, 8080, { https: false })).toBe('http://127.0.0.1:8080');
});

test('healthOf reads a /health status (#116)', () => {
  expect(healthOf(200)).toBe('ok');
  expect(healthOf(503)).toBe('loading');
  expect(healthOf(500)).toBe('error');
});

test('isLlamaHealthBody knows llama-server by its /health body (#116)', () => {
  expect(isLlamaHealthBody({ status: 'ok' })).toBe(true);
  expect(isLlamaHealthBody({ error: { code: 503, type: 'unavailable_error' } })).toBe(true);
  expect(isLlamaHealthBody({ error: { type: 'server_error' } })).toBe(false);
  expect(isLlamaHealthBody({ status: 1 })).toBe(false);
  expect(isLlamaHealthBody('ok')).toBe(false);
  expect(isLlamaHealthBody(null)).toBe(false);
});

test('probeUrl: the first address of several, under the API prefix', () => {
  expect(probeUrl('127.0.0.1,192.168.0.20', 8080)).toBe('http://127.0.0.1:8080');
  expect(probeUrl(' ::, 0.0.0.0', 8080)).toBe('http://[::1]:8080');
  expect(probeUrl('/run/llama.sock, 192.168.0.20', 8080)).toBe('http://192.168.0.20:8080');
  expect(probeUrl(null, 8080, { prefix: '/llama' })).toBe('http://127.0.0.1:8080/llama');
});

test('onlyUnixSockets: no address llama-webui can reach', () => {
  expect(onlyUnixSockets('/run/llama.sock')).toBe(true);
  expect(onlyUnixSockets('/run/a.sock,/run/b.sock')).toBe(true);
  expect(onlyUnixSockets('/run/llama.sock,127.0.0.1')).toBe(false);
  expect(onlyUnixSockets('')).toBe(false);
});
