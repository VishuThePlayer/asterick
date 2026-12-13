import { useEffect, useRef, type ReactNode } from "react";

/**
 * A scrolling page body with its column, left-anchored on the header's edge. Every workspace page takes the page
 * width (--page); `prose` keeps the reading measure (--col) for a form or a body of text. Once it is scrolled the
 * scroller says so (`data-scrolled`), and a soft shade under the header shows that content runs beneath it.
 */
export function ScrollPage({ prose = false, children }: { prose?: boolean; children: ReactNode }) {
  const scroller = useScrollShade<HTMLDivElement>();
  return (
    <div ref={scroller} className="scroll">
      <div className={prose ? "column" : "column wide"}>{children}</div>
    </div>
  );
}

/** Sets `data-scrolled` on the element while it is scrolled more than 4 px (one passive listener). */
export function useScrollShade<E extends HTMLElement>() {
  const ref = useRef<E>(null);
  useEffect(() => {
    const node = ref.current;
    if (!node) return;
    const mark = () => node.toggleAttribute("data-scrolled", node.scrollTop > 4);
    mark();
    node.addEventListener("scroll", mark, { passive: true });
    return () => node.removeEventListener("scroll", mark);
  }, []);
  return ref;
}
