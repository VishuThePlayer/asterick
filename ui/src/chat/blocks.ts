import type { PermissionChoice } from "../api";
import type { Asked } from "./parts/permissionReducer.ts";
import type { Part, ToolPart } from "./turns.ts";

export type Block = { kind: "text"; text: string } | { kind: "tools"; tools: ToolPart[] } | { kind: "part"; part: Part };

/**
 * Calls made one after another, with no words between them, are one block. A settled question that belongs to a call
 * is folded into that call's slip as its second caption, never a block of its own, so the calls group live exactly as
 * they do once stored (where no question is kept).
 */
export function blocksOf(parts: Part[]): Block[] {
  const blocks: Block[] = [];
  const calls = new Set(parts.flatMap((part) => (part.kind === "tool" ? [part.id] : [])));
  const permits = new Map<string, { label: string; choice: PermissionChoice }>();
  for (const part of parts) {
    const callId = part.kind === "permission" ? (part as Asked).callId : undefined;
    if (part.kind === "permission" && part.settled && callId && calls.has(callId)) permits.set(callId, part.settled);
  }
  for (const raw of parts) {
    if (raw.kind === "permission" && raw.settled && permits.has((raw as Asked).callId ?? "")) continue;
    const part = raw.kind === "tool" && permits.has(raw.id) ? { ...raw, permit: permits.get(raw.id) } : raw;
    const last = blocks.at(-1);
    // The Gemini web status line is drawn by the wait line, and a command's output by the terminal pane: neither is a
    // block, so neither ends a group (a command part exists only while the run is live).
    if (part.kind === "progress" || part.kind === "command") continue;
    if (part.kind === "text") blocks.push(part);
    else if (part.kind !== "tool") blocks.push({ kind: "part", part });
    else if (last?.kind === "tools") last.tools.push(part);
    else blocks.push({ kind: "tools", tools: [part] });
  }
  return blocks;
}

/**
 * How a block of calls is drawn: flat cards while its turn is live or the newest, so none is mounted again as more
 * arrive; the collapsed head ("Wrote a file 4 times") only for a turn already old when it mounts.
 */
export function groupMode(count: number, open: boolean): "flat" | "collapsed" {
  return open || count < 2 ? "flat" : "collapsed";
}
