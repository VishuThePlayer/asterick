// The chat's small notices, kept free of views so node's test runner can load them.
import type { AgentEvent } from "../../api";
import type { Part } from "../turns";

/** The window event that opens the folder chip's picker. */
export const PICK_FOLDER = "asterick:pick-folder";
/** The window event the folder chip sends once he picked a folder (detail: `{ session }`). */
export const FOLDER_PICKED = "asterick:folder-picked";

/** Adds the "Pick a folder" action once per reply. */
export function noFolder(parts: Part[], event: AgentEvent): Part[] {
  if (event.type !== "no_folder" || parts.some((part) => part.kind === "no_folder")) return parts;
  return [...parts, event.missing ? { kind: "no_folder", missing: event.missing } : { kind: "no_folder" }];
}

/**
 * What the Pick a folder card says: the folder he picked is gone, there is none, or he has picked one (done). A
 * folder that is set but deleted is not done.
 */
export function folderCardState(part: { missing?: string }, workdir: { workdir: string | null; exists?: boolean } | null | undefined): { text: string; done: boolean } {
  if (workdir?.workdir && workdir.exists !== false) return { text: `Working folder: ${workdir.workdir}`, done: true };
  return { text: part.missing ?? "No working folder is set, so nothing can be made or run on your PC yet.", done: false };
}

/**
 * The name of a new folder for this chat: its title in lower case, letters, digits and dashes, at most 40
 * characters; "chat-<id>" when the title gives nothing. The server adds "-2" when the name is taken.
 */
export function folderSlug(title: string | null, session: number): string {
  const slug = (title ?? "")
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40)
    .replace(/-+$/, "");
  return slug || `chat-${session}`;
}

const WRITERS = new Set(["write_file", "edit_file", "write_bytes"]);

/**
 * What Build on Auto came to, said in the footer: "wrote 4 files", "artifact, nothing saved". Null when the reply was
 * no build, or a Files build that wrote nothing.
 */
export function buildWords(build: string | undefined, parts: readonly { kind: string; name?: string; state?: string; arguments?: string | null }[]): string | null {
  if (build === "artifact") return "artifact, nothing saved";
  if (build !== "files") return null;
  const paths = new Set<string>();
  for (const part of parts) {
    if (part.kind !== "tool" || !part.name || !WRITERS.has(part.name) || part.state !== "done") continue;
    try {
      const path = (JSON.parse(part.arguments ?? "{}") as { path?: unknown }).path;
      paths.add(typeof path === "string" ? path : `${paths.size}`);
    } catch {
      paths.add(`${paths.size}`);
    }
  }
  if (paths.size === 0) return null;
  return paths.size === 1 ? "wrote 1 file" : `wrote ${paths.size} files`;
}

/** Route steps that answer without tools at thinking High (Gemini web: a slow tool turn spends its hourly allowance). */
const NO_TOOLS_ON_HIGH = /^(relay|comma):gemini-web(:|$)/;

/**
 * The hint by the thinking control when the picked model answers without tools at this level:
 * "Neon on High answers without tools." with a one-click switch to Low. Null when it has tools.
 */
export function toolsHint(model: string, name: string, thinking: string, levels: readonly string[]): { text: string; action: string; to: "low" } | null {
  // AI Studio has the tools at every level.
  if (model.startsWith("comma:aistudio:")) return null;
  if (!NO_TOOLS_ON_HIGH.test(model) || thinking !== "high" || !levels.includes("low")) return null;
  return { text: `${name} on High answers without tools.`, action: "Switch to Low for tools", to: "low" };
}

/** Relay's reason codes for the web chat failing, in a few words. */
const WEB_FAILED: Record<string, string> = {
  timeout: "too slow",
  not_logged_in: "signed out",
  wrong_account: "on another Google account",
  captcha: "waiting for a CAPTCHA",
  captcha_paused: "waiting for a CAPTCHA",
  busy: "busy",
  quota: "rate limited",
  backoff: "backing off after a failure",
  no_composer: "not loading",
  failed: "failing",
};

/**
 * The footer's model. When Relay's Gemini API stood in for the web chat ("relay:gemini-web:Neon >
 * gemini-api:<model> (gemini-web failed: timeout)") it says so: "answered by Gemini API: Neon was too slow".
 */
export function servedText(model: string, tools: boolean, name: (id: string) => string): string {
  const [asked = "", by = ""] = model.split(" > ");
  if (by.startsWith("gemini-api:")) {
    const code = /gemini-web failed: (\w+)/.exec(by)?.[1] ?? (/gemini-web paused/.test(by) ? "captcha" : "failed");
    return `answered by Gemini API: ${name(asked)} was ${WEB_FAILED[code] ?? code.replaceAll("_", " ")}`;
  }
  return tools ? name(model) : `${name(model)}, without tools`;
}
