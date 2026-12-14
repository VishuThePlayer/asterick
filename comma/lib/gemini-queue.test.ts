// The Gemini lanes and their queue, on a hand-moved clock: who runs first, when lane B opens, and every way a lane is
// given back (release, cancel, expiry, force, reset), so a lane can never stay "busy" for ever.
import { describe, expect, it } from 'vitest';
import { AGING_MS, classOf, FORCE_AFTER_MS, GeminiQueue, LANE_B_AFTER_MS, LANE_B_GRACE_MS, MIN_LEFT_MS, QUEUE_LOW_MAX, QUEUE_MAX, QueueError, agedClass, type JobClass, type JobSpec, type Lease } from './gemini-queue';

const setup = (hooks: ConstructorParameters<typeof GeminiQueue>[1] = {}) => {
  const clock = { at: 1_000_000, now: () => clock.at };
  return { clock, queue: new GeminiQueue(clock, { laneBReady: () => true, ...hooks }) };
};
let ids = 0;
const job = (cls: JobClass, extra: Partial<JobSpec> = {}): JobSpec => ({ id: `j${(ids += 1)}`, kind: 'request', cls, label: 'test', deadlineAt: 0, holdMs: 300_000, ...extra });
/** A promise's value once it settled, or 'pending'. */
const peek = async <T>(promise: Promise<T>): Promise<unknown> => { let value: unknown = 'pending'; promise.then(result => { value = result; }, (error: Error) => { value = error; }); await Promise.resolve(); await Promise.resolve(); return value; };

describe('who runs first', () => {
  it('the user before the autopilot before background work; first come first served inside a class', async () => {
    const { queue } = setup();
    queue.setLimit(1);
    const running = await queue.enqueue(job(0));
    const background = queue.enqueue(job(2, { id: 'bg' }));
    const auto = queue.enqueue(job(1, { id: 'auto' }));
    const user1 = queue.enqueue(job(0, { id: 'u1' }));
    const user2 = queue.enqueue(job(0, { id: 'u2' }));
    const order: string[] = [];
    for (const [name, waiting] of [['bg', background], ['auto', auto], ['u1', user1], ['u2', user2]] as const) void waiting.then(lease => { order.push(name); queue.release(lease); });
    queue.release(running);
    for (let n = 0; n < 10; n += 1) await Promise.resolve();
    expect(order).toEqual(['u1', 'u2', 'auto', 'bg']);
  });
  it('a request that waited a minute moves up one class, so background work never starves', () => {
    expect(agedClass(2, AGING_MS - 1)).toBe(2);
    expect(agedClass(2, AGING_MS)).toBe(1);
    expect(agedClass(2, 2 * AGING_MS)).toBe(0);
    expect(agedClass(0, 10 * AGING_MS)).toBe(0);
  });
  it('the caller sets the class; a priority argument can only lower it', () => {
    expect(classOf('caller:asterick')).toBe(0);
    expect(classOf('caller:relay')).toBe(2);
    expect(classOf('caller:relay', 'auto')).toBe(1);
    expect(classOf('caller:relay', 'user')).toBe(2);
    expect(classOf('caller:relay', 'background')).toBe(2);
    expect(classOf('caller:asterick-auto')).toBe(1);
    expect(classOf('caller:asterick-auto', 'user')).toBe(1);
    expect(classOf('caller:asterick', 'background')).toBe(2);
  });
});

