// Usage: node preview/shoot.mjs [--width=320] [scenario ...]   -> preview/shots/<scenario>-<theme>[-<width>].png
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer } from 'vite';

const here = dirname(fileURLToPath(import.meta.url));
const browsers = ['C:/Program Files/Google/Chrome/Application/chrome.exe', 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe'];
const exe = browsers.find(existsSync);
if (!exe) throw new Error('Neither Chrome nor Edge found');

const all = ['idle', 'on-job-page', 'run-popover', 'run-started', 'busy-one', 'busy-many', 'needs-you', 'needs-question', 'needs-site', 'offline', 'replaced'];
const width = Number(process.argv.find(arg => arg.startsWith('--width='))?.slice('--width='.length) ?? 400);
const requested = process.argv.slice(2).filter(arg => !arg.startsWith('--'));
const names = requested.length ? requested : all;
const out = join(here, 'shots');
mkdirSync(out, { recursive: true });

const server = await createServer({ configFile: join(here, 'vite.config.ts'), logLevel: 'warn', root: here, server: { port: 5180, strictPort: true } });
await server.listen();
const base = server.resolvedUrls.local[0];
const profile = mkdtempSync(join(tmpdir(), 'comma-shot-'));
let failed = false;
try {
  for (const name of names) for (const theme of ['light', 'dark']) {
    const file = join(out, `${name}-${theme}${width === 400 ? '' : `-${width}`}.png`);
    const args = ['--headless=new', '--disable-gpu', `--user-data-dir=${profile}`, `--screenshot=${file}`, `--window-size=${width},900`, '--hide-scrollbars', '--force-device-scale-factor=2',
      `--blink-settings=preferredColorScheme=${theme === 'dark' ? 0 : 1}`, '--virtual-time-budget=4000', `${base}?scenario=${name}&theme=${theme}&width=${width}`];
    // Async on purpose: a blocking spawn would also freeze the dev server in this process.
    const stderr = await new Promise(done => {
      let log = '';
      const child = spawn(exe, args);
      child.stderr.on('data', chunk => { log += chunk; });
      child.on('exit', () => done(log));
      setTimeout(() => child.kill(), 60_000).unref();
    });
    const ok = existsSync(file);
    if (!ok) failed = true;
    console.log(`${ok ? 'ok  ' : 'FAIL'} ${file}${ok ? '' : `\n${stderr}`}`);
  }
} finally {
  await server.close();
  rmSync(profile, { recursive: true, force: true });
}
process.exit(failed ? 1 : 0);
