import { Check } from "lucide-react";
import { useState } from "react";

type Props = { initial: string; onSave: (text: string) => void; onCancel: () => void };

/** The edit box for one draft; nothing changes until Done. */
export function DraftEditor({ initial, onSave, onCancel }: Props) {
  const [value, setValue] = useState(initial);
  return (
    <>
      <textarea
        className="draft-edit"
        value={value}
        autoFocus
        aria-label="Edit draft text"
        onChange={(event) => setValue(event.target.value)}
        onKeyDown={(event) => {
          if (event.key !== "Escape") return;
          event.stopPropagation();
          onCancel();
        }}
      />
      <div className="draft-actions">
        <button type="button" className="chip-btn" onClick={onCancel}>Cancel</button>
        <button type="button" className="chip-btn strong" onClick={() => onSave(value)}>
          <Check aria-hidden="true" /> Done
        </button>
      </div>
    </>
  );
}
