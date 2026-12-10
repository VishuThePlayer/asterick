import { Eye, EyeOff } from "lucide-react";
import { useState, type ComponentProps } from "react";

import { Input } from "./Field";
import { IconButton } from "./IconButton";

type Props = Omit<ComponentProps<typeof Input>, "type"> & { /** Names the field for screen readers. */ label: string };

/** A masked field for a password or a username. It starts hidden, never offers to remember, and the value stays with whoever owns it. */
export function SecureInput({ label, autoComplete = "off", ...rest }: Props) {
  const [shown, setShown] = useState(false);
  return (
    <span className="secure-input">
      <Input {...rest} type={shown ? "text" : "password"} aria-label={label} autoComplete={autoComplete} spellCheck={false} autoCapitalize="off" />
      <IconButton icon={shown ? EyeOff : Eye} label={shown ? "Hide" : "Show"} size="sm" aria-pressed={shown} disabled={rest.disabled} onClick={() => setShown(!shown)} />
    </span>
  );
}
