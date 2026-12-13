import type { Turn } from "../turns";

/** The one tool Plan mode runs besides the readers. */
export const PLAN_TOOL = "propose_plan";

/** A plan the model put in front of him; `id` is the tool call's, `arguments` its JSON. */
export type PlanPart = { kind: "plan"; id: string; arguments: string | null };

export type Plan = { title: string; steps: string[]; files: string[]; commands: string[] };

const strings = (value: unknown): string[] => (Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : []);

/** The plan in a call's arguments; null when they are not a plan. */
export function readPlan(text: string | null): Plan | null {
  if (!text) return null;
  try {
    const value: unknown = JSON.parse(text);
    if (typeof value !== "object" || value === null) return null;
    const { title, steps, files, commands } = value as Record<string, unknown>;
    if (typeof title !== "string") return null;
    return { title, steps: strings(steps), files: strings(files), commands: strings(commands) };
  } catch {
    return null;
  }
}

/** The steps as he reads and edits them: one numbered line each. */
export function planText(plan: Plan): string {
  return plan.steps.map((step, index) => `${index + 1}. ${step}`).join("\n");
}

/** What Approve sends: the plan as it was, or as he edited it. */
export function approval(edited: string | null): string {
  return edited === null ? "Go ahead with the plan." : `Go ahead with this plan:\n${edited}`;
}

/** The plan still waiting on him: the newest one, in the last turn, with nothing said after it. */
export function openPlan(turns: Turn[]): string | null {
  const last = turns.at(-1);
  if (last?.role !== "assistant") return null;
  const plan = last.parts.filter((part) => part.kind === "plan").at(-1);
  return plan?.id ?? null;
}
