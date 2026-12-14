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
