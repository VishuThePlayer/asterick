import { useMutation } from "@tanstack/react-query";
import { LoaderCircle } from "lucide-react";
import { motion } from "motion/react";
import { useCallback, useRef, useState } from "react";
import { NavLink } from "react-router";

import { api } from "../api";
import { Popover, popoverRow } from "../kit/arc/Popover";
import { Collapsible } from "../kit/board/SidebarRail";
import { Button } from "../ui/Button";
import { useToast } from "../ui/Toast";
import { Tooltip } from "../ui/Tooltip";
import { useDrafts, useFreshPosts } from "../x/hooks";
import { NOT_CANCELLABLE, ownerPath, useActiveTasks } from "./tasks";

type Item = { key: string; title: string; note: string | null; path: string | null; cancel: number | null };

/** What Asterick is doing for the user right now: running tasks, and posts it is looking for on X. */
function useItems(): Item[] {
  const tasks = useActiveTasks();
  const drafts = useDrafts().data ?? [];
  const fresh = useFreshPosts().data ?? [];
  return [
    ...tasks.map((task) => ({
      key: `task-${task.id}`,
      title: task.title,
      note: task.progress ?? (task.state === "queued" ? "Waiting its turn" : null),
      path: ownerPath(task),
      cancel: NOT_CANCELLABLE.includes(task.kind) ? null : task.id,
    })),
    ...drafts
      .filter((draft) => draft.stage === "posting")
      .map((draft) => ({ key: `draft-${draft.id}`, title: "Checking X…", note: draft.text.split("\n")[0] ?? "", path: "/x", cancel: null })),
    ...fresh
      .filter((post) => post.reply?.stage === "posting")
      .map((post) => ({ key: `reply-${post.id}`, title: "Checking X…", note: `your reply to @${post.handle}`, path: "/x", cancel: null })),
  ];
}

/** A line in the sidebar footer, absent when nothing is going on; it opens a panel with each item and a way to stop it. */
export function WorkingOn({ rail = false }: { rail?: boolean }) {
  const items = useItems();
  const toast = useToast();
  const [open, setOpen] = useState(false);
  const chip = useRef<HTMLButtonElement>(null);
  const close = useCallback(() => setOpen(false), []);
  const cancel = useMutation({
    mutationFn: api.cancelTask,
    onError: (error) => toast.show({ message: error.message, tone: "error" }),
  });
  // The row keeps its height when nothing runs, so Settings below it never moves.
  if (items.length === 0) return <div className="working" aria-hidden="true" />;
  const summary = items.length === 1 ? (items[0]?.title ?? "") : `Working on ${items.length}`;

  return (
    <div className="working" role="status">
      <Tooltip label={summary} side="right" disabled={!rail || open}>
        <button ref={chip} type="button" className="working-chip" aria-expanded={open} aria-label={rail ? summary : undefined} onClick={() => setOpen(!open)}>
          <span className="service-mark"><LoaderCircle className="spin" aria-hidden="true" /></span>
          <Collapsible collapsed={rail}><span className="truncate">{summary}</span></Collapsible>
        </button>
      </Tooltip>
      <Popover open={open} onClose={close} anchor={chip} label="Working on" side={rail ? "right" : "top"}>
        <ul className="working-list">
          {items.map((item) => (
            <motion.li key={item.key} className="working-item" variants={popoverRow}>
              {item.path ? (
                <NavLink to={item.path} className="working-title truncate" onClick={close}>
                  {item.title}
                </NavLink>
              ) : (
                <span className="working-title truncate">{item.title}</span>
              )}
              {item.cancel !== null && (
                <Button size="sm" variant="ghost" loading={cancel.isPending && cancel.variables === item.cancel} onClick={() => cancel.mutate(item.cancel as number)}>
                  Cancel
                </Button>
              )}
              {item.note && <span className="working-note truncate">{item.note}</span>}
            </motion.li>
          ))}
        </ul>
      </Popover>
    </div>
  );
}
