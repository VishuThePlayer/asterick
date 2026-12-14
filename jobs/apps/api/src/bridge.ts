import { randomUUID } from 'node:crypto';
import { BridgePartialSchema, BridgeProgressSchema, BridgeResponseSchema, type BrowserToolName } from '@asterick/shared';
import { ProgressBoard } from './gemini-web.js';
import type { ToolOutput } from '@asterick/ai';

type Socket = { send(data: string): void; close(code?: number, reason?: string): void };
type Pending = { resolve: (value: ToolOutput) => void; timer: ReturnType<typeof setTimeout> };

/**
 * WebSocket hub between the server-side agent and the Chrome extension (side panel).
 * The agent calls bridge.call('click', {...}); the extension executes it in the user's
 * real browser and answers with {kind:'result', id, ok, text, image?}.
 */
export class ExtensionBridge {
  private socket: Socket | null = null;
  private pending = new Map<string, Pending>();
  /** Run titles, sent along so the extension can label each run's tab. */
  private runTitles = new Map<string, string>();
  clientInfo: { client: string; version: string; connectedAt: string } | null = null;
  /** The stages Comma reports for running gemini_web requests. */
  readonly progress = new ProgressBoard();

  get connected() { return this.socket !== null; }

  setRunTitle(runId: string, title: string) { this.runTitles.set(runId, title.slice(0, 80)); }

  attach(socket: Socket, info: { client: string; version: string }) {
    // Newest browser wins; tell the old one it was replaced (4001) so it backs off instead of fighting.
    if (this.socket && this.socket !== socket) {
      const old = this.socket;
      this.socket = null;
      for (const [id, item] of this.pending) { clearTimeout(item.timer); item.resolve({ text: 'The browser connection was replaced by another browser.', isError: true }); this.pending.delete(id); }
      old.close(4001, 'replaced');
    }
    this.socket = socket;
    this.clientInfo = { ...info, connectedAt: new Date().toISOString() };
  }

  detach(socket: Socket) {
    if (this.socket !== socket) return;
    this.socket = null;
    this.clientInfo = null;
    for (const [id, item] of this.pending) { clearTimeout(item.timer); item.resolve({ text: 'Extension disconnected.', isError: true }); this.pending.delete(id); }
  }

  handleMessage(raw: string) {
    let json: unknown;
    try { json = JSON.parse(raw); } catch { return; }
    const progress = BridgeProgressSchema.safeParse(json);
    if (progress.success) { const { kind: _kind, ...value } = progress.data; this.progress.set(value); return; }
    const partial = BridgePartialSchema.safeParse(json);
    if (partial.success) {
      const part = partial.data;
      if ('text' in part) this.progress.partial(part.request_id, part.seq, part.text);
      else this.progress.suffix(part.request_id, part.seq, part.at, part.add, part.reset === true);
      return;
    }
    const parsed = BridgeResponseSchema.safeParse(json);
    if (!parsed.success) return;
    const item = this.pending.get(parsed.data.id);
    if (!item) return;
    clearTimeout(item.timer);
    this.pending.delete(parsed.data.id);
    item.resolve({ text: parsed.data.text, ...(parsed.data.image ? { image: parsed.data.image } : {}), ...(parsed.data.images ? { images: parsed.data.images } : {}), ...(parsed.data.ok ? {} : { isError: true }) });
  }

  call(runId: string, tool: BrowserToolName, args: Record<string, unknown>, timeoutMs = 45_000): Promise<ToolOutput> {
    if (!this.socket) return Promise.resolve({ text: 'Comma is not connected (comma_offline). Open Edge (the Comma side panel), then Retry.', isError: true });
    const id = randomUUID();
    return new Promise(resolve => {
      const timer = setTimeout(() => { this.pending.delete(id); resolve({ text: `Browser tool "${tool}" timed out after ${timeoutMs / 1000}s.`, isError: true }); }, timeoutMs);
      this.pending.set(id, { resolve, timer });
      this.socket?.send(JSON.stringify({ kind: 'tool', id, runId, ...(this.runTitles.has(runId) ? { runTitle: this.runTitles.get(runId) } : {}), tool, args }));
    });
  }
}
