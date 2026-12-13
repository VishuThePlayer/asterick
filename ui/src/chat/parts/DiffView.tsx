import "./permission.css";

/** A unified diff with its added and removed lines told apart; the file headers are left out. */
export function DiffView({ diff }: { diff: string }) {
  const lines = diff.replace(/\r\n?/g, "\n").replace(/\n$/, "").split("\n");
  return (
    <pre className="diff-view" tabIndex={0} aria-label="The change">
      {lines
        .filter((line) => !line.startsWith("+++") && !line.startsWith("---"))
        .map((line, index) => {
          const kind = line.startsWith("@@") ? "hunk" : line.startsWith("+") ? "add" : line.startsWith("-") ? "del" : "same";
          return (
            <span key={index} className={`diff-line diff-${kind}`}>
              {kind === "add" && <span className="sr-only">added: </span>}
              {kind === "del" && <span className="sr-only">removed: </span>}
              {line || " "}
              {"\n"}
            </span>
          );
        })}
    </pre>
  );
}

/** Added and removed line counts of a unified diff. */
export function diffCounts(diff: string): { added: number; removed: number } {
  let added = 0;
  let removed = 0;
  for (const line of diff.split("\n")) {
    if (line.startsWith("+++") || line.startsWith("---")) continue;
    if (line.startsWith("+")) added += 1;
    else if (line.startsWith("-")) removed += 1;
  }
  return { added, removed };
}
