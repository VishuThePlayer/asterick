import { describe, expect, it } from 'vitest';
import './fake-chrome';
import { captureScreenshot } from './cdp';
import { commands, pageReacts } from './fake-chrome';
import { clipOfRect, regionToClip } from './shots';

describe('region screenshots', () => {
  it('converts the last screenshot\'s pixels to page pixels and zooms small regions', () => {
    // The last screenshot was 1100 px wide for a 1375 px page: 1.25 page pixels per screenshot pixel.
    expect(regionToClip([100, 40, 300, 140], 1.25)).toEqual({ x: 125, y: 50, width: 250, height: 125, scale: 4 });
    const wide = regionToClip([0, 0, 1100, 400], 1.25) as { scale: number };
    expect(wide.scale).toBe(1);
  });

  it('rejects regions that are not four numbers or have no area', () => {
    expect(regionToClip('nope', 1)).toMatch(/must be \[x0, y0, x1, y1\]/);
    expect(regionToClip([0, 0, 10], 1)).toMatch(/must be/);
    expect(regionToClip([50, 50, 40, 90], 1)).toMatch(/x1 > x0/);
  });

  it('keeps a video box inside the viewport and drops one that is off screen', () => {
    expect(clipOfRect({ x: -20, y: 10, width: 600, height: 400 }, { width: 500, height: 300 })).toMatchObject({ x: 0, y: 10, width: 500, height: 290 });
    expect(clipOfRect({ x: 0, y: 900, width: 100, height: 100 }, { width: 500, height: 300 })).toBeNull();
  });

  it('asks the page for exactly that clip, at the zoom, as a JPEG', async () => {
    pageReacts.current = () => ({ data: 'AAAA' });
    const clip = regionToClip([10, 10, 110, 60], 1) as Parameters<typeof captureScreenshot>[2];
    const url = await captureScreenshot(1, true, clip);
    expect(url).toBe('data:image/jpeg;base64,AAAA');
    expect(commands.at(-1)).toMatchObject({ method: 'Page.captureScreenshot', params: { format: 'jpeg', clip: { x: 10, y: 10, width: 100, height: 50, scale: 4 } } });
  });
});
