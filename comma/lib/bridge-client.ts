import { BridgeRequestSchema } from '@asterick/shared';
import { browser } from 'wxt/browser';
import { refreshAttention } from './attention';
import { publishBridge as publish } from './bridge-state';
import { setProgressSink } from './gemini-progress';
import { executeTool } from './tools';

let socket: WebSocket | null = null;
let retry = 1000;
let retryTimer: ReturnType<typeof setTimeout> | null = null;
let pingTimer: ReturnType<typeof setInterval> | null = null;

/**
 * Runs in the background service worker: connects to the local API on browser start and
 * keeps reconnecting. MV3 keeps a service worker alive while its WebSocket exchanges a
 * message at least every 30 s, so we ping every 20 s.
 */
export function ensureBridge() {
  if (socket && (socket.readyState === WebSocket.OPEN || socket.readyState === WebSocket.CONNECTING)) return;
  // A reconnect asked for now (the panel's Retry) must not wait for the back-off.
  if (retryTimer) { clearTimeout(retryTimer); retryTimer = null; }
  void publish('connecting');
  const ws = new WebSocket('ws://127.0.0.1:8787/v1/bridge');
  socket = ws;
  ws.onopen = () => {
    retry = 1000;
    ws.send(JSON.stringify({ kind: 'hello', client: 'comma-extension', version: browser.runtime.getManifest().version }));
    void publish('connected');
    // A running gemini_web request reports its stages over the same socket while it is open.
    setProgressSink(message => { if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(message)); });
    if (pingTimer) clearInterval(pingTimer);
    pingTimer = setInterval(() => { if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ kind: 'ping' })); }, 20_000);
  };
  ws.onmessage = async event => {
    let parsed;
    try { parsed = BridgeRequestSchema.safeParse(JSON.parse(String(event.data))); } catch { return; }
    if (!parsed.success) return;
    void refreshAttention().catch(() => undefined);
    const response = await executeTool(parsed.data);
    if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(response));
  };
  ws.onclose = event => {
    if (pingTimer) { clearInterval(pingTimer); pingTimer = null; }
    if (socket === ws) { socket = null; setProgressSink(null); }
    const replaced = event.code === 4001;
    void publish(replaced ? 'replaced' : 'offline');
    // Replaced by another browser: back off 5 min instead of stealing the connection back.
    retryTimer = setTimeout(ensureBridge, replaced ? 300_000 : retry);
    if (!replaced) retry = Math.min(retry * 2, 30_000);
  };
  ws.onerror = () => ws.close();
}
