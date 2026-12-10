import { describe, expect, it } from 'vitest';
import { RunQueue, type QueueEntry } from '../src/run-queue.js';

type FakeRun = { id: string; finished: boolean };
const entry = (id: string, jobId?: string) => {
  const run: FakeRun = { id, finished: false };
  let finish: () => void = () => undefined;
  const started: string[] = [];
  const queueEntry: QueueEntry<FakeRun> = {
    run, goal: id, options: {}, jobId,
    start: () => new Promise<void>(resolve => { started.push(id); finish = () => { run.finished = true; resolve(); }; }),
  };
  return { queueEntry, run, started, finish: () => finish(), hasStarted: () => started.length > 0 };
};
const tick = () => new Promise(resolve => setTimeout(resolve, 0));

describe('RunQueue', () => {
  it('runs two in parallel, the third waits until one finishes', async () => {
    const queue = new RunQueue<FakeRun>(() => 2);
    const [a, b, c] = [entry('a'), entry('b'), entry('c')];
    for (const item of [a, b, c]) queue.add(item.queueEntry);
    queue.pump();
    expect([a.hasStarted(), b.hasStarted(), c.hasStarted()]).toEqual([true, true, false]);
    expect(queue.active()).toHaveLength(2);
    expect(queue.queued().map(item => item.goal)).toEqual(['c']);
    a.finish(); await tick();
    expect(c.hasStarted()).toBe(true);
    expect(queue.queued()).toHaveLength(0);
  });

  it('does not start a second run for a job that is already active', async () => {
    const queue = new RunQueue<FakeRun>(() => 3);
    const [a, duplicate, other] = [entry('a', 'job1'), entry('dup', 'job1'), entry('other', 'job2')];
    for (const item of [a, duplicate, other]) queue.add(item.queueEntry);
    queue.pump();
    expect([a.hasStarted(), duplicate.hasStarted(), other.hasStarted()]).toEqual([true, false, true]);
    a.finish(); await tick();
    expect(duplicate.hasStarted()).toBe(true);
  });

  it('drops runs that were stopped while waiting and follows a changed limit', async () => {
    let limit = 1;
    const queue = new RunQueue<FakeRun>(() => limit);
    const [a, b, c] = [entry('a'), entry('b'), entry('c')];
    for (const item of [a, b, c]) queue.add(item.queueEntry);
    queue.pump();
    b.run.finished = true;
    limit = 2; queue.pump();
    expect([a.hasStarted(), b.hasStarted(), c.hasStarted()]).toEqual([true, false, true]);
  });
});
