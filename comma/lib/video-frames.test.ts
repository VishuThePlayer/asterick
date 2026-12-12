import { afterEach, describe, expect, it } from 'vitest';
import { installPage, removePage } from './dom';
import { pageVideo } from './page-scripts-extra';
import { captureFrames, frameTimes } from './video-frames';

afterEach(removePage);

describe('frame times', () => {
  it('spreads frames evenly over the video and keeps clear of the very end', () => {
    expect(frameTimes({ count: 5 }, 10)).toEqual([0, 2.48, 4.95, 7.43, 9.9]);
    expect(frameTimes({ count: 3, from: 2, to: 6 }, 10)).toEqual([2, 4, 6]);
    expect(frameTimes({}, 10)).toHaveLength(8);
  });

  it('caps at twelve and accepts exact moments', () => {
    expect(frameTimes({ count: 50 }, 60)).toHaveLength(12);
    expect(frameTimes({ at: [1, 5, 5, 99, -3] }, 10)).toEqual([1, 5, 9.9, 0]);
    expect(frameTimes({ count: 1 }, 10)).toEqual([0]);
  });
});

describe('video capture on a fixture page', () => {
  function videoPage() {
    const dom = installPage('<body><video id="small"></video><video id="main" data-asterick-ref="r5"></video></body>');
    type V = HTMLVideoElement & { _t: number };
    const small = dom.document.getElementById('small') as unknown as V;
    const main = dom.document.getElementById('main') as unknown as V;
    const box = (width: number, height: number) => () => ({ left: 5, top: 7, width, height, right: 5 + width, bottom: 7 + height, x: 5, y: 7 });
    (small as unknown as Element).getBoundingClientRect = box(50, 30) as never;
    (main as unknown as Element).getBoundingClientRect = box(640, 360) as never;
    for (const video of [small, main]) {
      Object.defineProperty(video, 'duration', { value: 12 });
      Object.defineProperty(video, 'currentTime', { get: () => video._t, set: (value: number) => { video._t = value; setTimeout(() => video.dispatchEvent(new dom.window.Event('seeked')), 5); } });
      (video as unknown as { pause: () => void }).pause = () => undefined;
    }
    return main;
  }

  it('finds the largest video, mutes it, seeks and reports its box', async () => {
    const main = videoPage();
    const seen = await pageVideo(null, 3);
    expect(seen).toMatchObject({ ok: true, rect: { x: 5, y: 7, width: 640, height: 360 }, duration: 12 });
    expect(main.muted).toBe(true);
    expect((main as unknown as { _t: number })._t).toBe(3);
  });

  it('captures one frame per moment and stops when the video disappears', async () => {
    videoPage();
    const seeks: number[] = [];
    const { images, at } = await captureFrames([0, 4, 8], async t => { seeks.push(t); return (await pageVideo(null, t)).ok; }, async () => `frame-${seeks.at(-1)}`);
    expect(images).toEqual(['frame-0', 'frame-4', 'frame-8']);
    expect(at).toEqual([0, 4, 8]);
    const partial = await captureFrames([1, 2, 3], async t => t < 3, async () => 'x');
    expect(partial.at).toEqual([1, 2]);
  });

  it('says so when the page has no visible video', async () => {
    installPage('<body><p>text</p></body>');
    expect((await pageVideo(null, 1)).text).toMatch(/No visible video/);
  });
});
