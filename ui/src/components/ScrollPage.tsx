import type { ReactNode } from "react";

/** A scrolling page body with the centred column: 720 px for reading, up to 1120 px for tables. */
export function ScrollPage({ wide = false, children }: { wide?: boolean; children: ReactNode }) {
  return (
    <div className="scroll">
      <div className={`column ${wide ? "wide" : ""}`}>{children}</div>
    </div>
  );
}
