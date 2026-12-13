import { useLayoutEffect, useRef } from "react";
import { NavLink, useLocation } from "react-router";

import "../kit/transitions/transitions.css";
import { Badge } from "./Badge";
import { useEdgeFade } from "./useEdgeFade";

export type TabItem = { to: string; label: string; count?: number; end?: boolean };

/**
 * Route tabs: each one is a link, so the keyboard and middle-click work as usual. The underline slides from the tab
 * he leaves to the one he lands on (transitions.dev "Tabs sliding": the script measures, CSS moves).
 */
export function Tabs({ items, label }: { items: TabItem[]; label: string }) {
  const bar = useRef<HTMLElement>(null);
  useEdgeFade(bar);
  const pill = useRef<HTMLSpanElement>(null);
  const placed = useRef(false);
  const { pathname } = useLocation();

  useLayoutEffect(() => {
    const nav = bar.current, line = pill.current;
    if (!nav || !line) return;
    const move = (animate: boolean) => {
      const tab = nav.querySelector<HTMLElement>(".tab.active");
      line.style.opacity = tab ? "1" : "0";
      if (!tab) return;
      if (!animate) {
        // First paint and resize: snap, so the line is in place before any animation can run.
        const previous = line.style.transition;
        line.style.transition = "none";
        line.style.transform = `translateX(${tab.offsetLeft}px)`;
        line.style.width = `${tab.offsetWidth}px`;
        void line.offsetWidth;
        line.style.transition = previous;
      } else {
        line.style.transform = `translateX(${tab.offsetLeft}px)`;
        line.style.width = `${tab.offsetWidth}px`;
      }
    };
    move(placed.current);
    placed.current = true;
    // A count that appears or a font that loads changes the widths: follow without a tween.
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(() => move(false));
    observer?.observe(nav);
    nav.querySelectorAll(".tab").forEach((tab) => observer?.observe(tab));
    return () => observer?.disconnect();
  }, [pathname, items]);

  return (
    <nav ref={bar} className="tabs t-tabs" aria-label={label}>
      <span ref={pill} className="t-tabs-pill" aria-hidden="true" />
      {items.map((item) => (
        <NavLink key={item.to} to={item.to} end={item.end} className="tab t-tab">
          {item.label}
          {item.count !== undefined && item.count > 0 && <Badge count={item.count} label={`${item.count} ${item.label}`} />}
        </NavLink>
      ))}
    </nav>
  );
}
