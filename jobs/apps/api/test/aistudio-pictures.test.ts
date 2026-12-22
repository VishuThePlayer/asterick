// AI Studio pictures through the bridge (docs/design/aistudio-swap-plan.md 3, phase 3): the picture fields of
// /v1/aistudio/chat, the pictures saved under DATA_DIR/aistudio/<client>/ and served by /v1/comma/aistudio-files, a
// picture Comma took through its Download moved out of Downloads, the input pictures, 20 MB, and the picture caps.
// DATA_DIR is a fresh folder: the app is imported after it is set.
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';

const dataDir = await mkdtemp(join(tmpdir(), 'asterick-aistudio-pictures-'));
process.env.ASTERICK_DATA_DIR = dataDir;
const { createApp } = await import('../src/app.js');
const { aistudioShape, moveDownload } = await import('../src/aistudio.js');
const { MAX_IMAGE_BYTES, resolveImages } = await import('../src/gemini-web.js');
const { RunManager } = await import('../src/runs.js');
const { Services } = await import('../src/services.js');
const { SettingsStore } = await import('../src/settings.js');
const { JsonStore } = await import('../src/store.js');
const { CredentialVault } = await import('../src/vault.js');
type Bridge = import('../src/bridge.js').ExtensionBridge;

type Call = { runId: string; tool: string; args: Record<string, unknown> };
type Output = { text: string; isError?: boolean; images?: string[] };
/** A PNG header of this size, padded: enough for anyone who reads its size. */
const png = (width = 1024, height = 1024, length = 2_000) => { const bytes = Buffer.alloc(length); Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(bytes); bytes.writeUInt32BE(width, 16); bytes.writeUInt32BE(height, 20); return bytes; };
const dataUrl = (bytes: Buffer) => `data:image/png;base64,${bytes.toString('base64')}`;

function setup(answer: (call: Call) => Output = () => ({ text: JSON.stringify({ text: '', picture: { via: 'fetch', width: 1024, height: 1024 } }) })) {
  const calls: Call[] = [];
  const bridge = { connected: true, call: async (runId: string, tool: string, args: Record<string, unknown>) => { const call = { runId, tool, args }; calls.push(call); return tool === 'aistudio_chat' ? answer(call) : { text: '{}' }; } } as unknown as Bridge;
  const app = createApp(new Services(new JsonStore(join(dataDir, 'store.json')), new SettingsStore(dataDir, {}), new CredentialVault(dataDir), bridge, new RunManager(), () => undefined));
  const chat = async (body: Record<string, unknown>) => { const reply = await app.request('/v1/aistudio/chat', { method: 'POST', headers: { 'content-type': 'application/json', 'x-asterick': '1' }, body: JSON.stringify(body) }); return { status: reply.status, body: await reply.json() as { ok: boolean; result?: Record<string, unknown>; error?: { code: string; message: string } } }; };
  return { app, calls, chat };
}
let ids = 0;
const picture = (extra: Record<string, unknown> = {}) => ({ client: 'asterick', request_id: `pic-${(ids += 1)}`, prompt: 'A paper fox sticker', mode: 'image', model: 'gemini-nano-banana-3', aspect_ratio: '16:9', resolution: '1K', background: 'transparent', ...extra });

