import { useEffect, useLayoutEffect, useRef, useState } from "react";

import { useEdgeFade } from "../ui/useEdgeFade";

type Item = { id: string; label: string; note?: string | number };

/**
 * Links to the sections of a long page, sticky at the top of the scroll. Each moves the focus to its section, so the
 * keyboard lands there too. The section in view is ink with a 1 px underline that slides to it (transitions.dev
 * "Tabs sliding", driven the way `ui/Tabs.tsx` drives it: the script measures, CSS moves).
 */
export function JumpNav({ label, items }: { label: string; items: Item[] }) {
  const [active, setActive] = useState(items[0]?.id);
  const bar = useRef<HTMLElement>(null);
  useEdgeFade(bar);
  const pill = useRef<HTMLSpanElement>(null);
  const placed = useRef(false);
  const ids = items.map((item) => item.id).join("|");

  // The section nearest the top of the reading area is the one in view.
  useEffect(() => {
    if (typeof IntersectionObserver === "undefined") return;
    const root = bar.current?.closest(".scroll") ?? null;
    const seen = new IntersectionObserver(
      (entries) => {
        const top = entries.filter((entry) => entry.isIntersecting).sort((a, b) => a.boundingClientRect.top - b.boundingClientRect.top)[0];
        if (top) setActive(top.target.id);
      },
      { root, rootMargin: "-10% 0px -70% 0px" },
    );
    ids.split("|").forEach((id) => {
      const element = document.getElementById(id);
      if (element) seen.observe(element);
    });
    return () => seen.disconnect();
  }, [ids]);

  useLayoutEffect(() => {
    const nav = bar.current,
      line = pill.current;
    if (!nav || !line) return;
    const move = (tween: boolean) => {
      const link = nav.querySelector<HTMLElement>('[aria-current="location"]');
      line.style.opacity = link ? "1" : "0";
      if (!link) return;
      const previous = line.style.transition;
      if (!tween) line.style.transition = "none";
      line.style.transform = `translateX(${link.offsetLeft}px)`;
      line.style.width = `${link.offsetWidth}px`;
      if (!tween) {
        void line.offsetWidth;
        line.style.transition = previous;
      }
    };
    move(placed.current);
    placed.current = true;
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(() => move(false));
    observer?.observe(nav);
    return () => observer?.disconnect();
  }, [active, ids]);

  const go = (id: string) => {
    const section = document.getElementById(id);
    if (!section) return;
    setActive(id);
    // Scroll the page's own scroller only: scrollIntoView would scroll every ancestor, the shell included (U1).
    const scroller = section.closest<HTMLElement>(".scroll");
    if (scroller) {
      const sticky = bar.current?.offsetHeight ?? 44;
      const top = section.getBoundingClientRect().top - scroller.getBoundingClientRect().top + scroller.scrollTop - sticky;
      const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
      scroller.scrollTo({ top, behavior: reduced ? "auto" : "smooth" });
    }
    section.focus({ preventScroll: true });
  };
  return (
    <nav ref={bar} className="jump-nav t-tabs" aria-label={label}>
      {items.map((item) => (
        <a
          key={item.id}
          className="t-tab"
          href={`#${item.id}`}
          aria-current={item.id === active ? "location" : undefined}
          onClick={(event) => {
            event.preventDefault();
            go(item.id);
          }}
        >
          {item.label}
          {item.note !== undefined && <span>{item.note}</span>}
        </a>
      ))}
      <span ref={pill} className="t-tabs-pill" aria-hidden="true" />
    </nav>
  );
}
