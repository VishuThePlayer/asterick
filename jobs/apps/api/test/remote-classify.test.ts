import { describe, expect, it } from 'vitest';
import { classifyRemote } from '../src/remote.js';

const from = (headers: Record<string, string>) => (name: string) => headers[name] ?? '';

describe('is this request from outside the laptop?', () => {
  it('the laptop itself is local', () => {
    expect(classifyRemote(from({ host: '127.0.0.1:8787' }))).toBe(false);
    expect(classifyRemote(from({ host: 'localhost:8787', 'x-forwarded-for': '127.0.0.1' }))).toBe(false);
    expect(classifyRemote(from({ host: '[::1]:8787' }))).toBe(false);
  });
  it('the tunnel, other hosts and other addresses are remote', () => {
    expect(classifyRemote(from({ host: '127.0.0.1:8787', 'cf-connecting-ip': '1.2.3.4' }))).toBe(true);
    expect(classifyRemote(from({ host: '127.0.0.1:8787', 'cf-ray': 'abc' }))).toBe(true);
    expect(classifyRemote(from({ host: '127.0.0.1:8787', 'x-forwarded-host': 'abc.trycloudflare.com' }))).toBe(true);
    expect(classifyRemote(from({ host: '127.0.0.1:8787', 'x-forwarded-for': '192.168.1.20' }))).toBe(true);
    expect(classifyRemote(from({ host: 'abc.trycloudflare.com' }))).toBe(true);
    expect(classifyRemote(from({ host: 'evil.example' }))).toBe(true);
  });
  it('Cloudflare headers win even if the caller forges a local-looking forwarded host', () => {
    expect(classifyRemote(from({ host: '127.0.0.1:8787', 'x-forwarded-host': 'localhost:8790', 'cf-ray': 'abc' }))).toBe(true);
  });
});
