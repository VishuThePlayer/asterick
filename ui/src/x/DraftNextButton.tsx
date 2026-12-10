import { Sparkles } from "lucide-react";

import { Button, type ButtonSize, type ButtonVariant } from "../ui/Button";
import { useDraftNext, useEngineRunning } from "./hooks";

type Props = { variant?: ButtonVariant; size?: ButtonSize };

/** Starts the engine on the next story; spins while any engine run is going, wherever it began. */
export function DraftNextButton({ variant = "primary", size = "md" }: Props) {
  const next = useDraftNext();
  const running = useEngineRunning();
  return (
    <Button variant={variant} size={size} icon={Sparkles} loading={running} onClick={() => next.mutate()}>
      Draft next story
    </Button>
  );
}
