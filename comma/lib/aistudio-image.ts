/**
 * The picture half of aistudio_chat (docs/design/aistudio-swap-plan.md 3, phase 3): the image model's Run settings
 * set and read back (Output format, Aspect ratio, Resolution, Background), input pictures through the page's file
 * input (CDP DOM.setFileInputFiles, cdp.ts setInputFiles, as Gemini web), and the picture read in the page with its
 * real size; a preview (or a picture the page would not hand over) is taken through the answer's own Download and
 * watchDownloads. Every page step goes through the driver aistudio-web.ts hands in, so the lane, the bounded page calls
 * and the CDP wrappers stay its own. Imports only site-neutral files and AI Studio's own.
 */
import { aiFetchPictures, aiPictures, type AiActResult, type AiClick, type AiImageSettings, type AiOp, type AiPictures, type AiRadios } from './aistudio-page';
import { downloadedPath, isPreview, matchAspect, matchResolution, resolutionFor, sameSetting, type AiChatArgs } from './aistudio-rules';
import { AISTUDIO_SELECTORS } from './aistudio-selectors';
import { setInputFiles } from './cdp';
import { watchDownloads } from './downloads';
import { SiteError } from './site-rules';
import { sleep, until } from './site-runner';

const SEL = AISTUDIO_SELECTORS;

/** What aistudio-web.ts lends this file for one tab: its page action, its press (script, then a real click), and CDP. */
export type ImageDriver = {
  tabId: number;
  act(op: AiOp): Promise<AiActResult>;
  press(kind: AiClick, name: string | undefined, worked: () => Promise<boolean>, log: string[]): Promise<boolean>;
  escape(): Promise<unknown>;
  inPage<T>(func: (...args: never[]) => T | Promise<T>, args: unknown[], ms?: number): Promise<T | undefined>;
  cdp: { prepare(): Promise<unknown>; click(x: number, y: number): Promise<unknown>; hover(x: number, y: number): Promise<unknown> };
};

/** What the picture settings ended as, as the page shows them ('' for a control the page does not have). */
export type ImageApplied = { aspect: string; aspectNearest: boolean; aspectInPrompt: boolean; resolution: string; resolutionWanted: '1K' | '2K'; background: string; output: string };

const NONE: AiImageSettings = { aspect: null, resolution: null, background: null, output: null };
const settings = async (d: ImageDriver) => (await d.act({ op: 'image-settings' })).image ?? NONE;

/** A radio group (Background, Output format) set to `want` (its data-value or its words) and read back. Says what it shows after. */
async function settleRadio(d: ImageDriver, kind: 'image-background' | 'image-output', tag: string, want: string, read: (now: AiImageSettings) => AiRadios | null, log: string[], notes: string[], quietWhenAbsent: boolean): Promise<string> {
  const now = read(await settings(d));
  if (!now) { if (!quietWhenAbsent) notes.push(`${tag}:absent`); return ''; }
  const holds = (radios: AiRadios | null) => !!radios && (radios.value.toLowerCase() === want.toLowerCase() || radios.label.toLowerCase() === want.toLowerCase());
  if (holds(now)) { log.push(`${tag}:same`); return now.value; }
  if (![...now.values, ...now.labels].some(item => item.toLowerCase() === want.toLowerCase())) { notes.push(`${tag}:unoffered`); return now.value; }
  await d.press(kind, want, async () => holds(read(await settings(d))), log);
  const after = read(await settings(d));
  if (!holds(after)) notes.push(`${tag}:not-applied`);
  return after?.value ?? '';
}

/**
 * A mat-select (Aspect ratio, Resolution): opened, its options read, the one `choose` picks pressed, the list closed,
 * and the shown value read back. Null when the page has no such select.
 */
async function settleSelect(d: ImageDriver, kind: 'image-aspect' | 'image-resolution', tag: 'aspect' | 'resolution', choose: (names: string[]) => { label: string; nearest: boolean } | null, log: string[], notes: string[]): Promise<{ applied: string; nearest: boolean } | null> {
  const shown = async () => (await settings(d))[tag];
  const before = await shown();
  if (before === null) return null;
  const listed = async () => (await d.act({ op: 'select-options' })).ok;
  if (!await d.press(kind, undefined, listed, log)) { notes.push(`${tag}:not-applied`); return { applied: before, nearest: false }; }
  const names = (await d.act({ op: 'select-options' })).names ?? [];
  const pick = choose(names);
  if (!pick) { await d.escape(); notes.push(`${tag}:unmatched`); log.push(`${tag}:options:${names.join('|').slice(0, 120)}`); return { applied: before, nearest: false }; }
  if (sameSetting(before, pick.label)) { log.push(`${tag}:same`); await d.escape(); }
  else await d.press('select-option', pick.label, async () => sameSetting((await shown()) ?? '', pick.label), log);
  if ((await d.act({ op: 'select-options' })).ok) await d.escape();
  const after = (await shown()) ?? '';
  if (!sameSetting(after, pick.label)) notes.push(`${tag}:not-applied`);
  return { applied: after, nearest: pick.nearest };
}

