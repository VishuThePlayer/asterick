// The words of a channel card's notices, kept free of React so they can be tested on their own.
import { friendlyIds } from "../modelNames.ts";

const clock = (iso: string) => new Date(iso).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });

/**
 * Why nothing can be written for a channel now, as the server names it, with model ids as names and the time the
 * first model is back when that is known: "All reply models are out of quota until 13:30".
 */
export function writerDownWords(down: { why: string; until?: string | null }, time: (iso: string) => string = clock): string {
  const why = friendlyIds(down.why);
  return down.until ? `${why} until ${time(down.until)}` : why;
}

/** The card's state line outside the sending hours, so drafts that wait are no mystery; null inside them. */
export function quietWords(quiet: { until: string } | null | undefined): string | null {
  return quiet ? `Quiet hours until ${quiet.until}: drafts wait` : null;
}

const dayAndClock = (iso: string) => new Date(iso).toLocaleString([], { weekday: "short", hour: "2-digit", minute: "2-digit" });

/** The line on a card on Auto: when it drops to Draft by itself unless he opens X Manager first; null before he has opened it once. */
export function fallbackWords(at: string | null | undefined, time: (iso: string) => string = dayAndClock): string | null {
  return at ? `Falls back to Draft on ${time(at)} unless you open X Manager before then` : null;
}

/** What the confirmation before Auto says it will do. It follows the "send any reply that passes" switch, so the words match what will happen. */
export function autoAskWords(channel: "replies" | "posts", any: boolean): string {
  if (channel === "posts") return "Auto schedules project posts on X without you when a version clears the 8.5 bar.";
  return any
    ? "Auto sends replies on X without you, under any post that passes every check, from any account or search, and stops itself at the caps."
    : "Auto sends replies on X without you, only under accounts and searches flagged Auto, and stops itself at the caps.";
}

/** What the confirmation before turning on "send any reply that passes" says. It is the loosest control in the product. */
export const AUTO_ANY_ASK = "With this on, Auto replies go under any post that passes every check, not only under accounts and searches flagged Auto. The Auto column in Setup then has no effect.";

/** The note where the per-account Auto switches are shown, while "send any reply that passes" is on; undefined when it is off. */
export const AUTO_ANY_NOTE = "Send any reply that passes is on, so this Auto column has no effect: every post that passes is a candidate for Auto.";
