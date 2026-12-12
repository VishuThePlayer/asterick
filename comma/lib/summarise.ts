/**
 * What the activity log may keep of a tool call. This is the only place arguments are read, and
 * only the keys named here: typed values are counted, never stored (see docs/design/archive/comma-panel.md, 4.1).
 */
type Args = Record<string, unknown>;
export type Summary = { /** While it runs: "Reading". */ verb: string; /** Once it worked: "Read". */ done: string; target: string; host: string };

const TARGET_MAX = 80;
const PATH_MAX = 60;
const OUTCOME_MAX = 160;
const KEY_NAME = /^(ctrl|alt|shift|meta|cmd|\+|enter|tab|escape|backspace|delete|arrow\w+|page\w+|home|end|f\d+|[a-z])+$/i;
/** Tools whose arguments are what the user typed or chose: their outcome is dropped on success and masked on failure. */
const VALUE_TOOLS = new Set(['type', 'form_input', 'fill_form', 'select_option', 'key']);

const isWeb = (url: string) => /^https?:\/\//i.test(url);

/** "a.com/p": host and path, without query string or fragment. */
export function plainUrl(url: string): string {
  if (!isWeb(url)) return '';
  try {
    const { host, pathname } = new URL(url);
    return host + (pathname === '/' ? '' : pathname.slice(0, PATH_MAX));
  } catch { return ''; }
}

function hostOfUrl(url: string): string {
  if (!isWeb(url)) return '';
  try { return new URL(url).host; } catch { return ''; }
}

const quoted = (text: string) => text.trim() ? `"${text.replace(/\s+/g, ' ').trim().slice(0, 60)}"` : '';
const countOf = (value: unknown, unit: string) => typeof value === 'string' ? `${value.length} characters` : unit;

export function summarise(tool: string, args: Args, pageUrl: string): Summary {
  const text = (key: string) => typeof args[key] === 'string' ? args[key] as string : '';
  const make = (verb: string, done: string, target = '', url = pageUrl): Summary => ({ verb, done, target: target.slice(0, TARGET_MAX), host: hostOfUrl(url) });
  const atPage = (verb: string, done: string, url = pageUrl) => make(verb, done, plainUrl(url), url);
  switch (tool) {
    case 'navigate': {
      const url = text('url');
      return url === 'back' || url === 'forward' ? make('Opening', 'Opened', url) : atPage('Opening', 'Opened', url);
    }
    case 'open_tab': return atPage('Opening', 'Opened', text('url'));
    case 'read_page': case 'get_page_text': return atPage('Reading', 'Read');
    case 'read_job': return atPage('Reading job posting', 'Read job posting');
    case 'read_article': return atPage('Reading article', 'Read article', text('url') || pageUrl);
    case 'inspect_design': return atPage('Inspecting', 'Inspected');
    case 'find': return make('Looking for', 'Looked for', quoted(text('query')));
    case 'screenshot': return make('Capturing', 'Captured', hostOfUrl(pageUrl));
    case 'web_search': return make('Searching', 'Searched', quoted(text('query')), 'https://duckduckgo.com');
    case 'linkedin_search': return make('Searching LinkedIn', 'Searched LinkedIn', quoted(text('keywords')), 'https://linkedin.com');
    case 'x_read_timeline': return text('url') ? atPage('Reading X', 'Read X', text('url')) : make('Reading X', 'Read X', 'current page');
    case 'x_search': return make('Searching X', 'Searched X', quoted(text('query')), 'https://x.com');
    case 'click': return make('Clicking', 'Clicked', text('ref') || 'a point');
    case 'type': return make('Typing', 'Typed', countOf(args.text, 'text'));
    case 'form_input': return make('Typing', 'Typed', countOf(args.value, 'a value'));
    case 'fill_form': return make('Filling', 'Filled', `${Array.isArray(args.fields) ? args.fields.length : 0} fields`);
    case 'select_option': return make('Choosing', 'Chose', text('ref') || 'an option');
    case 'key': return make('Pressing', 'Pressed', KEY_NAME.test(text('keys')) ? text('keys') : 'keys');
    case 'upload_resume': return make('Attaching', 'Attached', 'a file');
    case 'click_sequence': {
      const first = Array.isArray(args.steps) ? (args.steps[0] as { label?: unknown } | undefined)?.label : undefined;
      return make('Clicking a sequence', 'Clicked a sequence', typeof first === 'string' ? quoted(first) : '');
    }
    case 'tabs_list': return make('Listing tabs', 'Listed tabs');
    case 'switch_tab': return make('Switching tab', 'Switched tab');
    case 'scroll': return make('Scrolling', 'Scrolled');
    case 'wait': return make('Waiting', 'Waited');
    case 'focus_tab': return make('Showing tab', 'Showed tab');
    default: {
      const name = tool.replace(/[_-]+/g, ' ').trim();
      const label = name ? name[0]!.toUpperCase() + name.slice(1) : 'Step';
      return make(label, label);
    }
  }
}