/**
 * The picture settings of plan 3 item 2, each read back: Output format "Images only", the aspect ratio matched to the
 * page's list (the nearest when missing, `aspect:nearest`), the resolution (2K only on Nano Banana 3), the background.
 * A setting the page does not have is noted, never failed: a missing Aspect ratio is asked for in words instead.
 */
export async function settleImage(d: ImageDriver, args: AiChatArgs, log: string[], notes: string[]): Promise<ImageApplied> {
  const output = await settleRadio(d, 'image-output', 'output', 'Images only', now => now.output, log, notes, false);
  const aspect = await settleSelect(d, 'image-aspect', 'aspect', names => matchAspect(args.aspect, names), log, notes);
  if (aspect?.nearest) notes.push('aspect:nearest');
  const aspectInPrompt = !aspect && !!args.aspect;
  if (aspectInPrompt) notes.push('aspect:in-prompt');
  const resolution = resolutionFor(args.resolution, args.model);
  if (resolution.noted) notes.push(resolution.noted);
  const shownResolution = await settleSelect(d, 'image-resolution', 'resolution', names => matchResolution(resolution.want, names), log, notes);
  if (shownResolution?.nearest) notes.push('resolution:nearest');
  if (!shownResolution) notes.push('resolution:absent');
  // Background is Nano Banana 3's (plan 3 item 2): absent elsewhere, which matters only when something else than auto was asked.
  const background = await settleRadio(d, 'image-background', 'background', args.background, now => now.background, log, notes, args.background === 'auto');
  return { aspect: aspect?.applied ?? '', aspectNearest: !!aspect?.nearest, aspectInPrompt, resolution: shownResolution?.applied ?? '', resolutionWanted: resolution.want, background, output };
}

/** How long the page has to show attached files before the send goes on without the sign (`attach:unconfirmed`). */
export const ATTACH_CONFIRM_MS = 15_000;
/**
 * Input pictures (plan 3 item 3) into the prompt box: the page's file input over CDP (no dialog), else the upload
 * button's own file chooser, intercepted. Waits for the page to show them; `upload_failed` (nothing typed) when the
 * page offered no way in.
 */
export async function attachImages(d: ImageDriver, files: string[], log: string[], strict = false): Promise<void> {
  const how = await setInputFiles(d.tabId, files, {
    selectors: SEL['file-input'].map(candidate => candidate.css), prepare: () => d.cdp.prepare(),
    openChooser: async () => { const point = await d.act({ op: 'point', kind: 'upload' }); if (point.ok && point.x !== undefined && point.y !== undefined) await d.cdp.click(point.x, point.y); },
  });
  if (!how) throw new SiteError('upload_failed', 'AI Studio offered no file input or upload dialog. Nothing was typed.', { sent: false });
  log.push(`attach:${how}`);
  const seen = await until(async () => (await d.act({ op: 'attached' })).count ?? 0, count => count >= files.length, ATTACH_CONFIRM_MS, 300);
  if (seen < files.length) {
    log.push('attach:unconfirmed');
    // A text request reads its pictures: sent without them, the model describes a picture it never saw.
    // Stop before anything is typed, so the caller's next step answers instead of a made-up description.
    if (strict) {
      // What the page holds, so the next selector fix is read off the error rather than guessed (tags and counts only, no text).
      const probe = `(() => { const box = document.querySelector('ms-prompt-box, ms-prompt-input-wrapper'); const input = document.querySelector('input[type="file"][data-test-upload-file-input]');
        const tags = box ? [...new Set([...box.querySelectorAll('*')].map(e => e.tagName.toLowerCase()).filter(t => t.startsWith('ms-') || t === 'img'))].join(',') : 'none';
        return 'input files ' + (input ? input.files.length : 'none') + '; composer ' + (box ? box.tagName.toLowerCase() + ' [' + (box.className || '') + '] ' + tags : 'none') + '; gate ' + !!document.querySelector('ms-payment-gate-view'); })()`;
      const seenOnPage = await chrome.debugger.sendCommand({ tabId: d.tabId }, 'Runtime.evaluate', { expression: probe, returnByValue: true })
        .then(out => String((out as { result?: { value?: unknown } }).result?.value ?? ''), () => '');
      throw new SiteError('upload_failed', `AI Studio showed ${seen} of ${files.length} attached picture(s). Nothing was typed.${seenOnPage ? ` (${seenOnPage})` : ''}`, { sent: false });
    }
  }
}

