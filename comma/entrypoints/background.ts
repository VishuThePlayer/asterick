import { browser } from 'wxt/browser';
import { defineBackground } from 'wxt/utils/define-background';
import { resetLive } from '../lib/activity';
import { refreshAttention, watchRequests } from '../lib/attention';
import { ensureBridge } from '../lib/bridge-client';
import { listAllowedSites } from '../lib/allowed-sites';
import { syncAutoDownloads } from '../lib/downloads';
import { CAPTCHA_ALARM, geminiCaptchaTick, geminiResumeWatch, sweepCommaGroup } from '../lib/gemini-web';
import { CAPTCHA_ALARM as AISTUDIO_CAPTCHA_ALARM, aistudioCaptchaTick, aistudioResumeWatch } from '../lib/aistudio-web';
import { enableTabCleanup, forgetMadeIds, restoreActivity } from '../lib/agent-tabs';
import { peek } from '../lib/tools';

/**
 * The agent bridge lives here so it auto-connects whenever the browser runs — no need to
 * keep the side panel open. An alarm re-wakes the worker every minute to reconnect if the
 * API was down (e.g. you started `pnpm dev` after opening the browser).
 */
export default defineBackground(() => {
  void browser.sidePanel?.setPanelBehavior({ openPanelOnActionClick: true }).catch(() => undefined);
  void resetLive();
  watchRequests();
  ensureBridge();
  // Edge may stop an idle worker: each start is logged, and who called when is read back before the first sweep.
  console.info(`[comma] service worker started ${new Date().toISOString()}`);
  void restoreActivity();
  // Only this worker closes tabs; tabs the registry forgot are adopted or closed on start and every minute.
  enableTabCleanup();
  // A moment later, so a browser start has cleared yesterday's tab ids first.
  setTimeout(() => void sweepCommaGroup().catch(() => undefined), 5_000);
  browser.runtime.onStartup.addListener(() => { ensureBridge(); void forgetMadeIds().catch(() => undefined); });
  browser.runtime.onInstalled.addListener(() => ensureBridge());
  void browser.alarms.create('comma-bridge', { periodInMinutes: 1 });
  // A CAPTCHA pause survives a restart of this worker: keep watching for it to end, only reading the page.
  void geminiResumeWatch().catch(() => undefined);
  void aistudioResumeWatch().catch(() => undefined);
  browser.alarms.onAlarm.addListener(alarm => {
    if (alarm.name === CAPTCHA_ALARM) void geminiCaptchaTick().catch(() => undefined);
    if (alarm.name === AISTUDIO_CAPTCHA_ALARM) void aistudioCaptchaTick().catch(() => undefined);
    if (alarm.name !== 'comma-bridge') return;
    ensureBridge();
    void refreshAttention().catch(() => undefined);
    void sweepCommaGroup().catch(() => undefined);
    // A site whose time ran out loses its automatic-downloads permission too.
    void listAllowedSites().then(sites => syncAutoDownloads(browser.storage.local, Object.keys(sites))).catch(() => undefined);
  });
  // The side panel can ask for an immediate reconnect, or for a look at an owner's tab.
  browser.runtime.onMessage.addListener((message: unknown, _sender, respond: (answer: unknown) => void) => {
    const { type, owner } = (message ?? {}) as { type?: string; owner?: string };
    if (type === 'BRIDGE_RECONNECT') ensureBridge();
    if (type === 'COMMA_PEEK' && owner) { void peek(owner).then(respond); return true; }
    return false;
  });
});
