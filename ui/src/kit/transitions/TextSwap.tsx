import { useEffect, useLayoutEffect, useRef, useState } from "react";

import "./transitions.css";

/**
 * transitions.dev's "Text states swap", as a component: its three-phase script (exit, swap the text with the
 * element parked below, release) run from an effect. The first text is shown without motion.
 */
export function TextSwap({ text, className }: { text: string; className?: string }) {
  const element = useRef<HTMLSpanElement>(null);
  const [shown, setShown] = useState(text);
  const first = useRef(true);

  useEffect(() => {
    const node = element.current;
    if (text === shown || !node) return;
    const duration = parseFloat(getComputedStyle(node).getPropertyValue("--text-swap-dur")) || 150;
    node.classList.add("is-exit");
    const timer = setTimeout(() => setShown(text), duration);
    return () => clearTimeout(timer);
  }, [text, shown]);

  useLayoutEffect(() => {
    const node = element.current;
    if (!node) return;
    if (first.current) {
      first.current = false;
      return;
    }
    node.classList.remove("is-exit");
    node.classList.add("is-enter-start");
    void node.offsetHeight; // a reflow, so the release below is a transition and not a jump
    node.classList.remove("is-enter-start");
  }, [shown]);

  return (
    <span ref={element} className={className ? `t-text-swap ${className}` : "t-text-swap"}>
      {shown}
    </span>
  );
}
