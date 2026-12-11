import type { QueryClient } from "@tanstack/react-query";

import { api, type EngineReport, type TaskNotice } from "../api";
import type { ToastApi } from "../ui/Toast";
import { applyTask, isOpen, ownerPath } from "./tasks";

const DRAFT_QUERIES = [["drafts"], ["stories"], ["x-feed"]];

/** The queries a task's kind changes; a change to its progress or state reloads them. */
function queriesOf(kind: string): string[][] {
  if (kind === "reply.quote") return [["fresh-posts"], ...DRAFT_QUERIES];
  if (kind.startsWith("reply.")) return [["fresh-posts"], ["suggested-links"]];
  if (kind.startsWith("engine.")) return DRAFT_QUERIES;
  if (kind === "x.refresh_own") return [["my-posts"]];
  if (kind === "draft.publish") return [["drafts"]];
  if (kind === "learning.sync") return [["learning-sync"], ["rules"]];
  return [];
}

type Context = { queryClient: QueryClient; toast: ToastApi; open: (path: string) => void };

/** What the user is told when a task ends, for the ones whose screen says nothing itself. */
async function sayHowItEnded(notice: TaskNotice, { toast }: Context) {
  const task = await api.task(notice.id);
  if (notice.kind === "x.refresh_own") {
    const read = task.result as { seen: number; new: number } | null;
    if (read) toast.show({ message: `Read ${read.seen} posts, ${read.new} new` });
  } else if (notice.kind === "reply.quote") {
    const report = task.result as EngineReport | null;
    toast.show({ message: report?.drafts.length ? "Quote drafts are in the Queue" : "No quote draft passed the checks" });
  } else if (notice.kind.startsWith("engine.")) {
    const report = task.result as EngineReport | null;
    if (report?.skipped) toast.show({ message: report.skipped });
  }
}

/** Keeps the list of open tasks and every screen that shows their work current. */
export function onTaskEvent(notice: TaskNotice, context: Context) {
  applyTask(notice);
  for (const queryKey of queriesOf(notice.kind)) void context.queryClient.invalidateQueries({ queryKey });
  if (isOpen(notice) || notice.state === "cancelled") return;
  if (notice.state === "failed") {
    // The task may have failed with its screen closed, so say so once: what it was, why, and where to look.
    const path = ownerPath(notice);
    void api.task(notice.id).then((task) =>
      context.toast.show({
        message: `${notice.title}: ${task.error ?? "it failed"}`,
        tone: "error",
        action: path ? { label: "Open", onClick: () => context.open(path) } : undefined,
      }),
    );
  } else {
    void sayHowItEnded(notice, context);
  }
}
