import { useMutation } from "@tanstack/react-query";
import { LoaderCircle } from "lucide-react";
import { useState } from "react";
import { NavLink } from "react-router";

import { api } from "../api";
import { Button } from "../ui/Button";
import { useToast } from "../ui/Toast";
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
      .map((draft) => ({ key: `draft-${draft.id}`, title: "Checking X…", note: draft.text.split("\n")[0] ?? "", path: "/x/queue", cancel: null })),
    ...fresh
      .filter((post) => post.reply?.stage === "posting")
      .map((post) => ({ key: `reply-${post.id}`, title: "Checking X…", note: `your reply to @${post.handle}`, path: "/x/replies", cancel: null })),
  ];
}

/** A chip in the sidebar footer, hidden when nothing is going on; opens to each item with a way to stop it. */
export function WorkingOn() {
  const items = useItems();
  const toast = useToast();
  const [open, setOpen] = useState(false);
  const cancel = useMutation({
    mutationFn: api.cancelTask,
    onError: (error) => toast.show({ message: error.message, tone: "error" }),
  });
  if (items.length === 0) return null;

  return (
    <div className="working" role="status">
      <button type="button" className="working-chip" aria-expanded={open} onClick={() => setOpen(!open)}>
        <LoaderCircle className="spin" aria-hidden="true" />
        <span className="truncate">{items.length === 1 ? items[0]?.title : `Working on ${items.length}`}</span>
      </button>
      {open && (
        <ul className="working-list">
          {items.map((item) => (
            <li key={item.key} className="working-item">
              {item.path ? (
                <NavLink to={item.path} className="link truncate">
                  {item.title}
                </NavLink>
              ) : (
                <span className="truncate">{item.title}</span>
              )}
              {item.cancel !== null && (
                <Button size="sm" variant="ghost" loading={cancel.isPending && cancel.variables === item.cancel} onClick={() => cancel.mutate(item.cancel as number)}>
                  Cancel
                </Button>
              )}
              {item.note && <span className="quiet working-note truncate">{item.note}</span>}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
