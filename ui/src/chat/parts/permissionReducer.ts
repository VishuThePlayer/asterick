import type { Part, PermissionPart } from "../turns";
import type { PartReducer } from "./index";

/** The tool call a question belongs to, so an applied edit can be undone. */
/** The tool call a question belongs to, so an applied edit can be undone; `askedAt`, for the wait clock. */
export type Asked = PermissionPart & { callId?: string; askedAt?: string };

/** `permission_asked` adds a card; `permission_settled` folds it. A settled line with no card is an edit that went ahead on its own. */
export const permissionReducer: PartReducer = (parts, event) => {
  if (event.type === "permission_asked") {
    const running = [...parts].reverse().find((part) => part.kind === "tool" && part.state === "running");
    const card: Asked = {
      kind: "permission",
      id: event.id,
      tool: event.tool,
      summary: event.summary,
      detail: event.detail,
      choices: event.choices,
      warning: event.warning,
      files: event.files ?? null,
      settled: null,
      callId: running?.kind === "tool" ? running.id : undefined,
      askedAt: new Date().toISOString(),
    };
    return [...parts, card as Part];
  }
  if (event.type === "permission_settled") {
    const settled = { choice: event.choice, label: event.label };
    if (parts.some((part) => part.kind === "permission" && part.id === event.id)) {
      return parts.map((part) => (part.kind === "permission" && part.id === event.id ? { ...part, settled } : part));
    }
    const running = [...parts].reverse().find((part) => part.kind === "tool" && part.state === "running");
    const line: Asked = {
      kind: "permission",
      id: event.id,
      tool: running?.kind === "tool" ? running.name : "",
      summary: event.label,
      detail: "",
      choices: [],
      warning: null,
      settled,
      callId: running?.kind === "tool" ? running.id : undefined,
    };
    return [...parts, line as Part];
  }
  return parts;
};
