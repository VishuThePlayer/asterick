/** Which moments of a video to capture, and the capture loop, apart from the browser so both are tested. */
export const MAX_FRAMES = 12;
/** Seeking to exactly the end often shows nothing. */
const END_MARGIN = 0.1;

export type FrameAsk = { count?: number | null; from?: number | null; to?: number | null; at?: number[] | null };

/** Times (seconds) of the frames: `at` as given, else `count` evenly spaced from `from` to `to`. At most 12. */
export function frameTimes(ask: FrameAsk, duration: number): number[] {
  const last = Math.max(0, duration - END_MARGIN);
  const clamp = (t: number) => Math.round(Math.min(last, Math.max(0, t)) * 100) / 100;
  if (ask.at?.length) return [...new Set(ask.at.filter(Number.isFinite).map(clamp))].slice(0, MAX_FRAMES);
  const count = Math.min(MAX_FRAMES, Math.max(1, Math.floor(ask.count ?? 8)));
  const from = clamp(ask.from ?? 0);
  const to = clamp(ask.to ?? duration);
  if (count === 1 || to <= from) return [from];
  return Array.from({ length: count }, (_, i) => clamp(from + (i * (to - from)) / (count - 1)));
}

/** Seek and capture each time in turn. `seek` returns false when the video cannot be found. */
export async function captureFrames(times: number[], seek: (t: number) => Promise<boolean>, capture: () => Promise<string>): Promise<{ images: string[]; at: number[] }> {
  const images: string[] = []; const at: number[] = [];
  for (const t of times) {
    if (!await seek(t)) break;
    images.push(await capture()); at.push(t);
  }
  return { images, at };
}
