import { Children, type ReactNode } from "react";

/** The slot to the right of the thread, such as the terminal pane. With nothing in it, it takes no room. */
export function SidePane({ children }: { children?: ReactNode }) {
  if (Children.toArray(children).length === 0) return null;
  return (
    <aside className="side-pane" aria-label="Side pane">
      {children}
    </aside>
  );
}
