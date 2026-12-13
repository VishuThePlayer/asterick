import { motion, useReducedMotion } from "motion/react";
import { Outlet, useLocation } from "react-router";

import { pageIn } from "./motion";

/**
 * A workspace's open tab. A new tab fades in over 250 ms with a 4 px rise (`pageIn`); there is no exit, so a tab never
 * waits for the last one to leave. Reduced motion shows it at once.
 */
export function TabPage() {
  const { pathname } = useLocation();
  const reduced = useReducedMotion();
  return (
    <motion.div key={pathname} className="tab-page" variants={pageIn} initial={reduced ? false : "hidden"} animate="shown">
      <Outlet />
    </motion.div>
  );
}
