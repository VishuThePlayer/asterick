import { lazy, Suspense } from "react";

const load = () => import("./Markdown");
// Started here, at module scope, so the chunk is fetched while the entry is still being parsed. A failed fetch is
// tried once more when the first reply needs it.
const loading = load();
const Lazy = lazy(() => loading.catch(load).then((module) => ({ default: module.Markdown })));

/**
 * `Markdown` from its own chunk. Until the chunk is there the same text is shown as plain lines in the reading font,
 * so the height is close and the swap is one frame. Never a spinner.
 */
export function Markdown({ children, streaming = false }: { children: string; streaming?: boolean }) {
  return (
    <Suspense fallback={<div className="prose" style={{ whiteSpace: "pre-wrap" }}>{children}</div>}>
      <Lazy streaming={streaming}>{children}</Lazy>
    </Suspense>
  );
}
