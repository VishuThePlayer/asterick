import type { Transition, Variants } from "motion/react";

/**
 * The motion tokens of styles.css, for `motion` components. The numbers are the ones transitions.dev uses (its own licence: free to use and modify):
 * one ease-out curve, 250 ms in, 150 ms out, 300 ms for a change of size, and small distances.
 */
export const EASE_OUT = [0.22, 1, 0.36, 1] as const;
export const DUR = { micro: 0.08, exit: 0.15, enter: 0.25, resize: 0.3, toast: 0.35, stagger: 0.04 } as const;

export const enter: Transition = { duration: DUR.enter, ease: EASE_OUT };
export const exit: Transition = { duration: DUR.exit, ease: EASE_OUT };
export const resize: Transition = { duration: DUR.resize, ease: EASE_OUT };

/** A card in a list: rises 8 px as it appears, shrinks a little as it leaves, and the list closes over it. */
export const cardItem: Variants = {
  hidden: { opacity: 0, y: 8 },
  shown: { opacity: 1, y: 0, transition: enter },
  gone: { opacity: 0, scale: 0.97, transition: exit },
};

/** A page or a section swapped in place: a short fade with a 4 px rise, no exit, so a tab never waits. */
export const pageIn: Variants = {
  hidden: { opacity: 0, y: 4 },
  shown: { opacity: 1, y: 0, transition: enter },
};

/** `cardItem` for a list whose first load staggers: pass the delay as `custom` (see `stagger`). */
export const listItem: Variants = {
  hidden: { opacity: 0, y: 8 },
  shown: (delay: number = 0) => ({ opacity: 1, y: 0, transition: { ...enter, delay } }),
  gone: { opacity: 0, scale: 0.97, transition: exit },
};

/** The first load of a list staggers 40 ms a row, capped at 8 rows. */
export const stagger = (index: number) => Math.min(index, 8) * DUR.stagger;
