import { Moon, Sun } from "lucide-react";
import { AnimatePresence, motion, useReducedMotion } from "motion/react";

type Props = { dark?: boolean; size?: number; strokeWidth?: number; className?: string };

/** A sun, or a moon when `dark`. The glyph turns in with a fade. */
export function ThemeIcon({ dark = false, size = 16, strokeWidth = 1.75, className }: Props) {
  const still = useReducedMotion();
  const Icon = dark ? Moon : Sun;
  return (
    <span className={className} style={{ display: "inline-flex", width: size, height: size }} aria-hidden="true">
      <AnimatePresence initial={false} mode="popLayout">
        <motion.span
          key={dark ? "moon" : "sun"}
          className="theme-icon-glyph"
          style={{ display: "inline-flex" }}
          initial={still ? false : { rotate: -90, opacity: 0 }}
          animate={{ rotate: 0, opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: 0.28, ease: [0.22, 1, 0.36, 1] }}
        >
          <Icon size={size} strokeWidth={strokeWidth} />
        </motion.span>
      </AnimatePresence>
    </span>
  );
}