describe('the picture fields of /v1/aistudio/chat', () => {
  it('reach Comma for mode image; on a text request they are refused before anything is sent', async () => {
    const { calls, chat } = setup();
    expect((await chat(picture())).status).toBe(200);
    expect(calls[0]!.args).toMatchObject({ mode: 'image', model: 'gemini-nano-banana-3', aspect_ratio: '16:9', resolution: '1K', background: 'transparent' });
    expect(calls[0]!.args).not.toHaveProperty('images');
    for (const extra of [{ mode: 'text' }, { mode: undefined }]) {
      const refused = await chat(picture(extra));
      expect(refused.status).toBe(400);
      expect(refused.body.error!.message).toMatch(/for mode "image" only/);
    }
    expect((await chat(picture({ schema: { type: 'object' } }))).status).toBe(400);
    expect((await chat(picture({ conversation: 'c1' }))).status).toBe(400);
    expect(calls).toHaveLength(1);
  });
  it('input pictures become files under aistudio/<client>/in/ that Comma attaches; 20 MB is the bound (raised from 10)', async () => {
    const { calls, chat } = setup();
    await chat(picture({ images: [dataUrl(png())] }));
    const [path] = calls[0]!.args.images as string[];
    expect(dirname(path!)).toBe(join(dataDir, 'aistudio', 'asterick', 'in'));
    expect((await readFile(path!)).length).toBe(2_000);
    expect(MAX_IMAGE_BYTES).toBe(20 * 1024 * 1024);
    const [big] = await resolveImages('asterick', [dataUrl(png(2048, 2048, 11 * 1024 * 1024))], dataDir, fetch, 'aistudio');
    expect(big).toContain(join('aistudio', 'asterick', 'in'));
    await expect(resolveImages('asterick', [dataUrl(Buffer.alloc(MAX_IMAGE_BYTES + 1))], dataDir)).rejects.toThrow(/20 MB/);
  });
  it('a text request may carry input pictures for the model to read (the vision fallback); they reach Comma as files', async () => {
    const { calls, chat } = setup();
    const read = await chat({ client: 'asterick', request_id: `see-${(ids += 1)}`, prompt: 'Describe this picture', mode: 'text', model: 'gemini-4-neon', images: [dataUrl(png())] });
    expect(read.status).toBe(200);
    expect(calls[0]!.args).toMatchObject({ mode: 'text' });
    const [path] = calls[0]!.args.images as string[];
    expect(dirname(path!)).toBe(join(dataDir, 'aistudio', 'asterick', 'in'));
  });
});

