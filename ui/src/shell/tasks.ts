import { useSyncExternalStore } from "react";

import type { TaskNotice } from "../api";

/** What is queued or running; several screens read it, so it lives outside React's tree like the GPU queue. */
let active: TaskNotice[] = [];
const listeners = new Set<() => void>();
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => void listeners.delete(listener);
};
const set = (next: TaskNotice[]) => {
  active = next;
  listeners.forEach((listener) => listener());
};

export const isOpen = (task: Pick<TaskNotice, "state">) => task.state === "queued" || task.state === "running";

/** Records a change: an open task is added or updated, one that ended is dropped. */
export function applyTask(notice: TaskNotice) {
  const rest = active.filter((task) => task.id !== notice.id);
  set(isOpen(notice) ? [...rest, notice].sort((a, b) => a.id - b.id) : rest);
}

/** Replaces everything with what the server says is open, after connecting or reconnecting. */
export function resetTasks(tasks: TaskNotice[]) {
  set(tasks.filter(isOpen).sort((a, b) => a.id - b.id));
}

/** Every task that is queued or running, oldest first. */
export function useActiveTasks(): TaskNotice[] {
  return useSyncExternalStore(subscribe, () => active);
}

/** The open task of one of `kinds` for `owner`, if there is one. */
export function useOpenTask(owner: string, kinds: string[]): TaskNotice | undefined {
  return useActiveTasks().find((task) => task.owner === owner && kinds.includes(task.kind));
}

/** Whether any open task is of one of `kinds`, wherever it was started. */
export function useTasksRunning(kinds: string[]): boolean {
  return useActiveTasks().some((task) => kinds.some((kind) => task.kind === kind || (kind.endsWith(".") && task.kind.startsWith(kind))));
}

/** The screen a task's work shows up on, when it has one. */
export function ownerPath(task: Pick<TaskNotice, "kind" | "owner">): string | null {
  if (task.kind.startsWith("reply.")) return "/x";
  if (task.kind.startsWith("engine.") || task.kind.startsWith("draft.")) return "/x";
  if (task.kind === "x.refresh_own") return "/x/posts";
  if (task.kind === "learning.sync") return "/x/setup#voice";
  return null;
}

/** Kinds whose work has already started on X and cannot be dropped. */
export const NOT_CANCELLABLE = ["reply.compose", "reply.send", "draft.publish", "draft.press"];
