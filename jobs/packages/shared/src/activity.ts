// Human-readable labels for tool calls, shared by the web app and the extension side panel.
// No dependencies: it runs in the browser and in the extension.

type Args = Record<string, unknown>;
export type ToolResult = { ok: boolean; text: string };

const host = (url: string) => { try { return new URL(url).host.replace(/^www\./, ''); } catch { return url; } };
const clip = (text: string, max = 40) => text.length > max ? `${text.slice(0, max - 1)}…` : text;
const capitalise = (text: string) => text ? text[0]!.toUpperCase() + text.slice(1) : text;
const plural = (count: number, word: string) => `${count} ${word}${count === 1 ? '' : 's'}`;

/** Unknown tools: "draft_cover_letter" -> "Draft cover letter". */
export const humaniseToolName = (name: string) => capitalise(name.replace(/[_-]+/g, ' ').trim()) || 'Step';

/** First number in the result that is followed by one of the words, e.g. "→ 12 matches". */
const countBefore = (text: string, words: string): number | null => {
  const found = new RegExp(`(\\d+)\\s+(?:${words})`, 'i').exec(text);
  return found ? Number(found[1]) : null;
};

/**
 * Browser-agent tools: one past-tense label whether or not the call has finished,
 * because each step is short and the row already shows a spinner while it runs.
 */
function describeBrowserTool(name: string, args: Args, result?: ToolResult): string | null {
  const text = (key: string) => typeof args[key] === 'string' ? args[key] as string : args[key] === undefined ? '' : String(args[key]);
  switch (name) {
    case 'navigate': return text('url') === 'back' ? 'Went back' : text('url') === 'forward' ? 'Went forward' : text('url') ? `Navigated to ${host(text('url'))}` : 'Navigated';
    case 'open_tab': return text('url') ? `Opened ${host(text('url'))}` : 'Opened a tab';
    case 'switch_tab': return 'Switched tab';
    case 'tabs_list': return 'Checked open tabs';
    case 'read_page': return 'Read page';
    case 'get_page_text': return 'Read page text';
    case 'read_job': return 'Read job posting';
    case 'inspect_design': return 'Inspected page design';
    case 'find': return text('query') ? `Looked for “${clip(text('query'), 30)}”` : 'Searched the page';
    case 'screenshot': return 'Took a screenshot';
    case 'click': {
      const clicked = result?.ok ? /Clicked\s+"([^"]*)"/.exec(result.text)?.[1] : undefined;
      return clicked ? `Clicked “${clip(clicked.trim(), 34)}”` : 'Clicked';
    }
    case 'select_option': return text('value') ? `Selected ${clip(text('value'), 36)}` : 'Selected an option';
    case 'fill_form': { const count = Array.isArray(args.fields) ? args.fields.length : 0; return `Filled ${plural(count, 'field')}`; }
    case 'type': return text('text') ? `Typed “${clip(text('text'), 30)}”` : 'Typed text';
    case 'form_input': return args.secret === true ? 'Entered a saved secret' : text('value') ? `Entered “${clip(text('value'), 30)}”` : 'Filled a field';
    case 'key': return text('keys') ? `Pressed ${text('keys')}` : 'Pressed a key';
    case 'scroll': return `Scrolled ${text('direction') === 'up' ? 'up' : 'down'}`;
    case 'upload_resume': return 'Uploaded resume';
    case 'click_sequence': return 'Clicked a sequence';
    case 'wait': return `Waited ${text('seconds') || '1'}s`;
    case 'reload_extension': return 'Reloaded extension';
    default: return null;
  }
}

