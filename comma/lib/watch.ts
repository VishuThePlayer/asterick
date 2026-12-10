import { browser } from 'wxt/browser';

/** Call `listener` whenever any of these storage keys changes (local or session). Returns the way to stop. */
export function watchStorage(keys: string[], listener: () => void): () => void {
  const handler = (changes: Record<string, unknown>) => { if (keys.some(key => key in changes)) listener(); };
  browser.storage.onChanged.addListener(handler);
  return () => browser.storage.onChanged.removeListener(handler);
}
