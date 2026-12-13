/*
 * Arc (uiarc.dev) Tooltip, the skip window only. MIT, (c) 2026 Elia Kuratli.
 * Kept: while any tooltip is open, and for 300 ms after the last one closes, the next opens without its delay, so
 * moving along a row of icons reads them one after the other instead of waiting on each.
 * Changed: Radix and the bubble are not taken (ours is ui/Tooltip on transitions.dev's timings); the store is
 * exported as it stands.
 */
const SKIP_WINDOW = 300;

let warm = false;
let openCount = 0;
let coolTimer = 0;

export const warmth = {
  get: () => warm,
  opened() {
    openCount += 1;
    window.clearTimeout(coolTimer);
    warm = true;
  },
  closed() {
    openCount = Math.max(0, openCount - 1);
    if (openCount) return;
    window.clearTimeout(coolTimer);
    coolTimer = window.setTimeout(() => {
      warm = false;
    }, SKIP_WINDOW);
  },
};
