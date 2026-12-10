import { browser } from 'wxt/browser';

/** Kept separate from bridge-client so the side panel does not bundle WebSocket/tool code or Zod. */
export type BridgeState = 'connecting' | 'connected' | 'offline' | 'replaced';
export type BridgeStatus = { state: BridgeState; /** When it entered this state (ms). */ since: number };
export const BRIDGE_KEY = 'applyerBridge';

const initial = (): BridgeStatus => ({ state: 'connecting', since: Date.now() });

/** The connection state lives in storage.session so the side panel can read it without pulling background dependencies. */
export async function publishBridge(state: BridgeState) {
  if ((await readBridge()).state === state) return;
  await browser.storage.session.set({ [BRIDGE_KEY]: { state, since: Date.now() } satisfies BridgeStatus });
}

export async function readBridge(): Promise<BridgeStatus> {
  return ((await browser.storage.session.get(BRIDGE_KEY))[BRIDGE_KEY] ?? initial()) as BridgeStatus;
}
