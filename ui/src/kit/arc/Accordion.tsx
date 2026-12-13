/*
 * Arc (uiarc.dev) Accordion. MIT, (c) 2026 Elia Kuratli.
 * Kept: the panel whose height follows its content on a spring that never overshoots, the content that settles
 * down into place with a brief focus pull, closed panels leaving the accessibility tree once they have collapsed,
 * the chevron on its own snappy spring, and the reduced-motion variants that land in one step.
 * Changed: Radix is not used, so the button and region carry their own ARIA; any number of panels may be open;
 * a row can show a quiet figure before the chevron; content may be a function of "is it open", so a panel can
 * fetch only when asked.
 */
import { ChevronDown } from "lucide-react";
import { motion, useReducedMotion } from "motion/react";
import type { TargetAndTransition, Variants } from "motion/react";
import { useId, useState } from "react";
import type { ReactNode } from "react";

import { motionTokens } from "./motion-tokens";
import styles from "./accordion.module.css";

export interface AccordionItem {
  id: string;
  title: ReactNode;
  /** A quiet figure before the chevron, such as a count. */
  meta?: ReactNode;
  content: ReactNode | ((open: boolean) => ReactNode);
  defaultOpen?: boolean;
}
export interface AccordionProps {
  items: AccordionItem[];
  label?: string;
  className?: string;
}

/** Height follows the content on a spring that never overshoots; closed panels leave the accessibility tree once they finish collapsing. */
const panelOpen: TargetAndTransition = { height: "auto", opacity: 1, visibility: "visible" };
const panelClosed: TargetAndTransition = { height: 0, opacity: 0, transitionEnd: { visibility: "hidden" } };
/** The answer settles down into place with a brief focus pull as the panel opens. */
const contentOpen: TargetAndTransition = { y: 0, filter: "blur(0px)", transitionEnd: { filter: "none" } };
const contentClosed: TargetAndTransition = { y: -6, filter: `blur(${motionTokens.blur.subtle}px)` };
const panelMotion: Variants = {
  open: { ...panelOpen, transition: { height: motionTokens.spring.smooth, opacity: { duration: motionTokens.duration.standard, ease: [...motionTokens.ease.enter] } } },
  closed: { ...panelClosed, transition: { height: motionTokens.spring.smooth, opacity: { duration: motionTokens.duration.fast, ease: [...motionTokens.ease.standard] } } },
};
const contentMotion: Variants = {
  open: { ...contentOpen, transition: { y: motionTokens.spring.smooth, filter: { duration: motionTokens.duration.standard, ease: [...motionTokens.ease.enter] } } },
  closed: { ...contentClosed, transition: { duration: motionTokens.duration.fast, ease: [...motionTokens.ease.standard] } },
};
/** Reduced motion: same end states in one step. */
const panelStill: Variants = { open: { ...panelOpen, transition: { duration: 0 } }, closed: { ...panelClosed, transition: { duration: 0 } } };
const contentStill: Variants = { open: { ...contentOpen, transition: { duration: 0 } }, closed: { ...contentClosed, transition: { duration: 0 } } };

export function Accordion({ items, label, className }: AccordionProps) {
  const uid = useId();
  const [open, setOpen] = useState<Record<string, boolean>>({});
  const reduced = useReducedMotion();
  return (
    <div className={[styles.accordion, className].filter(Boolean).join(" ")} role="group" aria-label={label}>
      {items.map((item) => {
        const isOpen = open[item.id] ?? item.defaultOpen ?? false;
        const [button, panel] = [`${uid}-${item.id}-b`, `${uid}-${item.id}-p`];
        return (
          <div className={styles.item} key={item.id}>
            <h4 className={styles.header}>
              <button type="button" id={button} className={styles.trigger} aria-expanded={isOpen} aria-controls={panel} onClick={() => setOpen((now) => ({ ...now, [item.id]: !isOpen }))}>
                <span className={styles.title}>{item.title}</span>
                {item.meta !== undefined && <span className={styles.meta}>{item.meta}</span>}
                <motion.span className={styles.icon} initial={false} animate={{ rotate: isOpen ? 180 : 0 }} transition={reduced ? { duration: 0 } : motionTokens.spring.snappy}>
                  <ChevronDown width={16} height={16} aria-hidden="true" />
                </motion.span>
              </button>
            </h4>
            {/* motion owns the height, so a toggle mid-flight retargets instead of restarting. */}
            <motion.div id={panel} role="region" aria-labelledby={button} className={styles.panel} initial={false} animate={isOpen ? "open" : "closed"} variants={reduced ? panelStill : panelMotion}>
              <motion.div className={styles.panelInner} variants={reduced ? contentStill : contentMotion}>
                {typeof item.content === "function" ? item.content(isOpen) : item.content}
              </motion.div>
            </motion.div>
          </div>
        );
      })}
    </div>
  );
}
