/**
 * Whether the thread follows its end, as his intent and not as a distance. Only his own input (wheel, touch, a
 * scrolling key, a drag of the scrollbar) turns following off; a scroll the layout caused (a pane opening, text
 * re-wrapping, the browser's anchoring) never does. It turns on when he sends, presses the pill, or scrolls back
 * to the end himself. Pure, so the rules are tested without a browser.
 */
export const STICK_DISTANCE = 48;
/** A scroll event this soon after his input is his. */
export const INPUT_WINDOW_MS = 150;

export type FollowState = { following: boolean; lastInputAt: number; dragging: boolean };

export type FollowEvent =
  | { type: "input"; at: number }
  | { type: "drag"; down: boolean; at: number }
  | { type: "scroll"; at: number; distance: number }
  | { type: "send" }
  | { type: "pill" }
  /** A part that needs him appeared (a permission waiting, a failure, the no-folder slip). */
  | { type: "attention" };

/** What the scroller should do besides keeping the state: bring the part into view, or mark the pill. */
export type FollowEffect = "reveal" | "needs-you" | null;

export const FOLLOW_START: FollowState = { following: true, lastInputAt: -Infinity, dragging: false };

export function follow(state: FollowState, event: FollowEvent): { state: FollowState; effect: FollowEffect } {
  switch (event.type) {
    case "input":
      return { state: { ...state, lastInputAt: event.at }, effect: null };
    case "drag":
      return { state: { ...state, dragging: event.down, lastInputAt: event.at }, effect: null };
    case "scroll": {
      const his = state.dragging || event.at - state.lastInputAt <= INPUT_WINDOW_MS;
      if (!his) return { state, effect: null };
      const following = event.distance < STICK_DISTANCE;
      return { state: following === state.following ? state : { ...state, following }, effect: null };
    }
    case "send":
    case "pill":
      return { state: state.following ? state : { ...state, following: true }, effect: null };
    case "attention":
      return { state, effect: state.following ? "reveal" : "needs-you" };
  }
}

/** Growth over half a viewport is pinned at once; smaller growth may spring. */
export function springsFor(delta: number, viewport: number): boolean {
  return delta > 0 && delta < viewport / 2;
}
