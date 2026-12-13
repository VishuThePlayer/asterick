import { useMemo, useRef, useState, type ReactNode } from "react";

import "./transitions.css";

/*
 * transitions.dev's "Streaming text" for markdown that arrives while it is read. The recipe wraps each word in a
 * span and resolves the spans in order; here a rehype step does the wrapping on every delivery, and only for the
 * words that are still resolving, so a long reply does not carry a span per word. A word keeps the moment it
 * first appeared; when the markdown around it is rebuilt (a list starts, bold closes) the new span picks the fade
 * up where the old one was instead of starting again.
 */

/** The parts of a hast tree this step reads and writes. */
type Node = { type: string; value?: string; tagName?: string; properties?: Record<string, unknown>; children?: Node[] };

const WORD_CLASS = "t-stream-w";
/** The recipe's --stream-gap and --stream-fade, in ms. The words never run more than LAG_MS behind the stream. */
const GAP_MS = 60;
const FADE_MS = 350;
const LAG_MS = 240;
const SKIP = new Set(["pre", "code"]);

function countWords(node: Node): number {
  if (node.type === "text") return node.value?.match(/\S+/g)?.length ?? 0;
  if (node.type === "element" && SKIP.has(node.tagName ?? "")) return 0;
  return (node.children ?? []).reduce((total, child) => total + countWords(child), 0);
}

function wrap(node: Node, born: number[], now: number, at: { index: number }): void {
  if (!node.children || (node.type === "element" && SKIP.has(node.tagName ?? ""))) return;
  const next: Node[] = [];
  for (const child of node.children) {
    if (child.type !== "text" || !child.value) {
      wrap(child, born, now, at);
      next.push(child);
      continue;
    }
    let plain = "";
    for (const piece of child.value.split(/(\s+)/)) {
      if (!piece) continue;
      if (/^\s+$/.test(piece)) {
        plain += piece;
        continue;
      }
      const time = born[at.index++] ?? now;
      if (now - time > FADE_MS + 50) {
        plain += piece;
        continue;
      }
      if (plain) next.push({ type: "text", value: plain });
      plain = "";
      next.push({ type: "element", tagName: "span", properties: { className: [WORD_CLASS], dataBorn: String(Math.round(time)) }, children: [{ type: "text", value: piece }] });
    }
    if (plain) next.push({ type: "text", value: plain });
  }
  node.children = next;
}

/** The rehype step for one reply. `on` false returns none, so finished text is plain. */
export function useStreamWords(on: boolean) {
  const born = useRef<number[]>([]);
  return useMemo(() => {
    if (!on) return [];
    const plugin = () => (tree: Node) => {
      const now = performance.now();
      const total = countWords(tree);
      // Each new word follows the one before it by the gap, in order. When the model writes faster than that,
      // the gap closes as the words fall behind, so they keep up without ever swapping places.
      let last = born.current.at(-1) ?? 0;
      for (let count = born.current.length; count < total; count++) {
        const behind = Math.max(last - now, 0);
        last = Math.max(now, last + GAP_MS * Math.max(1 - behind / LAG_MS, 0));
        born.current.push(last);
      }
      wrap(tree, born.current, now, { index: 0 });
    };
    return [plugin];
  }, [on]);
}

export const isStreamWord = (className: unknown): boolean => className === WORD_CLASS;

/** One arriving word. Its delay is read once, when it is mounted: positive while it waits its turn, negative when it is already part-way in. */
export function StreamWord({ born, children }: { born: number; children?: ReactNode }) {
  const [delay] = useState(() => Math.round(born - performance.now()));
  return (
    <span className={WORD_CLASS} style={{ animationDelay: `${delay}ms` }}>
      {children}
    </span>
  );
}
