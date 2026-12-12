import type { FreshPost } from "../api";

/** A reply under a post older than this is seen less and less; the clock counts down to it. */
export const TOO_OLD_MS = 60 * 60_000;

const age = (post: FreshPost, now: number) => now - new Date(post.posted_at).getTime();

export const isLate = (post: FreshPost, now: number) => age(post, now) >= TOO_OLD_MS;

/** Milliseconds until the post is an hour old. */
export const timeToLate = (post: FreshPost, now: number) => TOO_OLD_MS - age(post, now);

/** Views a minute since it was posted: how fast it is travelling right now. */
const velocity = (post: FreshPost, now: number) => (post.views ?? 0) / Math.max(1, age(post, now) / 60_000);

/** Posts still under an hour old first, then the fastest. */
export function byPriority(posts: FreshPost[], now: number): FreshPost[] {
  return [...posts].sort((a, b) => Number(isLate(a, now)) - Number(isLate(b, now)) || velocity(b, now) - velocity(a, now));
}

/** "42:05", counting down to the moment the post turns an hour old. */
export function clock(milliseconds: number): string {
  const seconds = Math.max(0, Math.floor(milliseconds / 1000));
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
}

/** "40 min left", "under a minute left" or "late": the same countdown in words, which changes once a minute, not every second. */
export function timeLeft(post: FreshPost, now: number): string {
  if (isLate(post, now)) return "late";
  const minutes = Math.floor(timeToLate(post, now) / 60_000);
  return minutes < 1 ? "under a minute left" : `${minutes} min left`;
}

/** The last ten minutes before a post is an hour old: the one stretch of the countdown that is worth a colour. */
export const isClosing = (post: FreshPost, now: number) => !isLate(post, now) && timeToLate(post, now) <= 10 * 60_000;

/** Big accounts bring reach; small ones in his niche bring people who answer back. */
export function tier(followers: number | null): string | null {
  if (followers === null) return null;
  if (followers >= 100_000) return "Reach";
  if (followers >= 500 && followers <= 20_000) return "Relationship";
  return null;
}
