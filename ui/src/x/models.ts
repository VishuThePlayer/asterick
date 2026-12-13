import type { ModelCall } from "../api";
import { prettyModel } from "../modelNames";

/** "Gemini 3.5 Flash-Lite (key 2)", "Claude Sonnet": the model that answered, by its readable name. */
export function servedBy(call: ModelCall): string {
  if (call.provider === "glm") return "GLM (this machine)";
  const asked = prettyModel(call.model);
  // Relay names its own backend in served_by ("unknown" when it says nothing); the asked-for model reads better.
  const served = call.provider !== "relay" && call.served_by && call.served_by !== "unknown" ? prettyModel(call.served_by) : asked;
  return `${served}${call.key ? ` (key ${call.key})` : ""}`;
}
