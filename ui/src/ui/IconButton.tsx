import type { LucideIcon } from "lucide-react";
import type { ComponentProps } from "react";

import { cx } from "./cx";
import { Tooltip } from "./Tooltip";

type Props = Omit<ComponentProps<"button">, "children"> & {
  icon: LucideIcon;
  /** Names the button for screen readers and shows as its tooltip. */
  label: string;
  /** Appended to the tooltip, e.g. "←". */
  shortcut?: string;
  size?: "sm" | "md";
};

export function IconButton({ icon: Icon, label, shortcut, size = "md", className, type = "button", ...rest }: Props) {
  return (
    <Tooltip label={shortcut ? `${label} (${shortcut})` : label}>
      <button {...rest} type={type} className={cx("icon-btn", `icon-btn-${size}`, className)} aria-label={label}>
        <Icon aria-hidden="true" />
      </button>
    </Tooltip>
  );
}
