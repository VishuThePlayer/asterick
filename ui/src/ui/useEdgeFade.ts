import { useLayoutEffect, type RefObject } from "react";

/**
 * Arc's edge fade (lifted from kit/arc/SegmentedControl): a row that scrolls sideways fades out on the side that has
 * more to see, so a clipped tab or column reads as scrolling. Sets `data-fade-start` / `data-fade-end`; the mask is
 * `.edge-fade` in ui.css. `select` picks a scroller inside the ref'd element (a table inside its block).
 */
export function useEdgeFade(ref: RefObject<HTMLElement | null>, select?: string) {
  useLayoutEffect(() => {
    const host = ref.current;
    const node = select ? host?.querySelector<HTMLElement>(select) : host;
    if (!node) return;
    node.classList.add("edge-fade");
    const edges = () => {
      const rest = node.scrollWidth - node.clientWidth - node.scrollLeft;
      node.toggleAttribute("data-fade-start", node.scrollLeft > 1);
      node.toggleAttribute("data-fade-end", rest > 1);
    };
    edges();
    node.addEventListener("scroll", edges, { passive: true });
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(edges);
    observer?.observe(node);
    if (node.firstElementChild) observer?.observe(node.firstElementChild);
    return () => {
      node.removeEventListener("scroll", edges);
      observer?.disconnect();
    };
  });
}
