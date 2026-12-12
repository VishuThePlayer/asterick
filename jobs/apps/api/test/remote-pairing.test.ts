import { describe, expect, it } from 'vitest';
import { app } from '../src/app.js';

const post = (path: string, body: unknown, headers: Record<string, string> = { 'x-asterick': '1' }) =>
  app.request(path, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) });

describe('pairing, as Asterick uses it', () => {
  it('refuses a wrong pairing code and a made-up session token', async () => {
    const exchange = await post('/v1/remote/exchange', { code: 'NOTACODE' });
    expect(exchange.status).toBe(401);
    expect(await exchange.json()).not.toHaveProperty('token');
    const verify = await post('/v1/remote/verify', { token: 'made-up' });
    expect(await verify.json()).toMatchObject({ valid: false });
  });

  it('keeps answering a caller that still sends the old header name, for one release', async () => {
    const response = await post('/v1/remote/verify', { token: 'x' }, { 'x-asterick': '1' });
    expect(response.status).toBe(200);
    const none = await post('/v1/remote/verify', { token: 'x' }, {});
    expect(none.status).toBe(403);
  });

  it('is never reached from outside: a request that looks like it came through a tunnel is refused', async () => {
    for (const headers of [{ 'cf-ray': 'abc' }, { 'cf-connecting-ip': '1.2.3.4' }, { host: 'abc.trycloudflare.com' }]) {
      const response = await app.request('/v1/runs', { headers });
      expect(response.status).toBe(403);
      expect(await response.json()).toMatchObject({ code: 'LOCAL_ONLY' });
    }
  });
});
