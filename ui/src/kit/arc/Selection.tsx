/*
 * Arc (uiarc.dev) Tree View, its selection fill. MIT, (c) 2026 Elia Kuratli.
 * Kept: one fill shared by the rows of a list through a layout id, so choosing another row makes it glide there on
 * the morph spring instead of jumping; a row that is leaving drops its fill at once; reduced motion moves it in one
 * step.
 * Changed: taken out of the tree so that a plain list of links (the Settings sections) can use it. The fill is our
 * hover tone on a 6 px radius.
 */
import { motion, useIsPresent, useReducedMotion } from "motion/react";

import { motionTokens } from "./motion-tokens";

export function Selection({ layoutId, className }: { layoutId: string; className?: string }) {
  const present = useIsPresent();
  const reduced = useReducedMotion() ?? false;
  if (!present) return null;
  return <motion.span aria-hidden="true" layoutId={layoutId} className={className} style={{ position: "absolute", inset: 0, zIndex: 0, borderRadius: "var(--r-sm)", background: "var(--hover)" }} transition={reduced ? { duration: 0 } : motionTokens.spring.morph} />;
}