/** Chat tools: present tense while running, past tense once there is a result. */
function describeChatTool(name: string, args: Args, result?: ToolResult): string | null {
  const text = (key: string) => typeof args[key] === 'string' ? (args[key] as string).trim() : '';
  const done = Boolean(result);
  const body = result?.text ?? '';
  switch (name) {
    case 'search_jobs': {
      const role = text('query');
      if (!done) return role ? `Searching job boards for ${clip(role, 40)}` : 'Searching job boards';
      const found = countBefore(body, 'matches');
      return found === null ? 'Searched job boards' : `Found ${plural(found, 'job')}`;
    }
    case 'list_jobs': return done ? 'Listed tracked jobs' : text('status') ? `Listing ${text('status').toLowerCase()} jobs` : 'Listing tracked jobs';
    case 'web_search': return text('query') ? `${done ? 'Searched the web for' : 'Searching the web for'} “${clip(text('query'), 40)}”` : done ? 'Searched the web' : 'Searching the web';
    case 'web_job_search': return text('role') ? `${done ? 'Searched the web for' : 'Searching the web for'} ${clip(text('role'), 40)} jobs` : done ? 'Searched the web for jobs' : 'Searching the web for jobs';
    case 'linkedin_jobs': return text('keywords') ? `${done ? 'Searched LinkedIn for' : 'Searching LinkedIn for'} ${clip(text('keywords'), 40)}` : done ? 'Searched LinkedIn' : 'Searching LinkedIn';
    case 'funding_news': return done ? 'Checked funding news' : 'Checking funding news';
    case 'hiring_posts': return text('role') ? `${done ? 'Checked hiring posts for' : 'Looking for hiring posts for'} ${clip(text('role'), 40)}` : done ? 'Checked hiring posts' : 'Looking for hiring posts';
    case 'fetch_page': return text('url') ? `${done ? 'Read' : 'Reading'} ${host(text('url'))}` : done ? 'Read a page' : 'Reading a page';
    case 'score_jobs': { const count = Array.isArray(args.ids) ? args.ids.length : 0; return `${done ? 'Scored' : 'Scoring'} ${count ? plural(count, 'job') : 'jobs'}`; }
    case 'update_job': return done ? 'Updated a job' : 'Updating a job';
    case 'remember': return done ? 'Saved to memory' : 'Saving to memory';
    case 'read_memory': return done ? 'Read memory' : 'Reading memory';
    case 'load_skill': return text('name') ? `${done ? 'Loaded' : 'Loading'} skill ${text('name')}` : done ? 'Loaded a skill' : 'Loading a skill';
    case 'draft_cover_letter': return done ? 'Drafted a cover letter' : 'Drafting a cover letter';
    case 'apply_with_browser': return done ? 'Started the browser agent' : 'Starting the browser agent';
    case 'queue_applications': { const count = Array.isArray(args.job_ids) ? args.job_ids.length : 0; return `${done ? 'Queued' : 'Queuing'} ${count ? plural(count, 'application') : 'applications'}`; }
    case 'queue_status': return done ? 'Checked the queue' : 'Checking the queue';
    case 'sync_job_alerts': return done ? 'Synced job alert emails' : 'Syncing job alert emails';
    case 'llm_status': return done ? 'Checked AI providers' : 'Checking AI providers';
    case 'local_model': return `Local model: ${text('action') || 'status'}`;
    case 'add_company': return text('name') ? `${done ? 'Added' : 'Adding'} ${clip(text('name'), 40)}` : text('url') ? `${done ? 'Added' : 'Adding'} ${host(text('url'))}` : done ? 'Added a company' : 'Adding a company';
    case 'follow_ups': return done ? 'Checked follow-ups' : 'Checking follow-ups';
    default: return null;
  }
}

/** One short label for a tool call. `web_search` exists in both families; the chat wording covers both. */
export function describeTool(name: string, args: unknown, result?: ToolResult): string {
  const record = (args && typeof args === 'object' && !Array.isArray(args) ? args : {}) as Args;
  const label = describeBrowserTool(name, record, result) ?? describeChatTool(name, record, result) ?? humaniseToolName(name);
  return result && !result.ok ? `${label} (failed)` : label;
}
