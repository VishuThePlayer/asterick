import { browser } from 'wxt/browser';
import { defineBackground } from 'wxt/utils/define-background';
import { ensureBridge } from '../lib/bridge-client';

/**
 * The agent bridge lives here so it auto-connects whenever the browser runs — no need to
 * keep the side panel open. An alarm re-wakes the worker every minute to reconnect if the
 * API was down (e.g. you started `pnpm dev` after opening the browser).
 */
export default defineBackground(() => {
  void browser.sidePanel?.setPanelBehavior({ openPanelOnActionClick: true }).catch(() => undefined);
  ensureBridge();
  browser.runtime.onStartup.addListener(() => ensureBridge());
  browser.runtime.onInstalled.addListener(() => ensureBridge());
  void browser.alarms.create('applyer-bridge', { periodInMinutes: 1 });
  browser.alarms.onAlarm.addListener(alarm => { if (alarm.name === 'applyer-bridge') ensureBridge(); });
  // The side panel can ask for an immediate reconnect.
  browser.runtime.onMessage.addListener((message: unknown) => {
    if ((message as { type?: string })?.type === 'BRIDGE_RECONNECT') ensureBridge();
  });
});
