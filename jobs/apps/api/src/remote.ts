import { spawn, type ChildProcess } from 'node:child_process';
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { existsSync } from 'node:fs';
import { appendFile, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { Context } from 'hono';

/**
 * Phone access. The API stays bound to loopback; a Cloudflare quick tunnel (free, no account)
 * forwards a public https URL to Asterick (port 8790). This class owns the tunnel process, the
 * pairing code and the paired sessions. Asterick turns a code into a session with `login`, asks
 * `valid` about a token, and decides what a phone may reach (crates/server/src/remote.rs).
 */
/**
 * Show mode: a second, short-lived kind of session that gets the whole desktop app over the same
 * tunnel. Started only from the laptop, with its own longer code and an end time.
 */
type Show = { code: string; sessions: string[]; startedAt: number; endsAt: number };
type State = { code: string; sessions: string[]; pid?: number; url?: string; show?: Show };
export type SessionKind = { kind: 'phone' | 'show'; endsAt: number | null };
export const SHOW_DEFAULT_HOURS = 2;
export const SHOW_MAX_HOURS = 8;
const SHOW_MIN_HOURS = 0.25;
const SHOW_CODE_LENGTH = 12;
/** Wrong codes from one address before it is locked out, and for how long. */
const PER_IP_TRIES = 5;
const LOCKOUT_MS = 15 * 60_000;
const HOUR_MS = 3_600_000;
const alive = (pid: number | undefined) => { if (!pid) return false; try { process.kill(pid, 0); return true; } catch { return false; } };
const ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789'; // no 0/O/1/I/L
const newCode = (length = 8) => [...randomBytes(length)].map(byte => ALPHABET[byte % ALPHABET.length]).join('');
const hash = (value: string) => createHash('sha256').update(value).digest('hex');
const LOOPBACK_HOST = /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/i;
const LOOPBACK_IP = /^(127\.0\.0\.1|::1|::ffff:127\.0\.0\.1)$/;
const sameCode = (given: Buffer, code: string) => {
  const wanted = Buffer.from(code);
  return code.length > 0 && given.length === wanted.length && timingSafeEqual(given, wanted);
};

/**
 * Decide whether a request came from outside this machine, from its headers alone. The tunnel
 * always adds the Cloudflare headers and a caller cannot remove them, so they decide first.
 */
export function classifyRemote(header: (name: string) => string): boolean {
  if (header('cf-connecting-ip') || header('cf-ray') || header('cdn-loop')) return true;
  const forwardedFor = header('x-forwarded-for');
  if (forwardedFor && forwardedFor.split(',').some(ip => !LOOPBACK_IP.test(ip.trim()))) return true;
  const forwardedHost = header('x-forwarded-host');
  if (forwardedHost && !LOOPBACK_HOST.test(forwardedHost)) return true;
  const host = header('host');
  if (!host) return false;
  return !LOOPBACK_HOST.test(host);
}

/** True when the request did not originate on this machine (came via tunnel or another host). */
export function isRemote(context: Context): boolean {
  return classifyRemote(name => context.req.header(name) ?? '');
}

function findCloudflared(): string | null {
  const candidates = [
    process.env.CLOUDFLARED_PATH ?? '',
    'C:\\Program Files (x86)\\cloudflared\\cloudflared.exe',
    'C:\\Program Files\\cloudflared\\cloudflared.exe',
    join(process.env.LOCALAPPDATA ?? '', 'Microsoft', 'WinGet', 'Links', 'cloudflared.exe'),
  ].filter(Boolean);
  return candidates.find(path => existsSync(path)) ?? null;
}

export class RemoteAccess {
  private state: State = { code: '', sessions: [] };
  private loaded = false;
  private child: ChildProcess | null = null;
  private pid: number | null = null;
  private failures: number[] = [];
  private failuresByIp = new Map<string, number[]>();
  private log: { at: number; event: string; ip?: string; session?: string; action?: string }[] = [];
  url: string | null = null;

  constructor(private readonly file: string, private readonly port: number, private readonly now: () => number = Date.now) {}

  /** Show mode's audit trail: one JSON line per start, pairing, action and end, beside the state file. */
  private audit(event: string, detail: { ip?: string; session?: string; action?: string } = {}) {
    const entry = { at: this.now(), event, ...detail };
    this.log = [...this.log, entry].slice(-50);
    return appendFile(this.file.replace(/\.json$/, '') + '-audit.jsonl', JSON.stringify(entry) + '\n').catch(() => undefined);
  }

  /** The show, if one is on and has not reached its end time. An expired one is ended here. */
  private async activeShow(): Promise<Show | null> {
    const show = this.state.show;
    if (!show) return null;
    if (this.now() < show.endsAt) return show;
    delete this.state.show;
    await this.save();
    await this.audit('expired');
    return null;
  }

  private async load() {
    if (this.loaded) return;
    try { this.state = { code: '', sessions: [], ...(JSON.parse(await readFile(this.file, 'utf8')) as Partial<State>) }; } catch { /* first use */ }
    this.loaded = true;
    // The tunnel runs detached, so it outlives an API restart: adopt it if it is still up.
    if (alive(this.state.pid) && this.state.url) { this.pid = this.state.pid ?? null; this.url = this.state.url; }
    else if (this.state.pid || this.state.url) { delete this.state.pid; delete this.state.url; await this.save(); }
  }
  private save() { return writeFile(this.file, JSON.stringify(this.state, null, 2)).catch(() => undefined); }

  get running() { return this.url !== null && (this.child !== null || alive(this.pid ?? undefined)); }

  async status() {
    await this.load();
    const show = this.running ? await this.activeShow() : null;
    return {
      installed: findCloudflared() !== null, running: this.running, url: this.url, code: this.running ? this.state.code : '', devices: this.state.sessions.length,
      show: show ? { code: show.code, endsAt: show.endsAt, devices: show.sessions.length, log: this.log.filter(entry => entry.at >= show.startedAt) } : null,
    };
  }

  /** Start show mode for `hours` (default 2, at most 8), turning the tunnel on if it is off. A new code each time; earlier show sessions end. */
  async startShow(hours: unknown = SHOW_DEFAULT_HOURS) {
    await this.load();
    const wanted = typeof hours === 'number' && Number.isFinite(hours) ? hours : SHOW_DEFAULT_HOURS;
    const span = Math.min(SHOW_MAX_HOURS, Math.max(SHOW_MIN_HOURS, wanted));
    await this.start();
    const startedAt = this.now();
    this.state.show = { code: newCode(SHOW_CODE_LENGTH), sessions: [], startedAt, endsAt: Math.round(startedAt + span * HOUR_MS) };
    await this.save();
    await this.audit('start', { action: `${span} h` });
    return this.status();
  }

  /** End show mode now: its code stops working and every show session is signed out at once. */
  async endShow() {
    await this.load();
    if (this.state.show) {
      delete this.state.show;
      await this.save();
      await this.audit('end');
    }
    return this.status();
  }

  async start() {
    await this.load();
    if (this.running) return this.status();
    const binary = findCloudflared();
    if (!binary) throw new Error('cloudflared is not installed. Install it with: winget install Cloudflare.cloudflared');
    if (!this.state.code) { this.state.code = newCode(); await this.save(); }
    const child = spawn(binary, ['tunnel', '--no-autoupdate', '--url', `http://127.0.0.1:${this.port}`], { windowsHide: true, detached: true, stdio: ['ignore', 'pipe', 'pipe'] });
    this.child = child;
    const url = await new Promise<string>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('Cloudflare tunnel did not come up in 40 s.')), 40_000);
      const onData = (chunk: Buffer) => {
        const found = chunk.toString().match(/https:\/\/[a-z0-9-]+\.trycloudflare\.com/);
        if (found) { clearTimeout(timer); resolve(found[0]); }
      };
      child.stderr?.on('data', onData);
      child.stdout?.on('data', onData);
      child.once('exit', code => { clearTimeout(timer); reject(new Error(`cloudflared exited (${code ?? '?'}).`)); });
    }).catch(async error => { await this.stop(); throw error; });
    child.once('exit', () => { if (this.child === child) { this.child = null; this.pid = null; this.url = null; } });
    this.url = url;
    this.pid = child.pid ?? null;
    if (child.pid) this.state.pid = child.pid;
    this.state.url = url;
    await this.save();
    child.unref();
    return this.status();
  }

  async stop() {
    await this.load();
    if (this.child) this.child.kill();
    else if (this.pid && alive(this.pid)) { try { process.kill(this.pid); } catch { /* already gone */ } }
    this.child = null; this.pid = null; this.url = null;
    const hadShow = this.state.show !== undefined;
    delete this.state.pid; delete this.state.url; delete this.state.show;
    await this.save();
    if (hadShow) await this.audit('end');
  }

  /** Sign every phone out and issue a new pairing code. */
  async revoke() {
    await this.load();
    // Only the code and the paired phones change; a running tunnel (pid, url) is kept.
    this.state = { ...this.state, code: newCode(), sessions: [] };
    await this.save();
    return this.status();
  }

  /**
   * Exchange a pairing code (the phone's or the show's) for a session token. Brute force is capped
   * twice: 8 wrong tries per 10 min in all, and 5 per 15 min from one address, which then waits 15 min.
   */
  async login(code: string, ip = 'unknown'): Promise<string> {
    return (await this.pair(code, ip)).token;
  }

  async pair(code: string, ip = 'unknown'): Promise<{ token: string } & SessionKind> {
    await this.load();
    const now = this.now();
    this.failures = this.failures.filter(at => now - at < 600_000);
    if (this.failures.length >= 8) throw new Error('Too many wrong codes. Wait 10 minutes.');
    const fromIp = (this.failuresByIp.get(ip) ?? []).filter(at => now - at < LOCKOUT_MS);
    if (fromIp.length >= PER_IP_TRIES) throw new Error('Too many wrong codes. Wait 15 minutes.');
    const given = Buffer.from(code.trim().toUpperCase());
    const show = this.running ? await this.activeShow() : null;
    const token = randomBytes(32).toString('base64url');
    if (this.running && sameCode(given, this.state.code)) {
      this.state.sessions = [...this.state.sessions, hash(token)].slice(-5);
      await this.save();
      return { token, kind: 'phone', endsAt: null };
    }
    if (show && sameCode(given, show.code)) {
      show.sessions = [...show.sessions, hash(token)].slice(-10);
      await this.save();
      await this.audit('pair', { ip, session: hash(token).slice(0, 8) });
      return { token, kind: 'show', endsAt: show.endsAt };
    }
    this.failures.push(now);
    fromIp.push(now);
    this.failuresByIp.set(ip, fromIp);
    if (show) await this.audit('wrong-code', { ip });
    throw new Error('Wrong code.');
  }

  async valid(token: string | undefined): Promise<boolean> {
    return (await this.session(token)) !== null;
  }

  /** Which kind of session a token is, or null. A show session ends with its show. */
  async session(token: string | undefined): Promise<SessionKind | null> {
    await this.load();
    if (!token || !this.running) return null;
    const hashed = hash(token);
    if (this.state.sessions.includes(hashed)) return { kind: 'phone', endsAt: null };
    const show = await this.activeShow();
    if (show?.sessions.includes(hashed)) return { kind: 'show', endsAt: show.endsAt };
    return null;
  }

  /** Records what a show session did (Asterick reports each change it lets through). */
  async record(token: string, ip: string, action: string) {
    const session = await this.session(token);
    if (session?.kind === 'show') await this.audit('action', { ip, session: hash(token).slice(0, 8), action: action.slice(0, 200) });
  }
}
