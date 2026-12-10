import { Check } from "lucide-react";
import { useState } from "react";

import { Button } from "../ui/Button";
import { Textarea } from "../ui/Field";

type Props = { initial: string; onSave: (text: string) => void; onCancel: () => void };

/** The edit box for one draft; nothing changes until Done. */
export function DraftEditor({ initial, onSave, onCancel }: Props) {
  const [value, setValue] = useState(initial);
  return (
    <>
      <Textarea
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
        <Button size="sm" variant="ghost" onClick={onCancel}>Cancel</Button>
        <Button size="sm" variant="primary" icon={Check} onClick={() => onSave(value)}>Done</Button>
      </div>
    </>
  );
}
