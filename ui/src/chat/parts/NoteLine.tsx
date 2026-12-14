import type { Part } from "../turns";
import "./artifact-preview.css";

/** One quiet line under the answer: thinking not set, the model downgraded, older output shortened. */
export function NoteLine({ part }: { part: Part }) {
  if (part.kind !== "note") return null;
  return (
    <p className="reply-note" role="note" data-code={part.code}>
      {part.text}
    </p>
  );
}
