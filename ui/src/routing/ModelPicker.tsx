import { Plus } from "lucide-react";
import { motion } from "motion/react";
import { useRef, useState } from "react";

import type { JobRoute } from "../api";
import { Popover, popoverRow } from "../kit/arc/Popover";
import { modelName } from "../modelNames";
import { Button } from "../ui/Button";

/** Every model Asterick knows that is not on this route. One the rules refuse is shown greyed, with the server's own reason. */
export function ModelPicker({ route, onRoute, onAdd }: { route: JobRoute; onRoute: string[]; onAdd: (step: string) => void }) {
  const anchor = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const rows = route.addable.filter((row) => !onRoute.includes(row.step));
  const ordered = [...rows.filter((row) => row.allowed), ...rows.filter((row) => !row.allowed)];
  return (
    <>
      <Button ref={anchor} variant="ghost" size="sm" icon={Plus} onClick={() => setOpen((was) => !was)} aria-expanded={open} disabled={ordered.length === 0}>
        Add a model
      </Button>
      <Popover open={open} onClose={() => setOpen(false)} anchor={anchor} label="Add a model" className="route-picker">
        <ul>
          {ordered.map((row) => (
            <motion.li key={row.step} variants={popoverRow}>
              <button
                type="button"
                disabled={!row.allowed}
                onClick={() => {
                  onAdd(row.step);
                  setOpen(false);
                }}
              >
                <span className="route-picker-name">{modelName(row.step)}</span>
                <code>{row.step}</code>
                {row.why_not && <span className="route-picker-why">{row.why_not}</span>}
              </button>
            </motion.li>
          ))}
        </ul>
      </Popover>
    </>
  );
}
