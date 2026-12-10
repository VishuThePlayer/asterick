import { Briefcase, Inbox as InboxIcon } from "lucide-react";
import { Link } from "react-router";

import { ScrollPage } from "../components/ScrollPage";
import { firstLine } from "../jobs/format";
import { HandoffAction } from "../jobs/HandoffAction";
import { acknowledge, useNeedsYou, type NeedsYouItem } from "../jobs/needsYou";
import { needsPhrase } from "../jobs/pending";
import { buttonClass, Button } from "../ui/Button";
import { EmptyState } from "../ui/EmptyState";
import { FeedRow } from "../ui/FeedRow";
import { StatusDot } from "../ui/Status";

/** Everything blocked on the user across workspaces. Only the Job Manager reports anything so far; X drafts live in X Manager. */
export function Inbox() {
  const items = useNeedsYou();
  return (
    <ScrollPage>
      <h1 className="page-title">Needs you</h1>
      {items.length === 0 && (
        <EmptyState icon={InboxIcon} title="Nothing needs you right now.">
          Approvals, questions, handoffs and failed runs from the Job Manager will land here.
        </EmptyState>
      )}
      <div className="inbox-list">
        {items.map((item) => <InboxRow key={item.kind === "prompt" ? item.item.interaction.id : item.run.id} item={item} />)}
      </div>
    </ScrollPage>
  );
}

function InboxRow({ item }: { item: NeedsYouItem }) {
  if (item.kind === "prompt") {
    return (
      <FeedRow
        tone="attention"
        leading={<Briefcase aria-label="Job Manager" />}
        title={item.item.run.title}
        meta={<span>{needsPhrase(item.item)}</span>}
        time={item.at}
        actions={<HandoffAction item={item.item} variant="primary" />}
      />
    );
  }
  return (
    <FeedRow
      leading={<StatusDot status="failed" />}
      title={item.run.title}
      meta={<span>The run failed</span>}
      error={firstLine(item.run.result) || undefined}
      time={item.at}
      actions={
        <>
          <Link to="/jobs/runs" className={buttonClass({ size: "sm" })}>View run</Link>
          <Button size="sm" variant="ghost" onClick={() => acknowledge(item.run.id)}>Dismiss</Button>
        </>
      }
    />
  );
}
