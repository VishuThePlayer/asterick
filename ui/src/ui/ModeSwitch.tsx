import { SegmentedControl } from "../kit/arc/SegmentedControl";

type Option<T extends string> = { value: T; label: string; /** Why it cannot be chosen now. */ disabled?: string; title?: string; tone?: "accent" };

type Props<T extends string> = { label: string; value: T; options: Option<T>[]; busy?: boolean; onChange: (value: T) => void };

/**
 * A few modes, one in force. Unlike SegmentedControl the arrows only move the focus: a mode is chosen with
 * Enter or Space, because one of them may send things. The pill glides to the mode in force (Arc's control).
 */
export function ModeSwitch<T extends string>({ label, value, options, busy = false, onChange }: Props<T>) {
  return <SegmentedControl className="mode-switch" label={label} value={value} options={options} busy={busy} commit="enter" onValueChange={onChange} />;
}
