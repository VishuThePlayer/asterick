/** Pure rules of the x_compose tool: where it may work, what it may touch, and what the composer should say. */

export type ComposeMode = 'post' | 'reply' | 'quote';

export type ComposeArgs = {
  text: string;
  mode: ComposeMode;
  inReplyTo: string;
  quoteUrl: string;
  gifQuery: string;
};

/** Accessible names of the controls that send something. x_compose never touches one. */
export const SEND_CONTROL = /^(post|post all|reply|send|tweet)$/i;

export const isSendControl = (name: string) => SEND_CONTROL.test(name.replace(/\s+/g, ' ').trim());

/** The only pages x_compose works on: X's composer and its intent links. */
export const isComposerUrl = (url: string) => /^https:\/\/(www\.)?(x|twitter)\.com\/(compose\/(post|tweet)|intent\/(post|tweet))(\?|$|#)/.test(url);

const INTENT = 'https://x.com/intent/post';

/** The intent link that opens the composer with the post already written. Null when the mode lacks its target. */
export function composeUrl(args: Pick<ComposeArgs, 'text' | 'mode' | 'inReplyTo' | 'quoteUrl'>): string | null {
  const params = new URLSearchParams({ text: args.text });
  if (args.mode === 'reply') {
    if (!/^\d+$/.test(args.inReplyTo)) return null;
    params.set('in_reply_to', args.inReplyTo);
  }
  if (args.mode === 'quote') {
    if (!/^https:\/\/(www\.)?(x|twitter)\.com\//.test(args.quoteUrl)) return null;
    params.set('url', args.quoteUrl);
  }
  return `${INTENT}?${params}`;
}

const squash = (value: string) => value.replace(/\s+/g, ' ').trim();

/** What the composer should hold. X adds the quoted post's link after the text. */
export const expectedComposerText = (args: Pick<ComposeArgs, 'text' | 'mode' | 'quoteUrl'>) =>
  args.mode === 'quote' ? `${args.text}\n${args.quoteUrl}` : args.text;

/** Whether the composer shows the post, ignoring the spacing X normalises. */
export function composerHolds(actual: string, args: Pick<ComposeArgs, 'text' | 'mode' | 'quoteUrl'>): boolean {
  const shown = squash(actual);
  return shown === squash(args.text) || shown === squash(expectedComposerText(args));
}

/** The validated arguments with the intent link to open, or what is wrong with them. */
export function parseComposeArgs(raw: Record<string, unknown>): (ComposeArgs & { url: string }) | string {
  const text = typeof raw.text === 'string' ? raw.text : '';
  if (!text.trim()) return 'x_compose needs the text of the post.';
  const mode = raw.mode === 'reply' || raw.mode === 'quote' ? raw.mode : 'post';
  const pick = (key: string) => (typeof raw[key] === 'string' ? (raw[key] as string).trim() : '');
  const parsed = { text, mode, inReplyTo: pick('in_reply_to'), quoteUrl: pick('quote_url'), gifQuery: pick('gif_query') } satisfies ComposeArgs;
  const url = composeUrl(parsed);
  return url ? { ...parsed, url } : `A ${mode} needs ${mode === 'reply' ? 'in_reply_to (a post id)' : 'quote_url (an x.com post link)'}.`;
}
