import { describe, expect, it } from 'vitest';
import { downloadName, watchDownloads } from './downloads';

type Item = { id: number; filename: string; state: string; fileSize?: number; error?: string };

/** A stand-in for chrome.downloads that a test can start and finish downloads on. */
function fakeApi() {
  const created = new Set<(item: Item) => void>(); const changed = new Set<(delta: { id: number; state?: { current?: string } }) => void>();
  const items = new Map<number, Item>();
  return {
    api: {
      onCreated: { addListener: (fn: (item: Item) => void) => created.add(fn), removeListener: (fn: (item: Item) => void) => created.delete(fn) },
      onChanged: { addListener: (fn: (delta: { id: number; state?: { current?: string } }) => void) => changed.add(fn), removeListener: (fn: (delta: { id: number; state?: { current?: string } }) => void) => changed.delete(fn) },
      search: async ({ id }: { id: number }) => [items.get(id)!],
    },
    begin: (item: Item) => { items.set(item.id, item); created.forEach(fn => fn(item)); },
    end: (id: number, state: string) => { items.get(id)!.state = state; changed.forEach(fn => fn({ id, state: { current: state } })); },
    listeners: () => created.size + changed.size,
  };
}

describe('download reporting', () => {
  it('reports the saved path and size of a download the click started', async () => {
    const fake = fakeApi();
    const watch = watchDownloads(fake.api);
    setTimeout(() => { fake.begin({ id: 7, filename: 'C:\\Users\\me\\Downloads\\invoice.pdf', state: 'in_progress', fileSize: 2048 }); setTimeout(() => fake.end(7, 'complete'), 50); }, 50);
    expect(await watch.report(1_000, 2_000)).toBe('Downloaded C:\\Users\\me\\Downloads\\invoice.pdf (2048 bytes)');
    watch.stop();
    expect(fake.listeners()).toBe(0);
  });

  it('says nothing when no download started, unless one was expected', async () => {
    const watch = watchDownloads(fakeApi().api);
    expect(await watch.report(100, 100)).toBe('');
    expect(await watch.report(100, 100, true)).toBe('No download started.');
  });

  it('reports a download that was cut off', async () => {
    const fake = fakeApi();
    const watch = watchDownloads(fake.api);
    fake.begin({ id: 1, filename: 'C:\\d\\a.zip', state: 'in_progress' });
    fake.end(1, 'interrupted');
    expect(await watch.report(100, 500)).toMatch(/^Download failed .*a\.zip/);
  });

  it('files downloads under comma/<client>/ with a safe name', () => {
    expect(downloadName('https://example.com/files/Report%20Q3.pdf?x=1', 'asterick')).toBe('comma/asterick/Report Q3.pdf');
    expect(downloadName('https://example.com/', 'a/b')).toBe('comma/a_b/download');
  });
});
