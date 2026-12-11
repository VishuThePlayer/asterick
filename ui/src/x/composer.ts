import type { Draft } from "../api";

const statusId = (url: string | null | undefined) => url?.match(/^https:\/\/(?:x|twitter)\.com\/[^/]+\/status\/(\d+)/)?.[1];

/** X's compose window for a draft as it was sent: the same link the server built when Post was pressed. */
export function composerUrl(draft: Draft): string {
  const url = new URL("https://x.com/intent/post");
  url.searchParams.set("text", draft.text);
  const mode = draft.publish?.mode ?? "post";
  const source = draft.story_url;
  const target = statusId(source);
  if (mode === "reply" && target) url.searchParams.set("in_reply_to", target);
  if (mode === "quote" && source) url.searchParams.set("url", source);
  return url.toString();
}
