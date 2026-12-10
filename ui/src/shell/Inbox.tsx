import { Inbox as InboxIcon } from "lucide-react";

import { EmptyState } from "../ui/EmptyState";

/** Everything blocked on the user across workspaces. Nothing feeds it yet. */
export function Inbox() {
  return (
    <div className="scroll">
      <div className="column">
        <h1 className="page-title">Needs you</h1>
        <EmptyState icon={InboxIcon} title="Nothing needs you right now.">
          Approvals, questions and handoffs from the Job Manager will land here.
        </EmptyState>
      </div>
    </div>
  );
}
