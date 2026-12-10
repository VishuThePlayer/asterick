import { browser } from 'wxt/browser';
import { serial } from './serial';

/** The brake. Only the side panel writes it; the background worker checks it before every call. */
export type Control = { pausedAll: boolean; /** owner -> since (ms). */ paused: Record<string, number> };

export const CONTROL_KEY = 'commaControl';
export const PAUSED_TEXT = 'Paused by the user in the Comma panel. Stop and tell the user; do not retry.';

const exclusive = serial();

export async function readControl(): Promise<Control> {
  return ((await browser.storage.local.get(CONTROL_KEY))[CONTROL_KEY] ?? { pausedAll: false, paused: {} }) as Control;
}

export const isPaused = (control: Control, owner: string) => control.pausedAll || owner in control.paused;

const change = (apply: (control: Control) => void) => exclusive(async () => {
  const control = await readControl();
  apply(control);
  await browser.storage.local.set({ [CONTROL_KEY]: control });
});

export const pauseAll = (paused: boolean) => change(control => { control.pausedAll = paused; });
export const pauseOwner = (owner: string) => change(control => { control.paused[owner] = Date.now(); });
export const resumeOwner = (owner: string) => change(control => { delete control.paused[owner]; });
