import type { ReactNode } from "react";

/**
 * A scrolling page body with its column, left-anchored on the header's edge. Every workspace page takes the page
 * width (--page); `prose` keeps the reading measure (--col) for a form or a body of text.
 */
export function ScrollPage({ prose = false, children }: { prose?: boolean; children: ReactNode }) {
  return (
    <div className="scroll">
      <div className={prose ? "column" : "column wide"}>{children}</div>
    </div>
  );
}
