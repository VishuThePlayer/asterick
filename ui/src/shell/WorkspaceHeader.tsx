import type { ReactNode } from "react";

import { Tabs, type TabItem } from "../ui/Tabs";

type Props = { title: string; tabs?: TabItem[]; /** The one primary button. */ action?: ReactNode; /** A line of figures under the tabs, on the header's edges. */ strip?: ReactNode };

/** Page title, the workspace's one primary button, and its tabs. Every page has it, so the title never scrolls away. */
export function WorkspaceHeader({ title, tabs, action, strip }: Props) {
  return (
    <header className="workspace-header">
      <div className="workspace-title">
        <h1 className="page-title">{title}</h1>
        {action}
      </div>
      {tabs && tabs.length > 0 && <Tabs items={tabs} label={title} />}
      {strip}
    </header>
  );
}
