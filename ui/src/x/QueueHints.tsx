type Props = { approved: boolean; picking: boolean; canQuote: boolean };
type Hint = [key: string, label: string];

function hintsFor({ approved, picking, canQuote }: Props): Hint[] {
  if (!picking) return [["→", approved ? "post" : "approve"], ["←", "discard"], ["E", "edit"], ["N", "next story"]];
  const hints: Hint[] = [["Enter", "post"]];
  if (canQuote) hints.push(["R", "reply"], ["Q", "quote"]);
  hints.push(["Esc", "back"]);
  return hints;
}

/** The keys that work on the focused card: four at most, right under the cards. `?` has the rest. */
export function QueueHints(props: Props) {
  return (
    <p className="queue-hint">
      {hintsFor(props).map(([key, label]) => (
        <span key={key}>
          <kbd>{key}</kbd> {label} ·{" "}
        </span>
      ))}
      <kbd>?</kbd> all shortcuts
    </p>
  );
}
