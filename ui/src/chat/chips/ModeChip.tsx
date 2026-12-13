import type { ChatMode } from "../../api";
import { ModeSwitch } from "../../ui/ModeSwitch";
import type { ChipProps } from "./index";
import "./mode-chip.css";

const MODES: { value: ChatMode; label: string; title: string }[] = [
  { value: "ask", label: "Ask", title: "Every edit and command asks first" },
  { value: "plan", label: "Plan", title: "It reads and proposes a plan; nothing changes until you approve" },
  { value: "auto_edits", label: "Auto-accept edits", title: "Edits inside the working folder go ahead; commands and protected files still ask" },
];

/** How much the chat does on its own. Chosen by click, or Enter and Space on the focused mode; arrows only move the focus. */
export function ModeChip({ choice, onChange, disabled }: ChipProps) {
  const mode = choice.mode ?? "ask";
  return (
    <span className="mode-chip" data-mode={mode}>
      <ModeSwitch label="Mode" value={mode} options={MODES} busy={disabled} onChange={(next) => onChange({ mode: next })} />
    </span>
  );
}
