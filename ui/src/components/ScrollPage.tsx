import type { ReactNode } from "react";

/** A scrolling page body with the centred column used by every X Manager tab. */
export function ScrollPage({ wide = false, children }: { wide?: boolean; children: ReactNode }) {
  return (
    <div className="scroll">
      <div className={`column ${wide ? "wide" : ""}`}>{children}</div>
    </div>
  );
}
