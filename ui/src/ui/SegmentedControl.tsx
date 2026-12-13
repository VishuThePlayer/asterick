import { SegmentedControl as ArcSegmentedControl } from "../kit/arc/SegmentedControl";

type Segment<T extends string> = { value: T; label: string; count?: number };

type Props<T extends string> = { label: string; value: T; options: Segment<T>[]; onChange: (value: T) => void };

/** One choice out of a few. Arrow keys move between them, like a radio group. Arc's control, at its small size. */
export function SegmentedControl<T extends string>({ label, value, options, onChange }: Props<T>) {
  return <ArcSegmentedControl className="segmented" size="sm" label={label} value={value} options={options} onValueChange={onChange} />;
}
