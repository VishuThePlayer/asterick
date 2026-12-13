import { Switch as ArcSwitch } from "../kit/arc/Switch";

type Props = { checked: boolean; label: string; onChange: (checked: boolean) => void; /** Its change is being stored. */ busy?: boolean; disabled?: boolean; title?: string };

/** On or off for something that takes effect at once. The engine is Arc's switch (kit/arc/Switch); `label` names it for screen readers. */
export function Switch({ checked, label, onChange, busy, disabled, title }: Props) {
  return <ArcSwitch checked={checked} aria-label={label} onCheckedChange={onChange} busy={busy} disabled={disabled} title={title} />;
}
