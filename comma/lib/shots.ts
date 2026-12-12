/** Maths for screenshots of a region and of a video, kept apart from the browser so it is tested directly. */
export type Clip = { x: number; y: number; width: number; height: number; scale: number };

/** Output width a zoomed region aims for, in pixels. */
const TARGET_WIDTH = 1100;
const MAX_ZOOM = 4;

const scaleFor = (width: number) => Math.min(MAX_ZOOM, Math.max(1, TARGET_WIDTH / Math.max(1, width)));

/** A region given in the last screenshot's pixels, as a clip in page (CSS) pixels. `cssPerPixel` is that screenshot's scale. */
export function regionToClip(region: unknown, cssPerPixel: number): Clip | string {
  if (!Array.isArray(region) || region.length !== 4 || region.some(value => typeof value !== 'number' || !Number.isFinite(value))) return 'region must be [x0, y0, x1, y1] in the last screenshot\'s pixels.';
  const [x0, y0, x1, y1] = region as number[];
  if (x1! <= x0! || y1! <= y0!) return 'region needs x1 > x0 and y1 > y0.';
  const width = (x1! - x0!) * cssPerPixel;
  return { x: Math.max(0, x0! * cssPerPixel), y: Math.max(0, y0! * cssPerPixel), width, height: (y1! - y0!) * cssPerPixel, scale: scaleFor(width) };
}

/** A box on the page (CSS pixels) clipped to the viewport; null when none of it is visible. */
export function clipOfRect(rect: { x: number; y: number; width: number; height: number }, viewport: { width: number; height: number }): Clip | null {
  const x = Math.max(0, rect.x); const y = Math.max(0, rect.y);
  const width = Math.min(viewport.width, rect.x + rect.width) - x;
  const height = Math.min(viewport.height, rect.y + rect.height) - y;
  return width > 1 && height > 1 ? { x, y, width, height, scale: scaleFor(width) } : null;
}
