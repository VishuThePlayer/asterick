import { parseHTML } from 'linkedom';

const globals = globalThis as Record<string, unknown>;
const KEYS = ['document', 'window', 'location', 'getComputedStyle', 'Node', 'HTMLElement', 'HTMLImageElement', 'HTMLInputElement', 'HTMLTextAreaElement', 'HTMLVideoElement', 'HTMLIFrameElement'];

/** Install a saved page as the global document (linkedom has no layout: every box is 10x10 unless a test says otherwise). */
export function installPage(html: string, href = 'https://example.com/') {
  const dom = parseHTML(html);
  const w = dom.window as unknown as Record<string, unknown> & { Element: { prototype: object } };
  (w.Element.prototype as unknown as { getBoundingClientRect: () => unknown }).getBoundingClientRect = () => ({ width: 10, height: 10, left: 0, top: 0, right: 10, bottom: 10, x: 0, y: 0 });
  Object.assign(globals, { document: dom.document, window: dom.window, location: { href, hostname: new URL(href).hostname }, getComputedStyle: () => ({ display: 'block', visibility: 'visible', overflowY: 'visible' }) });
  for (const key of KEYS.slice(4)) globals[key] = w[key] ?? class {};
  globals.Node = w.Node ?? { TEXT_NODE: 3 };
  (dom.window as unknown as { innerWidth: number; innerHeight: number }).innerWidth = 1000;
  (dom.window as unknown as { innerWidth: number; innerHeight: number }).innerHeight = 800;
  return dom;
}
export const removePage = () => { for (const key of KEYS) delete globals[key]; };
