// Plain-language labels for the browser agent's tool calls, after jobs/packages/shared/src/activity.ts.
// Only the tool's name and the few arguments needed for a label are read; form values are never shown.

type Args = Record<string, unknown>;

const host = (url: string) => {
  try {
    return new URL(url).host.replace(/^www\./, "");
  } catch {
    return url;
  }
};
const clip = (text: string, max = 40) => (text.length > max ? `${text.slice(0, max - 1)}…` : text);
const text = (args: Args, key: string) => (typeof args[key] === "string" ? args[key] : "");
const plural = (count: number, word: string) => `${count} ${word}${count === 1 ? "" : "s"}`;

/** "form_input" becomes "Form input" for a tool this file has no label for. */
const humanise = (name: string) => {
  const spaced = name.replace(/[_-]+/g, " ").trim();
  return spaced ? spaced[0]?.toUpperCase() + spaced.slice(1) : "Step";
};

function label(name: string, args: Args): string {
  switch (name) {
    case "navigate": return text(args, "url") ? `Navigated to ${host(text(args, "url"))}` : "Navigated";
    case "open_tab": return text(args, "url") ? `Opened ${host(text(args, "url"))}` : "Opened a tab";
    case "switch_tab": return "Switched tab";
    case "tabs_list": return "Checked open tabs";
    case "read_page": return "Read page";
    case "get_page_text": return "Read page text";
    case "find": return text(args, "query") ? `Looked for “${clip(text(args, "query"), 30)}”` : "Searched the page";
    case "screenshot": return "Took a screenshot";
    case "click": return "Clicked";
    case "select_option": return "Selected an option";
    case "fill_form": return `Filled ${plural(Array.isArray(args.fields) ? args.fields.length : 0, "field")}`;
    case "type": return "Typed text";
    case "form_input": return args.secret === true ? "Entered a saved secret" : "Filled a field";
    case "key": return "Pressed a key";
    case "scroll": return `Scrolled ${text(args, "direction") === "up" ? "up" : "down"}`;
    case "upload_resume": return "Uploaded resume";
    case "wait": return "Waited";
    case "focus_tab": return "Brought the tab to the front";
    default: return humanise(name);
  }
}

export function describeTool(name: string, args: unknown, failed: boolean): string {
  const record = args && typeof args === "object" && !Array.isArray(args) ? (args as Args) : {};
  return failed ? `${label(name, record)} (failed)` : label(name, record);
}
