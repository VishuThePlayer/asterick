/**
 * read_page diff: when the agent reads the same page again, send only what changed.
 * Pure text logic (no browser), so it can be tested on its own.
 *
 * Safety rule, learned the hard way: a diff may only be sent when the page still has exactly
 * the same controls and only their values differ. An earlier version also sent diffs when
 * controls appeared or vanished (a new step of a form). The model then could not see the
 * unchanged "Next" button, saw only "Back", and went back and forth forever. The model can only
 * act on what it is shown, so anything it may need to click must be in front of it.
 */

/** Every diff result starts with this, so the loop can tell a diff from a full page read. */
export const PAGE_DIFF_PREFIX = 'Same page as last read.';

/** Pages this short are always sent whole: a diff would save almost nothing and can only hide things. */
export const ALWAYS_FULL_BELOW_LINES = 45;

export type PageDiff = { text: string; mode: 'full' | 'diff'; changed: number; unchanged: number };

/**
 * A ref from read_page/find: "<epoch>-<n>" ("k3x-15"). The epoch is random per page load, so a ref
 * from an earlier page can never point at an element of the current one. Old "r15" refs still parse
 * (the extension reports them as stale). Regex source, for building line patterns.
 */
export const REF_SOURCE = String.raw`(?:[a-z][a-z0-9]{1,3}-\d+|r\d+)`;
const REF_RE = new RegExp(`^${REF_SOURCE}$`);
/** Does this string look like a read_page ref (rather than a CSS selector or element id)? */
export const isPageRef = (value: string) => REF_RE.test(value);
/** The page-load epoch of a ref ("k3x" for "k3x-15"); null for old-style "r15" refs and non-refs. */
export const refEpoch = (ref: string) => /^([a-z][a-z0-9]{1,3})-\d+$/.exec(ref)?.[1] ?? null;
const REF_LINE = new RegExp(`^\\s*(${REF_SOURCE}) `);

/** The element ids ("k3x-12") listed in a page read. */
const refsOf = (lines: string[]) => new Set(lines.map(line => REF_LINE.exec(line)?.[1]).filter((ref): ref is string => Boolean(ref)));

/**
 * Compare the new read with the previous one of the same tab + URL.
 * Returns the full text unless ALL of these hold: there is a previous read, the caller did not
 * ask for the full page, the page is long, it lists exactly the same elements as before, and
 * fewer than half of its lines changed.
 */
export function diffPageRead(previous: string | null, next: string, options: { full?: boolean } = {}): PageDiff {
  const nextLines = next.split('\n');
  const full = (changed = nextLines.length): PageDiff => ({ text: next, mode: 'full', changed, unchanged: nextLines.length - changed });
  if (previous === null || options.full || nextLines.length < ALWAYS_FULL_BELOW_LINES) return full();
  const previousLines = previous.split('\n');

  // A control appeared or vanished (new form step, opened dialog, added error): show everything.
  const before = refsOf(previousLines);
  const after = refsOf(nextLines);
  if (before.size !== after.size || [...after].some(ref => !before.has(ref))) return full();

  // Count occurrences so a repeated identical line (two empty-looking fields) is matched one-to-one.
  const available = new Map<string, number>();
  for (const line of previousLines) available.set(line, (available.get(line) ?? 0) + 1);
  const changedLines: string[] = [];
  for (const line of nextLines) {
    const left = available.get(line) ?? 0;
    if (left > 0) available.set(line, left - 1);
    else changedLines.push(line);
  }
  const unchanged = nextLines.length - changedLines.length;
  if (changedLines.length * 2 > nextLines.length) return full(changedLines.length);
  const header = changedLines.length
    ? `${PAGE_DIFF_PREFIX} The same ${after.size} elements are still there (use their refs as before); only these ${changedLines.length} lines changed:`
    : `${PAGE_DIFF_PREFIX} Nothing changed: the same ${after.size} elements with the same values. Reading again will not help; act, or ask_user.`;
  return { text: [header, ...changedLines].join('\n'), mode: 'diff', changed: changedLines.length, unchanged };
}
