import { describe, expect, it } from 'vitest';
import { classifyRemote } from '../src/remote.js';

const from = (headers: Record<string, string>) => (name: string) => headers[name] ?? '';
const docker = { API_INTERNAL_HOST: 'api:8787' };

describe('is this request from outside the laptop?', () => {
  it('native: the laptop itself is local', () => {
    expect(classifyRemote(from({ host: '127.0.0.1:8787' }), {})).toBe(false);
    expect(classifyRemote(from({ host: '127.0.0.1:8787', 'x-forwarded-host': 'localhost:3100', 'x-forwarded-for': '127.0.0.1' }), {})).toBe(false);
  });
  it('native: tunnel, other hosts and other addresses are remote', () => {
    expect(classifyRemote(from({ host: '127.0.0.1:8787', 'cf-connecting-ip': '1.2.3.4' }), {})).toBe(true);
    expect(classifyRemote(from({ host: '127.0.0.1:8787', 'x-forwarded-host': 'abc.trycloudflare.com' }), {})).toBe(true);
    expect(classifyRemote(from({ host: '127.0.0.1:8787', 'x-forwarded-for': '192.168.1.20' }), {})).toBe(true);
    expect(classifyRemote(from({ host: 'api:8787' }), {})).toBe(true);
  });
  it('docker: the laptop browser through the web container is local', () => {
    expect(classifyRemote(from({ host: 'api:8787', 'x-forwarded-host': 'localhost:3100', 'x-forwarded-for': '172.18.0.1' }), docker)).toBe(false);
    expect(classifyRemote(from({ host: '127.0.0.1:8787' }), docker)).toBe(false);
  });
  it('docker: the phone through the tunnel is remote', () => {
    expect(classifyRemote(from({ host: 'api:8787', 'x-forwarded-host': 'abc.trycloudflare.com', 'cf-connecting-ip': '1.2.3.4', 'x-forwarded-for': '172.18.0.5' }), docker)).toBe(true);
    // Cloudflare headers win even if the caller forges a local-looking forwarded host.
    expect(classifyRemote(from({ host: 'api:8787', 'x-forwarded-host': 'localhost:3100', 'cf-ray': 'abc' }), docker)).toBe(true);
    expect(classifyRemote(from({ host: 'api:8787', 'x-forwarded-host': 'abc.trycloudflare.com' }), docker)).toBe(true);
  });
  it('docker: an unknown host name is remote', () => {
    expect(classifyRemote(from({ host: 'evil.example' }), docker)).toBe(true);
    expect(classifyRemote(from({ host: 'api:8787', 'x-forwarded-host': 'unknown' }), docker)).toBe(true);
  });
});
