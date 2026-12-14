import type { AgentEvent, ToolSource } from "../../api";
import type { Part } from "../turns";

/** The pages Gemini grounded its own answer on: drawn as a Search slip before the answer's words. */
export type SourcesPart = { kind: "sources"; sources: ToolSource[] };

/** The parts with the sources in, once, before the answer's last words (or at the end when there are none). */
export function withSources(parts: Part[], sources: ToolSource[] | null | undefined): Part[] {
  if (!sources?.length || parts.some((part) => part.kind === "sources")) return parts;
  const slip: Part = { kind: "sources", sources };
  let at = parts.length - 1;
  while (at >= 0 && parts[at]?.kind !== "text") at -= 1;
  return at < 0 ? [...parts, slip] : [...parts.slice(0, at), slip, ...parts.slice(at)];
}

/** `sources` adds the slip. */
export function sourcesReducer(parts: Part[], event: AgentEvent): Part[] {
  return event.type === "sources" ? withSources(parts, event.sources) : parts;
}
