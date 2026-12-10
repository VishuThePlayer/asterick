const day = new Intl.DateTimeFormat("en", { weekday: "short", day: "numeric", month: "short" });

/** "Today", "Yesterday", or "Tue 8 Dec". */
export function dayLabel(iso: string): string {
  const then = new Date(iso);
  const days = Math.round((new Date().setHours(0, 0, 0, 0) - new Date(then).setHours(0, 0, 0, 0)) / 86_400_000);
  return days === 0 ? "Today" : days === 1 ? "Yesterday" : day.format(then);
}

/** Groups items that arrive newest first into runs that share a day. */
export function byDay<T>(items: T[], at: (item: T) => string): { label: string; items: T[] }[] {
  const groups: { label: string; items: T[] }[] = [];
  for (const item of items) {
    const label = dayLabel(at(item));
    const last = groups.at(-1);
    if (last?.label === label) last.items.push(item);
    else groups.push({ label, items: [item] });
  }
  return groups;
}

/** The first line of an engine message, for a row that has room for one. */
export const firstLine = (text: string) => text.trim().split("\n")[0] ?? "";

export function pay(min: number | null, max: number | null): string | null {
  if (min === null && max === null) return null;
  const number = new Intl.NumberFormat("en", { notation: "compact", maximumFractionDigits: 1 });
  return [min, max].filter((value): value is number => value !== null).map((value) => number.format(value)).join(" – ");
}