describe('the two lanes', () => {
  it('lane B opens at once for a waiting user request, and for others only after 15 s', async () => {
    const { clock, queue } = setup();
    const a = await queue.enqueue(job(0));
    expect(a.lane).toBe(0);
    const user = await peek(queue.enqueue(job(0)));
    expect((user as Lease).lane).toBe(1);
    queue.release(user as Lease);
    const auto = queue.enqueue(job(1));
    expect(await peek(auto)).toBe('pending');
    clock.at += LANE_B_AFTER_MS;
    queue.pump();
    expect((await peek(auto) as Lease).lane).toBe(1);
  });
  it('while lane A only finishes up (cleanup), a new request waits for it a moment instead of opening lane B', async () => {
    const wakes: number[] = [];
    const { clock, queue } = setup({ wake: ms => wakes.push(ms) });
    const a = await queue.enqueue(job(0));
    a.stage = 'cleanup';
    const next = queue.enqueue(job(0));
    expect(await peek(next)).toBe('pending');
    expect(wakes[0]).toBe(LANE_B_GRACE_MS);
    queue.release(a);
    expect((await peek(next) as Lease).lane).toBe(0);
  });
  it('a lane A cleanup that does not end within the grace: lane B opens', async () => {
    const { clock, queue } = setup();
    const a = await queue.enqueue(job(0));
    a.stage = 'cleanup';
    const next = queue.enqueue(job(0));
    clock.at += LANE_B_GRACE_MS;
    queue.pump();
    expect((await peek(next) as Lease).lane).toBe(1);
  });
  it('a lane A still answering does not hold a user request back from lane B', async () => {
    const { queue } = setup();
    const a = await queue.enqueue(job(0));
    a.stage = 'answering';
    expect((await peek(queue.enqueue(job(0))) as Lease).lane).toBe(1);
  });
  it('low-priority work never holds both lanes', async () => {
    const { clock, queue } = setup();
    await queue.enqueue(job(1));
    const second = queue.enqueue(job(2));
    clock.at += 10 * LANE_B_AFTER_MS;
    queue.pump();
    expect(await peek(second)).toBe('pending');
    // A user request still gets lane B.
    expect((await peek(queue.enqueue(job(0))) as Lease).lane).toBe(1);
  });
  it('lane B does not open when the tab budget gives it no place; it asks, and the request waits for lane A', async () => {
    let asked = 0;
    let ready = false;
    const { queue } = setup({ laneBReady: () => ready, wantLaneB: () => { asked += 1; } });
    const a = await queue.enqueue(job(0));
    const user = queue.enqueue(job(0));
    expect(await peek(user)).toBe('pending');
    expect(asked).toBe(1);
    ready = true;
    queue.pump();
    expect((await peek(user) as Lease).lane).toBe(1);
    queue.release(a);
  });
  it('pool 1 keeps a request on lane A', async () => {
    const { queue } = setup();
    await queue.enqueue(job(0));
    expect(await peek(queue.enqueue(job(0, { laneAOnly: true })))).toBe('pending');
  });
  it('a background look (tryTake) never goes ahead of a waiting request, and takes lane A only', async () => {
    const { queue } = setup();
    const a = await queue.enqueue(job(0));
    expect(queue.tryTake(job(2, { kind: 'health', laneAOnly: true }))).toBeNull();
    queue.release(a);
    expect(queue.tryTake(job(2, { kind: 'health', laneAOnly: true }))?.lane).toBe(0);
  });
});

describe('a full queue and deadlines', () => {
  it('past 6 waiting (3 below user) is `busy` at once, with a retry time', async () => {
    const { queue } = setup();
    queue.setLimit(1);
    await queue.enqueue(job(0));
    for (let n = 0; n < QUEUE_LOW_MAX; n += 1) void queue.enqueue(job(1)).catch(() => undefined);
    await expect(queue.enqueue(job(1))).rejects.toMatchObject({ code: 'busy' });
    for (let n = QUEUE_LOW_MAX; n < QUEUE_MAX; n += 1) void queue.enqueue(job(0)).catch(() => undefined);
    const refused = await queue.enqueue(job(0)).catch((error: QueueError) => error);
    expect(refused).toMatchObject({ code: 'busy' });
    expect((refused as QueueError).retryAfterMs).toBeGreaterThan(0);
  });
  it('a queued request whose deadline can no longer be met fails `timeout`, and nothing was typed', async () => {
    const { clock, queue } = setup();
    queue.setLimit(1);
    await queue.enqueue(job(0));
    const late = queue.enqueue(job(0, { deadlineAt: clock.at + MIN_LEFT_MS + 5_000 }));
    clock.at += 6_000;
    queue.expire();
    expect(await peek(late)).toMatchObject({ code: 'timeout' });
    await expect(queue.enqueue(job(0, { deadlineAt: clock.at + 1_000 }))).rejects.toMatchObject({ code: 'timeout' });
  });
});

