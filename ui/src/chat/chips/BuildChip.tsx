import { Blocks } from "lucide-react";
import { motion } from "motion/react";
import { useRef, useState } from "react";

import type { BuildChoice } from "../../api";
import { Popover, popoverRow } from "../../kit/arc/Popover";
import type { ChipProps } from "./index";

const ROWS: { value: BuildChoice; label: string; line: string }[] = [
  {
    value: "auto",
    label: "Auto",
    line: "Files when a folder is set; an artifact card when there is none, or when you ask to only see it. Neon on High always gives an artifact.",
  },
  {
    value: "artifact",
    label: "Artifact",
    line: "Complete files in one answer, shown as a card to preview and save. Nothing is written until you Save. Works at thinking High, so Neon on High can still deliver code.",
  },
  {
    value: "files",
    label: "Files",
    line: "Works in the chat's folder with its tools: reads, edits and commands, step by step. Needs a folder. Neon on High has no tools.",
  },
];

/** Build: Auto, Artifact or Files. How a chat that is asked for code delivers it. */
export function BuildChip({ choice, onChange, disabled }: ChipProps) {
  const chip = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const build = choice.build ?? "auto";
  const shown = ROWS.find((row) => row.value === build) ?? ROWS[0];
  if (choice.private) return null;
  return (
    <>
      <button
        ref={chip}
        type="button"
        className={build === "auto" ? "choice-chip" : "choice-chip choice-chip-set"}
        data-build={build}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-label={`Build: ${shown?.label ?? "Auto"}`}
        title={`Build is ${shown?.label ?? "Auto"}: ${shown?.line ?? ""}`}
        disabled={disabled}
        onClick={() => setOpen((was) => !was)}
      >
        <Blocks aria-hidden />
        <span>Build: {shown?.label}</span>
      </button>
      <Popover open={open} onClose={() => setOpen(false)} anchor={chip} label="Build" className="choice-panel">
        <div className="choice-rows" role="radiogroup" aria-label="Build">
          {ROWS.map((row) => (
            <motion.button
              key={row.value}
              variants={popoverRow}
              type="button"
              role="radio"
              aria-checked={row.value === build}
              className="choice-row"
              data-picked={row.value === build || undefined}
              onClick={() => {
                setOpen(false);
                if (row.value !== build) onChange({ build: row.value });
              }}
            >
              <span className="choice-row-name">{row.label}</span>
              <span className="choice-row-line">{row.line}</span>
            </motion.button>
          ))}
        </div>
      </Popover>
    </>
  );
}
