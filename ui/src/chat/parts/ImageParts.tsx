import { lazy, Suspense, type CSSProperties } from "react";

import type { Part } from "../turns";
import { ratioOf } from "./imageReducer";

/** The picture card with its lightbox, developing tray and failure words: one chunk, fetched on first use. */
export const loadImageParts = () => import("./ImageCard");
const Card = lazy(() => loadImageParts().then((module) => ({ default: module.ImageCard })));

/** The picture card from its chunk. Until it is in, an empty tray at the asked ratio holds its place. */
export function ImageCard({ part }: { part: Part }) {
  const [w, h] = part.kind === "image" ? ratioOf(part.aspect) : [1, 1];
  return (
    <Suspense fallback={<div className="img-frame" style={{ "--w": w, "--h": h } as CSSProperties} aria-hidden />}>
      <Card part={part} />
    </Suspense>
  );
}
