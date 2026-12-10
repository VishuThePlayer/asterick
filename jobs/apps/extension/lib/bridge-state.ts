import { browser } from 'wxt/browser';

/** Kept separate from bridge-client so the side panel does not bundle WebSocket/tool code or Zod. */
export type BridgeState = 'connecting' | 'connected' | 'offline';
const STATE_KEY = 'applyerBridge';

/** Bridge status and recent activity live in storage.session so the side panel can read them without pulling background dependencies. */
export async function publishBridge(patch: { state?: BridgeState; activity?: string }) {
  const current = ((await browser.storage.session.get(STATE_KEY))[STATE_KEY] ?? { state: 'connecting', activity: [] }) as { state: BridgeState; activity: string[] };
  if (patch.state) current.state = patch.state;
  if (patch.activity) current.activity = [`${new Date().toLocaleTimeString()} ${patch.activity}`, ...current.activity].slice(0, 40);
  await browser.storage.session.set({ [STATE_KEY]: current });
}

export async function readBridge(): Promise<{ state: BridgeState; activity: string[] }> {
  return ((await browser.storage.session.get(STATE_KEY))[STATE_KEY] ?? { state: 'connecting', activity: [] }) as { state: BridgeState; activity: string[] };
}

export function onBridgeChange(listener: (value: { state: BridgeState; activity: string[] }) => void): () => void {
  const handler = (changes: Record<string, { newValue?: unknown }>, area: string) => {
    if (area === 'session' && changes[STATE_KEY]?.newValue) listener(changes[STATE_KEY].newValue as { state: BridgeState; activity: string[] });
  };
  browser.storage.onChanged.addListener(handler);
  return () => browser.storage.onChanged.removeListener(handler);
}
