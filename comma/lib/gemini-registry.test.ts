// The registry of chats Comma made: only its own chats are ever deleted, a failed delete is never forgotten, and the
// owner's three test chats are adopted once.
import { describe, expect, it } from 'vitest';
import {
  ADOPT_ONCE, adoptKnown, afterDeleted, afterDeleteFailed, cleanupSummary, deletable, deleteDrift, DELETE_RETRY_MS, dueFor, KEPT_MAX, KEPT_MS, keepChat, LIVE_STALE_MS, markDone, migrateV1, noteLive,
  parseRegistry, probeHashOf, probeMatches, requeue, tidy, TOMBSTONE_MS, type Registry,
} from './gemini-registry';

const now = Date.UTC(2026, 11, 14, 12);
const url = (user: number, id: string) => `https://gemini.google.com/u/${user}/app/${id}`;
const live = (id: string, owner = 'lane0', at = now): Registry => noteLive({}, { id, user: 1, owner, requestId: 'r', probeHash: probeHashOf('Say hello') }, at);

describe('what may be deleted', () => {
  it('only a done chat whose time has come; never a live, kept, failed or unknown one', () => {
    let registry = live('a');
    expect(deletable(registry.a, now)).toBe(false);
    registry = markDone(registry, 'a', now);
    expect(deletable(registry.a, now)).toBe(true);
    expect(deletable(keepChat(registry, 'a', 'canvas', now).a, now)).toBe(false);
    expect(deletable(undefined, now)).toBe(false);
  });
  it('a lane deletes its own chats and the adopted ones, never another lane\'s', () => {
    let registry = markDone(live('mine', 'lane0'), 'mine', now);
    registry = markDone({ ...registry, ...live('theirs', 'lane1') }, 'theirs', now);
    registry = adoptKnown(registry, ['adopted'], 1, now);
    expect(dueFor(registry, 'lane0', now).map(record => record.id).sort()).toEqual(['adopted', 'mine']);
  });
});

describe('a delete that fails', () => {
  it('is tried again after 1 min, 10 min and 1 h, then kept on the owner\'s list; it is never dropped', () => {
    let registry = markDone(live('a'), 'a', now);
    let at = now;
    for (const wait of DELETE_RETRY_MS) {
      registry = afterDeleteFailed(registry, 'a', 'entry', at);
      expect(registry.a).toMatchObject({ state: 'done', nextDeleteAt: at + wait });
      at += wait;
    }
    registry = afterDeleteFailed(registry, 'a', 'entry', at);
    expect(registry.a?.state).toBe('delete_failed');
    expect(deletable(registry.a, at + 10 * 86_400_000)).toBe(false);
    registry = tidy(registry, at + 30 * 86_400_000);
    expect(cleanupSummary(registry, url).kept).toEqual([]);
    expect(cleanupSummary(registry, url).failed).toEqual([expect.objectContaining({ id: 'a', url: url(1, 'a'), step: 'entry' })]);
  });
  it('a suspect check (wrong page, wrong first prompt) is not retried: it goes straight to the list', () => {
    const registry = afterDeleteFailed(markDone(live('a'), 'a', now), 'a', 'probe', now, true);
    expect(registry.a).toMatchObject({ state: 'delete_failed', reason: 'suspect' });
  });
  it('the owner can put a failed one back on the delete list', () => {
    const failed = afterDeleteFailed(markDone(live('a'), 'a', now), 'a', 'probe', now, true);
    expect(deletable(requeue(failed, 'a', now).a, now)).toBe(true);
  });
  it('three chats in a row failing at one step is drift', () => {
    let registry: Registry = {};
    for (const [n, id] of ['a', 'b', 'c'].entries()) registry = afterDeleteFailed(markDone({ ...registry, ...live(id) }, id, now), id, 'dialog', now + n);
    expect(deleteDrift(registry)).toBe('dialog');
    registry = afterDeleteFailed(markDone({ ...registry, ...live('d') }, 'd', now), 'd', 'entry', now + 10);
    expect(deleteDrift(registry)).toBe('');
  });
});

