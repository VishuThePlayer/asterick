// What a tool row's headline says about a call, kept free of views so node's test runner can load it.

/** Arguments that say what a call was about, best first. */
const HINT_KEYS = ["path", "file_path", "file", "query", "url", "command", "name"];
/** Arguments that name a file, which is clipped from its start so the file's own name stays. */
const PATH_KEYS = new Set(["path", "file_path", "file"]);
/** What a call carries rather than what it is about: never a headline. */
const PAYLOAD = new Set(["content", "new", "old"]);
/** A headline is one line of at most this many characters. */
const WIDTH = 80;
/** Past this, a string argument is a payload whatever its name. */
const SHORT = 200;

/** One line of `text`, clipped to the headline's width: paths keep their end, the rest their start. */
function oneLine(text: string, path: boolean): string {
  const lines = text.trim().split(/\r?\n/);
  const line = (lines[0] ?? "").replace(/\s+/g, " ");
  const more = lines.length > 1;
  if (line.length <= WIDTH) return more ? `${line} …` : line;
  return path ? `…${line.slice(-(WIDTH - 1))}` : `${line.slice(0, WIDTH - 1)}…`;
}

function argumentsOf(raw: string | null): Record<string, unknown> | null {
  if (!raw) return null;
  try {
    const parsed: unknown = JSON.parse(raw);
    return typeof parsed === "object" && parsed !== null && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

/**
 * What the call was about, from its arguments: the path, query, URL or command when it has one,
 * else its first short word, else a number ("story 12"). Never the file content it carries.
 */
export function hintFrom(raw: string | null): string | null {
  const args = argumentsOf(raw);
  if (!args) return null;
  for (const key of HINT_KEYS) {
    const value = args[key];
    if (typeof value === "string" && value.trim()) return oneLine(value, PATH_KEYS.has(key));
  }
  const entries = Object.entries(args).filter(([key]) => !PAYLOAD.has(key));
  const text = entries.find((entry): entry is [string, string] => typeof entry[1] === "string" && entry[1].trim() !== "" && entry[1].length <= SHORT);
  if (text) return oneLine(text[1], false);
  const number = entries.find((entry): entry is [string, number] => typeof entry[1] === "number");
  return number ? `${number[0].replace(/_id$/, "").replaceAll("_", " ")} ${number[1]}` : null;
}

/** The file a call works on, from its path argument. */
export function pathOf(raw: string | null): string | null {
  const args = argumentsOf(raw);
  if (!args) return null;
  for (const key of PATH_KEYS) {
    const value = args[key];
    if (typeof value === "string" && value.trim()) return oneLine(value, true);
  }
  return null;
}

/** File tools whose row names the file itself: "Wrote src/App.tsx". */
const FILE_VERBS: Record<string, { running: string; done: string }> = {
  write_file: { running: "Writing", done: "Wrote" },
  edit_file: { running: "Editing", done: "Edited" },
  read_file: { running: "Reading", done: "Read" },
};

type Call = { name: string; arguments: string | null; state: "running" | "done" | "failed" };

/** A row's headline and the words after it. A file tool with a path says the path in the headline. */
export function titleOf(call: Call, label: { running: string; done: string }): { name: string; hint: string | null } {
  const verbs = FILE_VERBS[call.name];
  const path = verbs ? pathOf(call.arguments) : null;
  if (verbs && path) return { name: `${call.state === "running" ? verbs.running : verbs.done} ${path}`, hint: null };
  return { name: call.state === "running" ? label.running : label.done, hint: hintFrom(call.arguments) };
}
