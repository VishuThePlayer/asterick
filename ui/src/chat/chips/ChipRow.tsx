import type { ChatChoice } from "../../api";
import { ChoiceChips } from "../ChoiceChips";
import { CHIPS } from "./index";

type Props = {
  session: number | null;
  choice: ChatChoice;
  hasMessages?: boolean;
  disabled?: boolean;
  onChange: (change: Partial<ChatChoice>) => void;
  /** Before the chat exists: the working folder held for the first message. */
  workdir?: string | null;
  onWorkdir?: (path: string | null) => void;
};

/** The composer's footer: the model, thinking and lock chips, then every chip in `CHIPS`. */
export function ChipRow({ session, choice, hasMessages = false, disabled = false, onChange, workdir, onWorkdir }: Props) {
  const chips = <ChoiceChips choice={choice} hasMessages={hasMessages} disabled={disabled} onChange={onChange} />;
  if (CHIPS.length === 0) return chips;
  return (
    <div className="chip-row">
      {chips}
      {CHIPS.map((Chip, index) => (
        <Chip key={index} session={session} choice={choice} onChange={onChange} disabled={disabled} workdir={workdir} onWorkdir={onWorkdir} />
      ))}
    </div>
  );
}
