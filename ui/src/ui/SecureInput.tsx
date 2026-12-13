import type { ComponentProps } from "react";

import { PasswordField } from "../kit/arc/PasswordField";

type Props = Omit<ComponentProps<"input">, "type"> & { /** Names the field for screen readers. */ label: string; invalid?: boolean };

/** A masked field for a password or a username. It starts hidden, never offers to remember, and the value stays with whoever owns it. Arc's password field. */
export function SecureInput({ label, autoComplete = "off", ...rest }: Props) {
  return <PasswordField {...rest} label={label} autoComplete={autoComplete} spellCheck={false} autoCapitalize="off" />;
}