describe('a lane is always given back', () => {
  it('release is idempotent', async () => {
    const { queue } = setup();
    const lease = await queue.enqueue(job(0));
    expect(queue.release(lease)).toBe(true);
    expect(queue.release(lease)).toBe(false);
    expect(queue.running).toBe(0);
  });
  it('cancel takes a queued request out at once', async () => {
    const { queue } = setup();
    queue.setLimit(1);
    await queue.enqueue(job(0));
    const waiting = queue.enqueue(job(0, { id: 'gone' }));
    expect(queue.cancel('gone')).toBe(true);
    expect(await peek(waiting)).toMatchObject({ code: 'cancelled' });
    expect(queue.queued).toBe(0);
  });
  it('cancel asks a running holder to stop; one that does not let go is taken back by force, and its late release frees nothing', async () => {
    const revoked: Lease[] = [];
    const cancelled: string[] = [];
    const { clock, queue } = setup({ onRevoke: lease => revoked.push(lease), onCancel: lease => cancelled.push(lease.id) });
    queue.setLimit(1);
    const stuck = await queue.enqueue(job(0, { id: 'stuck' }));
    const next = queue.enqueue(job(0, { id: 'next' }));
    queue.cancel('stuck');
    expect(stuck.state).toBe('cancelling');
    expect(cancelled).toEqual(['stuck']);
    clock.at += FORCE_AFTER_MS - 1;
    queue.expire();
    expect(await peek(next)).toBe('pending');
    clock.at += 1;
    queue.expire();
    expect(revoked.map(lease => lease.id)).toEqual(['stuck']);
    const nextLease = await peek(next) as Lease;
    expect(nextLease.id).toBe('next');
    // The stuck holder wakes up much later and gives its (old) lease back: the new holder keeps the lane.
    expect(queue.release(stuck)).toBe(false);
    expect(queue.holder(0)?.id).toBe('next');
  });
  it('every lease has a hard end: past it the holder is asked to stop, then forced', async () => {
    const { clock, queue } = setup();
    const lease = await queue.enqueue(job(0, { holdMs: 60_000 }));
    clock.at += 60_000;
    queue.expire();
    expect(lease.state).toBe('cancelling');
    expect(lease.why).toBe('expired');
    clock.at += FORCE_AFTER_MS;
    queue.expire();
    expect(lease.state).toBe('revoked');
    expect(queue.running).toBe(0);
  });
  it('a holder that lets go within the grace is never forced', async () => {
    const { clock, queue } = setup();
    const lease = await queue.enqueue(job(0, { id: 'x' }));
    queue.cancel('x');
    clock.at += 1_000;
    expect(queue.release(lease)).toBe(true);
    expect(lease.state).toBe('released');
  });
  it('reset frees every lane and empties the queue', async () => {
    const { queue } = setup();
    queue.setLimit(1);
    await queue.enqueue(job(0, { id: 'a' }));
    const waiting = queue.enqueue(job(0, { id: 'b' }));
    const { freed, dropped } = queue.reset('test');
    expect(freed.map(lease => lease.id)).toEqual(['a']);
    expect(dropped).toEqual(['b']);
    expect(await peek(waiting)).toMatchObject({ code: 'reset' });
    expect(queue.snapshot().lanes.every(lane => !lane.busy)).toBe(true);
  });
  it('the status says who holds each lane, since when and until when', async () => {
    const { clock, queue } = setup();
    await queue.enqueue(job(1, { id: 'auto-1', label: 'caller:asterick-auto' }));
    clock.at += 5_000;
    const view = queue.snapshot();
    expect(view.lanes[0]).toMatchObject({ lane: 'A', busy: true, id: 'auto-1', class: 'auto', held_ms: 5_000, state: 'held' });
    expect(view.lanes[1]).toMatchObject({ lane: 'B', busy: false });
  });
});