/** The chrome.downloads shape watchDownloads reads (a test hands in its own). */
export type DownloadsApi = Parameters<typeof watchDownloads>[0];
/** How long a picture's Download may take to start, and to finish. */
export const DOWNLOAD_START_MS = 4_000;
export const DOWNLOAD_FINISH_MS = 60_000;

/**
 * The answer's own Download pressed, and the file taken from watchDownloads (the bridge moves it out of Downloads):
 * from script, else a real pointer resting on the picture (a Download that shows on hover) and a real click.
 */
async function downloadPicture(d: ImageDriver, log: string[], api?: DownloadsApi): Promise<{ path: string; reason: string }> {
  const watch = watchDownloads(api);
  try {
    let report = '';
    let via = 'script';
    const clicked = await d.act({ op: 'click', kind: 'picture-download' });
    if (clicked.ok) report = await watch.report(DOWNLOAD_START_MS, DOWNLOAD_FINISH_MS);
    if (!report) {
      via = 'cdp';
      const over = await d.act({ op: 'picture-point' });
      if (over.ok && over.x !== undefined && over.y !== undefined) { await d.cdp.prepare(); await d.cdp.hover(over.x, over.y); await sleep(400); }
      const point = await d.act({ op: 'point', kind: 'picture-download' });
      if (point.ok && point.x !== undefined && point.y !== undefined) { await d.cdp.prepare(); await d.cdp.click(point.x, point.y); report = await watch.report(DOWNLOAD_START_MS, DOWNLOAD_FINISH_MS, true); }
      else if (!clicked.ok) { log.push('picture-download:absent'); return { path: '', reason: 'the answer has no Download button Comma knows' }; }
    }
    const path = downloadedPath(report);
    log.push(`picture-download:${path ? via : 'failed'}`);
    return { path, reason: path ? '' : (report.split('\n')[0] || 'No download started.').replace(/\.$/, '').toLowerCase() };
  } finally { watch.stop(); }
}

/** The picture of one run: read in the page (`fetch`) or through its Download (`download`, a file the bridge moves), with its size. */
export type PictureRead =
  | { ok: true; via: 'fetch' | 'download'; images: string[]; downloads: string[]; size: [number, number]; preview: [number, number] | null; count: number; drafts: number }
  | { ok: false; none: boolean; reason: string; count: number };

/**
 * Reads the answer's picture (plan 3 item 5; one picture a run: the answer's last). Its bytes are fetched in the page
 * and its real size checked: the long side at least 1,024 px for 1K, 2,048 for 2K. A smaller one is a preview: then
 * the answer's Download is pressed and the file taken (`picture:download`). The Download is also the second way when
 * the page would not hand the bytes over. A preview whose Download failed is returned all the same (`picture:small`).
 */
export async function readPicture(d: ImageDriver, resolution: '1K' | '2K', log: string[], notes: string[], api?: DownloadsApi): Promise<PictureRead> {
  const found = await d.inPage<AiPictures>(aiPictures, [SEL]);
  const count = found?.srcs.length ?? 0;
  if (!found || !count) return { ok: false, none: true, reason: 'no picture in the answer', count: 0 };
  if (count > 1) log.push(`picture:count:${count}`);
  if (found.drafts) log.push(`picture:drafts:${found.drafts}`);
  const src = found.srcs.at(-1)!;
  const drawn = found.sizes.at(-1) ?? [0, 0];
  const got = await d.inPage<{ images: string[]; sizes: Array<[number, number]>; failed: number; reasons: string[] }>(aiFetchPictures, [[src]], 60_000).catch(() => undefined);
  const read = got?.images.length ? got.images : [];
  const size: [number, number] = read.length && got!.sizes[0] && got!.sizes[0][0] > 0 ? got!.sizes[0] : drawn;
  if (read.length && !isPreview(size, resolution)) { log.push('picture:fetch'); return { ok: true, via: 'fetch', images: read, downloads: [], size, preview: null, count, drafts: found.drafts }; }
  const why = read.length ? `the page shows a preview of ${size[0]}x${size[1]}` : `the in-page read failed (${got?.reasons[0] ?? 'the page did not answer'})`;
  log.push(read.length ? `picture:preview:${size[0]}x${size[1]}` : 'picture:fetch-failed');
  const file = await downloadPicture(d, log, api);
  if (file.path) { notes.push('picture:download'); return { ok: true, via: 'download', images: [], downloads: [file.path], size: [0, 0], preview: read.length ? size : null, count, drafts: found.drafts }; }
  if (read.length) { notes.push('picture:small'); return { ok: true, via: 'fetch', images: read, downloads: [], size, preview: size, count, drafts: found.drafts }; }
  return { ok: false, none: false, reason: `${why}, and the Download did not work (${file.reason})`, count };
}
