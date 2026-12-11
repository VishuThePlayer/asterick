import { spawn, type ChildProcess } from 'node:child_process';
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { existsSync } from 'node:fs';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { Context } from 'hono';

/**
 * Phone access. The API stays bound to loopback; a Cloudflare quick tunnel (free, no account)
 * forwards a public https URL to Asterick (port 8790). This class owns the tunnel process, the
 * pairing code and the paired sessions. Asterick turns a code into a session with `login`, asks
 * `valid` about a token, and decides what a phone may reach (crates/server/src/remote.rs).
 */
type State = { code: string; sessions: string[]; pid?: number; url?: string };
const alive = (pid: number | undefined) => { if (!pid) return false; try { process.kill(pid, 0); return true; } catch { return false; } };
const ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789'; // no 0/O/1/I/L
const newCode = () => [...randomBytes(8)].map(byte => ALPHABET[byte % ALPHABET.length]).join('');
const hash = (value: string) => createHash('sha256').update(value).digest('hex');
const LOOPBACK_HOST = /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/i;
const LOOPBACK_IP = /^(127\.0\.0\.1|::1|::ffff:127\.0\.0\.1)$/;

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
  url: string | null = null;

  constructor(private readonly file: string, private readonly port: number) {}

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
    return { installed: findCloudflared() !== null, running: this.running, url: this.url, code: this.running ? this.state.code : '', devices: this.state.sessions.length };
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
    delete this.state.pid; delete this.state.url;
    await this.save();
  }

  /** Sign every phone out and issue a new pairing code. */
  async revoke() {
    await this.load();
    // Only the code and the paired phones change; a running tunnel (pid, url) is kept.
    this.state = { ...this.state, code: newCode(), sessions: [] };
    await this.save();
    return this.status();
  }

  /** Exchange the pairing code for a session token. Brute force is capped: 8 wrong tries per 10 min. */
  async login(code: string): Promise<string> {
    await this.load();
    const now = Date.now();
    this.failures = this.failures.filter(at => now - at < 600_000);
    if (this.failures.length >= 8) throw new Error('Too many wrong codes. Wait 10 minutes.');
    const given = Buffer.from(code.trim().toUpperCase());
    const wanted = Buffer.from(this.state.code);
    if (!this.running || !this.state.code || given.length !== wanted.length || !timingSafeEqual(given, wanted)) {
      this.failures.push(now);
      throw new Error('Wrong code.');
    }
    const token = randomBytes(32).toString('base64url');
    this.state.sessions = [...this.state.sessions, hash(token)].slice(-5);
    await this.save();
    return token;
  }

  async valid(token: string | undefined): Promise<boolean> {
    await this.load();
    if (!token || !this.running) return false;
    return this.state.sessions.includes(hash(token));
  }
}