describe('pictures saved and served', () => {
  it('a picture read in the page is saved under aistudio/<client>/ and served by /v1/comma/aistudio-files', async () => {
    const bytes = png(1376, 768);
    const { app, chat } = setup(() => ({ text: JSON.stringify({ text: '', picture: { via: 'fetch', width: 1376, height: 768 }, downloads: [] }), images: [dataUrl(bytes)] }));
    const reply = await chat(picture());
    expect(reply.body.ok).toBe(true);
    const [path] = reply.body.result!.images as string[];
    expect(dirname(path!)).toBe(join(dataDir, 'aistudio', 'asterick'));
    expect(reply.body.result).not.toHaveProperty('downloads');
    const served = await app.request(`/v1/comma/aistudio-files/asterick/${basename(path!)}`);
    expect(served.status).toBe(200);
    expect(served.headers.get('content-type')).toBe('image/png');
    expect(Buffer.from(await served.arrayBuffer()).equals(bytes)).toBe(true);
    // The same safety as gemini-files: plain names in the client's own folder, picture types only.
    for (const bad of ['..%5C..%5Cstore.json', 'store.json', `${basename(path!)}.txt`]) expect((await app.request(`/v1/comma/aistudio-files/asterick/${bad}`)).status, bad).toBe(404);
    expect((await app.request(`/v1/comma/aistudio-files/..%2Fasterick/${basename(path!)}`)).status).toBe(404);
    expect((await app.request(`/v1/comma/aistudio-files/relay/${basename(path!)}`)).status).toBe(404);
    expect((await app.request(`/v1/comma/gemini-files/asterick/${basename(path!)}`)).status).toBe(404);
  });

  it('a picture Comma downloaded is moved out of Downloads into aistudio/<client>/; anything outside Downloads is refused, untouched', async () => {
    const downloads = await mkdtemp(join(tmpdir(), 'asterick-downloads-'));
    process.env.ASTERICK_AISTUDIO_DOWNLOADS_DIR = downloads;
    try {
      const file = join(downloads, 'image (1).png');
      await writeFile(file, png(1024, 1024));
      const { chat } = setup(() => ({ text: JSON.stringify({ text: '', picture: { via: 'download', width: 0, height: 0, preview: [512, 512] }, downloads: [file] }) }));
      const reply = await chat(picture());
      expect(reply.body.ok).toBe(true);
      const [moved] = reply.body.result!.images as string[];
      expect(dirname(moved!)).toBe(join(dataDir, 'aistudio', 'asterick'));
      expect(moved).toMatch(/-download\.png$/);
      expect(existsSync(file)).toBe(false);
      expect(reply.body.result).not.toHaveProperty('downloads');
      // A path outside Downloads (or not a picture) is never moved: the request is image_unreadable.
      const outside = join(dataDir, 'elsewhere.png');
      await writeFile(outside, png());
      const notes = join(downloads, 'notes.txt');
      await writeFile(notes, 'hello');
      const refused = await setup(() => ({ text: JSON.stringify({ text: '', downloads: [outside, notes] }) })).chat(picture());
      expect(refused.body).toMatchObject({ ok: false, error: { code: 'image_unreadable' } });
      expect(refused.body.error!.message).toMatch(/not in the Downloads folder.*not a picture file/);
      expect(existsSync(outside) && existsSync(notes)).toBe(true);
    } finally { delete process.env.ASTERICK_AISTUDIO_DOWNLOADS_DIR; }
  });

  it('moveDownload and aistudioShape keep pictures read in the page next to a moved one, and bound the size', async () => {
    const downloads = await mkdtemp(join(tmpdir(), 'asterick-downloads-'));
    const other = await mkdtemp(join(tmpdir(), 'asterick-out-'));
    await mkdir(join(downloads, 'sub'), { recursive: true });
    const inside = join(downloads, 'sub', 'a.webp');
    await writeFile(inside, png());
    const shaped = await aistudioShape('relay', { text: JSON.stringify({ text: 'hi', downloads: [inside] }), images: [dataUrl(png())] }, other, downloads);
    expect(shaped.ok).toBe(true);
    expect((shaped.result!.images as string[]).map(path => dirname(path))).toEqual([join(other, 'aistudio', 'relay'), join(other, 'aistudio', 'relay')]);
    const huge = join(downloads, 'huge.png');
    await writeFile(huge, Buffer.alloc(MAX_IMAGE_BYTES + 1));
    await expect(moveDownload('relay', huge, other, downloads)).rejects.toThrow(/at most 20 MB/);
    await expect(moveDownload('relay', 'image.png', other, downloads)).rejects.toThrow(/not a picture file/);
    // A text answer with no downloads passes through as it was.
    const plain = await aistudioShape('relay', { text: JSON.stringify({ text: 'hi' }) }, other, downloads);
    expect(plain).toEqual({ ok: true, result: { text: 'hi', images: [] } });
  });
});

describe('the picture caps (2.9: 10 an hour, 40 a day, counted per family)', () => {
  beforeAll(() => { delete process.env.ASTERICK_AISTUDIO_IMAGE_HOURLY_CAP; });
  it('stop the eleventh picture of the hour with their own words, while text requests run on', async () => {
    const { app, calls, chat } = setup();
    for (let index = 0; index < 10; index += 1) expect((await chat(picture())).body.ok, `picture ${index + 1}`).toBe(true);
    const stopped = await chat(picture());
    expect(stopped.body).toMatchObject({ ok: false, error: { code: 'hourly_cap', message: 'Hourly cap of 10 AI Studio pictures reached.' } });
    expect(calls.filter(call => call.args.mode === 'image')).toHaveLength(10);
    expect((await chat({ client: 'asterick', request_id: `txt-${(ids += 1)}`, prompt: 'hi', model: 'gemini-3.5-flash-lite' })).body.ok).toBe(true);
    const status = await (await app.request('/v1/comma/aistudio-status')).json() as { caps: Record<string, { hour: number; hourly_cap: number; daily_cap: number }> };
    expect(status.caps.image).toMatchObject({ hour: 10, hourly_cap: 10, daily_cap: 40 });
    expect(status.caps.all!.hour).toBe(11);
  });
});