describe('housekeeping', () => {
  it('a deleted chat is a tombstone for a day', () => {
    const registry = afterDeleted(markDone(live('a'), 'a', now), 'a', now);
    expect(tidy(registry, now + TOMBSTONE_MS - 1).a?.state).toBe('deleted');
    expect(tidy(registry, now + TOMBSTONE_MS).a).toBeUndefined();
  });
  it('at most 20 kept chats for a week; the oldest and the expired go back to be deleted', () => {
    let registry: Registry = {};
    for (let n = 0; n < KEPT_MAX + 1; n += 1) { const id = `k${n}`; registry = keepChat({ ...registry, ...live(id, 'lane0', now + n) }, id, 'canvas', now + n); }
    expect(registry.k0?.state).toBe('done');
    expect(Object.values(registry).filter(record => record.state === 'kept')).toHaveLength(KEPT_MAX);
    expect(tidy(registry, now + KEPT_MS + 100).k5?.state).toBe('done');
  });
  it('a live chat whose request died with the worker becomes due', () => {
    expect(tidy(live('a'), now + LIVE_STALE_MS).a?.state).toBe('done');
  });
  it('migrates the two old lists', () => {
    const registry = migrateV1([{ id: 'm', owner: 'lane0', user: 1 }], [{ id: 'k', owner: 'lane1', user: 1, at: now, reason: 'image' }], now);
    expect(registry.m).toMatchObject({ state: 'done', reason: 'migrated', probeHash: '' });
    expect(registry.k).toMatchObject({ state: 'kept', reason: 'image' });
  });
  it('adopts the three test chats once, as due, without touching one already known', () => {
    expect(ADOPT_ONCE).toEqual(['7a8ec42e80e769d7', 'c527763fcd93c53b', 'a1bfa05a15fb9dae']);
    const known = keepChat(live('7a8ec42e80e769d7'), '7a8ec42e80e769d7', 'caller', now);
    const registry = adoptKnown(known, ADOPT_ONCE, 1, now);
    expect(registry['7a8ec42e80e769d7']?.state).toBe('kept');
    expect(registry.c527763fcd93c53b).toMatchObject({ state: 'done', owner: '', reason: 'adopted', probeHash: '' });
  });
  it('bad stored data is treated as empty for deleting', () => {
    expect(parseRegistry([1, 2])).toEqual({ registry: {}, corrupt: true });
    expect(parseRegistry({ a: { id: 'b' } }).corrupt).toBe(true);
    expect(parseRegistry(undefined)).toEqual({ registry: {}, corrupt: false });
    expect(parseRegistry(live('a')).registry.a?.state).toBe('live');
  });
  it('the probe hash tells first prompts apart without storing them', () => {
    expect(probeHashOf('Say   hello there')).toBe(probeHashOf('say hello there'));
    expect(probeHashOf('Say hello')).not.toBe(probeHashOf('Something else'));
  });
  it('a first turn matches the typed prompt behind a "You said" label or a chip, never a different prompt', () => {
    const hash = probeHashOf('Make a small HTML page that says hello');
    expect(probeMatches('Make a small HTML page that says hello', hash)).toBe(true);
    expect(probeMatches('You said Make a small   HTML page that says hello', hash)).toBe(true);
    expect(probeMatches('You said: make a small html page that says hello', hash)).toBe(true);
    expect(probeMatches('Canvas image.png Make a small HTML page that says hello', hash)).toBe(true);
    expect(probeMatches('Make a small HTML page that says goodbye', probeHashOf('Make a small HTML page that says goodbye, please'))).toBe(true);
    expect(probeMatches('Something he typed himself', hash)).toBe(false);
    expect(probeMatches(`${'x'.repeat(200)} Make a small HTML page that says hello`, hash)).toBe(false);
    expect(probeMatches('', hash)).toBe(false);
    expect(probeMatches('anything', '')).toBe(true);
  });
});
