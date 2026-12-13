/**
 * An EventSource that lets go of its connection while the page is in the back/forward cache. Chrome keeps a page it
 * navigated away from alive, open streams included, and a browser holds only six connections to one host: after a
 * few full loads in one tab the old pages' streams took them all, and the next page waited forever on its first
 * request ("Connecting…" on /settings, U4). Closed on `pagehide`, opened again when the page comes back.
 * `setup` wires the handlers on each new source. Returns the cleanup.
 */
export function liveEventSource(url: string | (() => string), setup: (source: EventSource) => void): () => void {
  let source: EventSource | null = null;
  const open = () => {
    source?.close();
    source = new EventSource(typeof url === "function" ? url() : url);
    setup(source);
  };
  const hide = () => {
    source?.close();
    source = null;
  };
  const show = (event: PageTransitionEvent) => {
    if (event.persisted && source === null) open();
  };
  open();
  window.addEventListener("pagehide", hide);
  window.addEventListener("pageshow", show);
  return () => {
    window.removeEventListener("pagehide", hide);
    window.removeEventListener("pageshow", show);
    hide();
  };
}

/** Runs `close` when the page goes into the back/forward cache, for a stream that manages its own reconnects. */
export function onPageHide(close: () => void): () => void {
  window.addEventListener("pagehide", close);
  return () => window.removeEventListener("pagehide", close);
}
