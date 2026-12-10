import { serve } from '@hono/node-server';
import { createNodeWebSocket } from '@hono/node-ws';
import { BridgeHelloSchema } from '@applyer/shared';
import { app, services } from './app.js';

const port = Number(process.env.PORT || 8787);

// Extension bridge: the side panel connects here and executes browser tools.
const { injectWebSocket, upgradeWebSocket } = createNodeWebSocket({ app });
app.get('/v1/bridge', upgradeWebSocket(context => {
  const origin = context.req.header('origin') ?? '';
  const trusted = /^(chrome-)?extension:\/\/[a-p]{32}$/.test(origin); // Chrome + Edge
  let handle: { send(data: string): void; close(code?: number, reason?: string): void } | null = null;
  return {
    onOpen: (_event, socket) => {
      if (!trusted) { socket.close(1008, 'untrusted origin'); return; }
      handle = { send: data => socket.send(data), close: (code, reason) => socket.close(code, reason) };
    },
    onMessage: event => {
      if (!handle) return;
      const text = typeof event.data === 'string' ? event.data : '';
      try {
        const hello = BridgeHelloSchema.safeParse(JSON.parse(text));
        if (hello.success) { services.bridge.attach(handle, hello.data); console.log(`[bridge] extension connected (${hello.data.client} ${hello.data.version})`); return; }
      } catch { /* not JSON */ }
      services.bridge.handleMessage(text);
    },
    onClose: () => { if (handle) services.bridge.detach(handle); console.log('[bridge] extension disconnected'); },
  };
}));

const status = await services.router().then(router => router.status()).catch(error => ({ groq: String(error), local: '' }));
console.log(`[applyer] LLM groq=${status.groq} local=${status.local}`);

// Loopback only: this API drives your browser and holds your vault.
// Loopback by default. Docker sets HOST=0.0.0.0 and publishes the port on 127.0.0.1 only.
const host = process.env.HOST ?? '127.0.0.1';
const server = serve({ fetch: app.fetch, port, hostname: host }, info => console.log(`[applyer] API on http://${host}:${info.port}`));
injectWebSocket(server);

// Protect the PC: watch RAM/commit/GPU and stop the local model + agent runs before memory runs out.
services.watchdog.start();
void services.restoreQueue().then(count => { if (count) console.log(`[applyer] restored ${count} queued agent run(s)`); });

// Local model: never started automatically unless the user turned on "start on launch" in Settings.
// Auto-DETECT is always on (the router probes :8080), so a model you start yourself is picked up.
void services.settings.get().then(async settings => {
  if (!settings.llm.local.autoStart) return;
  const { startLocal } = await import('./local-llm.js');
  const { DATA_DIR } = await import('./paths.js');
  await startLocal(settings.llm.local.autoStartPreset, DATA_DIR, need => services.watchdog.canStart(need))
    .then(result => console.log(`[local] auto-started ${result.started}`))
    .catch(error => console.log(`[local] auto-start skipped: ${error instanceof Error ? error.message : String(error)}`));
});

// Keep board data warm: one full scan at startup, then every 40 minutes (TTL is 45).
const warm = () => services.refreshBoards()
  .then(stats => console.log(`[refresh] cached ${stats.postings} postings from ${stats.boards} boards`))
  .catch(error => console.log(`[refresh] failed: ${error instanceof Error ? error.message : String(error)}`));
void services.loadBoardCache().then(count => {
  const age = services.cacheAgeMinutes();
  console.log(`[refresh] loaded ${count} cached boards from disk${age === null ? '' : ` (oldest ${age} min)`}`);
  // APPLYER_WARM_ON_BOOT=0 (Docker default) skips the big scan at start so the health check passes at once.
  if (process.env.APPLYER_NO_WARM === '1') return;
  if (process.env.APPLYER_WARM_ON_BOOT === '0') { setInterval(() => void warm(), 40 * 60_000).unref(); return; }
  if (age === null || age > 40) void warm();
  setInterval(() => void warm(), 40 * 60_000).unref();
});
