import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { RemoteAccess } from '../src/remote.js';

const HOUR = 3_600_000;

/** RemoteAccess with the tunnel faked as up and a clock the test moves. */
class Fake extends RemoteAccess {
  clock = { now: 1_000_000 };
  tunnel = true;
  override get running() { return this.tunnel; }
  override async start() { return this.status(); }
  override async stop() { this.tunnel = false; await super.stop(); }
}
const make = () => {
  const dir = mkdtempSync(join(tmpdir(), 'asterick-show-'));
  const clock = { now: 1_000_000 };
  const remote = new Fake(join(dir, 'remote.json'), 8790, () => clock.now);
  remote.clock = clock;
  return { remote, clock, audit: () => readFileSync(join(dir, 'remote-audit.jsonl'), 'utf8') };
};

describe('show mode', () => {
  it('has a 12-character code from the pairing alphabet and pairs as a show session', async () => {
    const { remote } = make();
    const status = await remote.startShow();
    const code = status.show?.code ?? '';
    expect(code).toMatch(/^[ABCDEFGHJKMNPQRSTUVWXYZ23456789]{12}$/);
    const paired = await remote.pair(code, '1.2.3.4');
    expect(paired.kind).toBe('show');
    expect(await remote.session(paired.token)).toMatchObject({ kind: 'show', endsAt: 1_000_000 + 2 * HOUR });
  });

  it('defaults to 2 h, caps at 8 h, and ends access at its end time', async () => {
    const { remote, clock } = make();
    expect((await remote.startShow(24)).show?.endsAt).toBe(clock.now + 8 * HOUR);
    const { token } = await remote.pair((await remote.status()).show?.code ?? '', 'a');
    clock.now += 8 * HOUR - 1;
    expect(await remote.valid(token)).toBe(true);
    clock.now += 1;
    expect(await remote.valid(token)).toBe(false);
    expect((await remote.status()).show).toBeNull();
  });

  it('End now and turning the tunnel off sign every show session out', async () => {
    const { remote } = make();
    const code = (await remote.startShow()).show?.code ?? '';
    const one = await remote.pair(code, 'a');
    const two = await remote.pair(code, 'b');
    await remote.endShow();
    expect(await remote.valid(one.token)).toBe(false);
    expect(await remote.valid(two.token)).toBe(false);
    await expect(remote.pair(code, 'a')).rejects.toThrow('Wrong code.');

    const again = (await remote.startShow()).show?.code ?? '';
    const three = await remote.pair(again, 'a');
    await remote.stop();
    remote.tunnel = true;
    expect(await remote.valid(three.token)).toBe(false);
  });

  it('locks an address out for 15 minutes after 5 wrong codes, without locking others', async () => {
    const { remote, clock } = make();
    const code = (await remote.startShow()).show?.code ?? '';
    for (let i = 0; i < 5; i++) await expect(remote.pair('WRONGWRONGWR', '9.9.9.9')).rejects.toThrow('Wrong code.');
    await expect(remote.pair(code, '9.9.9.9')).rejects.toThrow('Wait 15 minutes');
    expect((await remote.pair(code, '8.8.8.8')).kind).toBe('show');
    clock.now += 15 * 60_000;
    expect((await remote.pair(code, '9.9.9.9')).kind).toBe('show');
  });

  it('caps wrong codes globally too', async () => {
    const { remote } = make();
    const code = (await remote.startShow()).show?.code ?? '';
    for (let i = 0; i < 8; i++) await expect(remote.pair('WRONGWRONGWR', `10.0.0.${i}`)).rejects.toThrow('Wrong code.');
    await expect(remote.pair(code, '10.0.1.1')).rejects.toThrow('Wait 10 minutes');
  });

  it('keeps the phone code and phone sessions as they were', async () => {
    const { remote } = make();
    await remote.revoke();
    const phoneCode = (await remote.status()).code;
    expect(phoneCode).toHaveLength(8);
    const phone = await remote.pair(phoneCode, 'p');
    expect(phone.kind).toBe('phone');
    const show = await remote.startShow();
    expect(show.code).toBe(phoneCode);
    await remote.endShow();
    expect(await remote.session(phone.token)).toEqual({ kind: 'phone', endsAt: null });
  });

  it('writes start, pairing, actions and end to the audit trail', async () => {
    const { remote, audit } = make();
    const code = (await remote.startShow(1)).show?.code ?? '';
    const { token } = await remote.pair(code, '5.6.7.8');
    await remote.record(token, '5.6.7.8', 'POST /api/sessions');
    await remote.endShow();
    const events = audit().trim().split('\n').map(line => JSON.parse(line) as { event: string; ip?: string; action?: string });
    expect(events.map(entry => entry.event)).toEqual(['start', 'pair', 'action', 'end']);
    expect(events[2]).toMatchObject({ ip: '5.6.7.8', action: 'POST /api/sessions' });
    expect(audit()).not.toContain(code);
  });
});
