import { useQuery } from "@tanstack/react-query";
import { Ellipsis } from "lucide-react";
import { useState } from "react";

import { api, type ChatChoice } from "../../api";
import { ChoiceChips, PrivateSwitch } from "../ChoiceChips";
import { BuildChip } from "./BuildChip";
import { ImageChip } from "./ImageChip";
import { MeterChip } from "./MeterChip";
import { ModeChip } from "./ModeChip";
import { ShieldChip } from "./ShieldChip";
import { WorkdirChip } from "./WorkdirChip";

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

/** A cap shows in the row itself only when it is set and over this share used. */
const HOT_CAP = 0.7;

/**
 * The composer's footer, one line always: the model (with its thinking level), the folder, the mode, Build, Image,
 * and an overflow for Private, Permissions and the caps. The cap shows in the row only when it is nearly used. Under
 * a narrow column the chips keep their icons and drop their words (a container query on `.chip-row`).
 */
export function ChipRow({ session, choice, hasMessages = false, disabled = false, onChange, workdir, onWorkdir }: Props) {
  const [more, setMore] = useState(false);
  const models = useQuery({ queryKey: ["chat-models"], queryFn: api.chatModels, staleTime: 15_000 });
  const cap = models.data?.find((row) => row.id === (choice.private ? "glm" : choice.model))?.cap ?? null;
  const hot = cap !== null && cap.limit > 0 && cap.used / cap.limit > HOT_CAP;
  const chip = { session, choice, onChange, disabled, workdir, onWorkdir };
  return (
    <div className="chip-area">
      <div className="chip-row">
        <ChoiceChips choice={choice} hasMessages={hasMessages} disabled={disabled} onChange={onChange} />
        <WorkdirChip {...chip} />
        <ModeChip {...chip} />
        <BuildChip {...chip} />
        <ImageChip {...chip} />
        {hot && <MeterChip {...chip} />}
        <button type="button" className="choice-chip chip-more" aria-expanded={more} aria-label="More chat settings" title="Private, permissions, caps" onClick={() => setMore((was) => !was)}>
          <Ellipsis aria-hidden />
          {choice.private && <span className="chip-more-dot" aria-hidden="true" />}
        </button>
      </div>
      {more && (
        <div className="chip-row chip-tray" role="group" aria-label="More chat settings">
          <PrivateSwitch choice={choice} hasMessages={hasMessages} disabled={disabled} onChange={onChange} />
          <ShieldChip {...chip} />
          {!hot && <MeterChip {...chip} />}
        </div>
      )}
    </div>
  );
}
