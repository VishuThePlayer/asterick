import type { ModelCall } from "../api";

const PROVIDER: Record<ModelCall["provider"], string> = { gemini: "Gemini", groq: "Groq", openrouter: "OpenRouter", relay: "Claude via Relay", glm: "GLM" };

/** "Gemini · gemini-3.5-flash-lite (key 2)": the provider and the model that answered. */
export function servedBy(call: ModelCall): string {
  if (call.provider === "glm") return "GLM · local";
  const model = (call.served_by ?? call.model).replace(/^claude:/, "");
  return `${PROVIDER[call.provider]} · ${model}${call.key ? ` (key ${call.key})` : ""}`;
}