/** Every string argument of three or more characters, at any depth. */
function longStrings(value: unknown, found: string[] = []): string[] {
  if (typeof value === 'string') { if (value.length >= 3) found.push(value); }
  else if (Array.isArray(value)) value.forEach(item => longStrings(item, found));
  else if (value && typeof value === 'object') Object.values(value).forEach(item => longStrings(item, found));
  return found;
}

const maskValues = (line: string, args: Args) => longStrings(args).sort((a, b) => b.length - a.length).reduce((masked, value) => masked.split(value).join('•••'), line);

const countJson = (text: string, unit: string, pick: (parsed: unknown) => unknown): string | undefined => {
  try {
    const found = pick(JSON.parse(text));
    return Array.isArray(found) ? `${found.length} ${unit}` : undefined;
  } catch { return undefined; }
};

/** The one line worth keeping from a result, or nothing. */
export function outcomeOf(tool: string, args: Args, ok: boolean, text: string): string | undefined {
  const first = text.split('\n').find(line => line.trim())?.trim() ?? '';
  let outcome: string | undefined;
  if (!ok) outcome = VALUE_TOOLS.has(tool) ? maskValues(first, args) : first;
  else if (VALUE_TOOLS.has(tool)) outcome = undefined;
  else switch (tool) {
    case 'navigate': outcome = /^Now at \S+ — "(.*)"\./.exec(first)?.[1]; break;
    case 'read_job': case 'read_article': outcome = /^Title: (.+)$/.exec(first)?.[1]; break;
    case 'web_search': outcome = countJson(text, 'results', parsed => parsed); break;
    case 'linkedin_search': outcome = countJson(text, 'jobs', parsed => parsed); break;
    case 'x_read_timeline': outcome = countJson(text, 'posts', parsed => (parsed as { posts?: unknown })?.posts); break;
    case 'x_search': outcome = countJson(text, 'posts', parsed => (parsed as { posts?: unknown })?.posts); break;
    case 'click': outcome = first; break;
    case 'upload_resume': outcome = /^Attached (.+?) \(\d+ KB\)/.exec(first)?.[1]; break;
    case 'click_sequence': {
      try {
        const parsed = JSON.parse(text) as { clicked?: unknown[]; rounds?: number; remaining?: number; stopped?: string };
        outcome = `${parsed.rounds ?? 0} ${parsed.rounds === 1 ? 'round' : 'rounds'}, ${parsed.clicked?.length ?? 0} clicks, ${parsed.remaining ?? '?'} left${parsed.stopped ? `; stopped: ${parsed.stopped}` : ''}`;
      } catch { outcome = first; }
      break;
    }
    default: break;
  }
  return outcome?.slice(0, OUTCOME_MAX) || undefined;
}

/** Every label a click_sequence pressed, in order (each at most 80 characters). Empty when the text is not its JSON result. */
export function sequenceClicked(text: string): string[] {
  try {
    const parsed = JSON.parse(text) as { clicked?: unknown };
    return Array.isArray(parsed.clicked) ? parsed.clicked.filter((label): label is string => typeof label === 'string').map(label => label.slice(0, TARGET_MAX)).slice(0, 400) : [];
  } catch { return []; }
}

/** A click names the element it pressed: "Clicked "Next"". Better than the ref for the activity line. */
export const clickedLabel = (text: string) => /^Clicked "([^"]*)"/.exec(text)?.[1]?.trim().slice(0, TARGET_MAX) || undefined;
