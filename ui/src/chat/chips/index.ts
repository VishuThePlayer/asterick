import type { ComponentType } from "react";

import type { ChatChoice } from "../../api";
import { BuildChip } from "./BuildChip";
import { ImageChip } from "./ImageChip";
import { MeterChip } from "./MeterChip";
import { ModeChip } from "./ModeChip";
import { ShieldChip } from "./ShieldChip";
import { WorkdirChip } from "./WorkdirChip";

/** What every chip after the model, thinking and lock chips is given. */
export type ChipProps = {
  /** Null before the chat exists. */
  session: number | null;
  choice: ChatChoice;
  onChange: (change: Partial<ChatChoice>) => void;
  disabled: boolean;
  /** Before the chat exists: the working folder the page holds for the first message. */
  workdir?: string | null;
  onWorkdir?: (path: string | null) => void;
};

/** Each level adds its chip here: one line. They follow today's chips in this order. */
export const CHIPS: ComponentType<ChipProps>[] = [WorkdirChip, ShieldChip, ModeChip, BuildChip, ImageChip, MeterChip];
