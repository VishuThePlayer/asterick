// Readable names for the router's model ids, shared by the chat picker, the reply footer, Settings and X Manager.
// "relay:claude:sonnet" reads "Claude Sonnet", "openrouter:nvidia/nemotron-3-ultra-550b-a55b:free" reads
// "Nemotron 3 Ultra". An id this file does not know keeps its own name, without the provider and ":free".

const cap = (word: string) => (word ? word.charAt(0).toUpperCase() + word.slice(1) : word);

/** AI Studio's API ids as the picker names them; any other id is read like the Gemini API's. */
const AISTUDIO_NAMES: Record<string, string> = { "gemini-4-neon": "Gemini 4 Neon", "gemini-4-hydrogen": "Gemini 4 Hydrogen" };

/** A model's own id, without the provider: "gemini-3.5-flash", "openai/gpt-oss-120b", "claude:sonnet", "gemini-web:Neon", "aistudio:gemini-4-neon". */
export function prettyModel(id: string): string {
  const trimmed = id.trim();
  const [family = "", name = ""] = trimmed.split(":");
  if (family === "claude" && name) return `Claude ${cap(name)}`;
  if (family === "gemini-web" && name) return name;
  if (family === "aistudio" && name) return AISTUDIO_NAMES[name] ?? prettyModel(name);
  const bare = (trimmed.split("/").at(-1) ?? trimmed).replace(/:free$/, "");
  let match = /^gemini-(\d[\d.]*)-(flash|pro)(-lite)?(-preview)?$/i.exec(bare);
  if (match) return `Gemini ${match[1]} ${cap(match[2] ?? "")}${match[3] ? "-Lite" : ""}${match[4] ? " (preview)" : ""}`;
  match = /^gemini-(flash|pro)(-lite)?-latest$/i.exec(bare);
  if (match) return `Gemini ${cap(match[1] ?? "")}${match[2] ? "-Lite" : ""} (latest)`;
  match = /^gpt-oss-(\d+)b$/i.exec(bare);
  if (match) return `GPT-OSS ${match[1]}B`;
  match = /^nemotron-(\d[\d.]*)-([a-z]+)(?:-\d+b)?(?:-a\d+b)?(-vl)?$/i.exec(bare);
  if (match) return `Nemotron ${match[1]} ${cap(match[2] ?? "")}${match[3] ? " VL" : ""}`;
  match = /^qwen(\d[\d.]*)-(\d+)b$/i.exec(bare);
  if (match) return `Qwen ${match[1]} ${match[2]}B`;
  if (/^glm\b/i.test(bare)) return "GLM";
  return bare || trimmed;
}

/** A route step as a person reads it: "relay:claude:sonnet" is "Claude Sonnet", "glm" is "GLM (this machine)". */
export function modelName(step: string): string {
  if (step === "glm") return "GLM (this machine)";
  const at = step.indexOf(":");
  if (at < 0) return prettyModel(step);
  const provider = step.slice(0, at);
  const model = step.slice(at + 1);
  if (!["relay", "comma", "gemini", "groq", "openrouter"].includes(provider)) return prettyModel(step);
  return prettyModel(model) || step;
}

/** A route step on the routing page: Gemini web says how it is reached ("Neon, Gemini web (direct)" or "(via Relay)"). */
export function routeStepName(step: string): string {
  const web = /^(relay|comma):gemini-web(?::(.+))?$/.exec(step);
  if (!web) return modelName(step);
  return `${web[2] ?? "Default model"}, Gemini web (${web[1] === "comma" ? "direct" : "via Relay"})`;
}

/** Whether a step is the Relay fallback of Gemini web, listed apart and in no default. */
export const isRelayFallback = (step: string) => /^relay:gemini-web(:|$)/.test(step);

/** A served row's model as "claude:sonnet > unknown": the asked-for model, plus the one that answered when known and different. */
export function servedName(model: string): string {
  const [asked = "", served = ""] = model.split(" > ");
  const name = prettyModel(asked);
  const by = served.trim();
  return !by || by === "unknown" || prettyModel(by) === name ? name : `${name} (answered by ${prettyModel(by)})`;
}

const STEP = /\b(?:relay|comma|gemini|groq|openrouter):[\w.\/-]+(?::[\w.\/-]+)*/g;

/** Free text from the server with route steps in it ("the judge that answered (gemini:gemini-3.5-flash) is weaker") reads with names. */
export function friendlyIds(text: string): string {
  return text.replace(STEP, (step) => {
    // A trailing full stop belongs to the sentence, not to the id.
    const dot = /\.+$/.exec(step)?.[0] ?? "";
    return modelName(step.slice(0, step.length - dot.length)) + dot;
  });
}

/**
 * The picker's rows, one per name in each group: Gemini web reached directly (`comma:`) is the row, and every Relay route
 * to it moves to a folded "Via Relay" group. A second row with a name already listed in its group is dropped, so AI
 * Studio's "Gemini 3.5 Flash-Lite" stays beside the Gemini API's.
 */
export function dedupeModels<T extends { id: string; group?: string }>(rows: T[]): { main: T[]; relay: T[] } {
  const main: T[] = [];
  const relay: T[] = [];
  const named = new Set<string>();
  for (const row of rows) {
    if (isRelayFallback(row.id)) {
      relay.push(row);
      continue;
    }
    const name = `${row.group ?? ""}\u0000${modelName(row.id)}`;
    if (named.has(name)) continue;
    named.add(name);
    main.push(row);
  }
  return { main, relay };
}

/** The last model and thinking he sent with, and the level he last picked per model, kept for the next new chat. */
export type LastChoice = { model: string; thinking: string; levels: Record<string, string> };
const LAST_KEY = "asterick.chat.last";

export function readLast(storage: Pick<Storage, "getItem"> | null = globalThis.localStorage ?? null): LastChoice | null {
  try {
    const raw = storage?.getItem(LAST_KEY);
    const value = raw ? (JSON.parse(raw) as Partial<LastChoice>) : null;
    return value && typeof value.model === "string" && typeof value.thinking === "string" ? { model: value.model, thinking: value.thinking, levels: value.levels ?? {} } : null;
  } catch {
    return null;
  }
}

export function writeLast(change: { model?: string; thinking?: string }, storage: Pick<Storage, "getItem" | "setItem"> | null = globalThis.localStorage ?? null) {
  const was = readLast(storage) ?? { model: "auto", thinking: "off", levels: {} };
  const next: LastChoice = { ...was, ...change, levels: { ...was.levels } };
  if (change.thinking && next.model !== "auto") next.levels[next.model] = change.thinking;
  try {
    storage?.setItem(LAST_KEY, JSON.stringify(next));
  } catch {
    // A full or blocked storage only loses the memory, never the chat.
  }
}

/** The level a model starts at when picked: the one he last chose for it, else Low for Gemini web (the level with tools). */
export function levelFor(model: string, last: LastChoice | null): string | null {
  const known = last?.levels[model];
  if (known) return known;
  return /^(relay|comma):gemini-web(:|$)/.test(model) ? "low" : null;
}
