import type { FeedItem, Story } from "../api";
import type { Turn } from "../chat/turns";
import type { StoryGroup } from "./stories";

export type Entry =
  | { kind: "news"; key: string; at: number; story: Story; time: string }
  | { kind: "group"; key: string; at: number; group: StoryGroup }
  | { kind: "item"; key: string; at: number; item: FeedItem }
  | { kind: "turn"; key: string; at: number; turn: Turn };

/** What the stream renders: a day label, a run of news, or one entry. */
export type Block =
  | { kind: "day"; key: string; label: string }
  | { kind: "news"; key: string; items: { story: Story; time: string }[] }
  | { kind: "entry"; key: string; entry: Exclude<Entry, { kind: "news" }> };

const DAY_MS = 86_400_000;
const startOfDay = (at: number) => new Date(at).setHours(0, 0, 0, 0);

export function dayLabel(at: number, now = Date.now()): string {
  const days = Math.round((startOfDay(now) - startOfDay(at)) / DAY_MS);
  if (days <= 0) return "Today";
  if (days === 1) return "Yesterday";
  return new Date(at).toLocaleDateString("en", { weekday: "long", day: "numeric", month: "short" });
}

/** Oldest first, with a label wherever the day changes and consecutive news folded into one block. */
export function toBlocks(entries: Entry[]): Block[] {
  const blocks: Block[] = [];
  let day = "";
  for (const entry of [...entries].sort((a, b) => a.at - b.at)) {
    if (Number.isFinite(entry.at)) {
      const label = dayLabel(entry.at);
      if (label !== day) blocks.push({ kind: "day", key: `day-${label}`, label });
      day = label;
    }
    const last = blocks.at(-1);
    if (entry.kind !== "news") {
      blocks.push({ kind: "entry", key: entry.key, entry });
    } else if (last?.kind === "news") {
      last.items.push({ story: entry.story, time: entry.time });
    } else {
      blocks.push({ kind: "news", key: entry.key, items: [{ story: entry.story, time: entry.time }] });
    }
  }
  return blocks;
}

/** A turn has no id of its own, so its role, time and text stand in; repeats get a counter. */
export function turnKeys(turns: Turn[]): string[] {
  const seen = new Map<string, number>();
  return turns.map((turn) => {
    const text = turn.role === "user" ? turn.text : turn.parts.find((part) => part.kind === "text")?.text ?? "";
    const base = `turn-${turn.role}-${turn.at ?? ""}-${text.slice(0, 24)}`;
    const n = seen.get(base) ?? 0;
    seen.set(base, n + 1);
    return n === 0 ? base : `${base}-${n}`;
  });
}
