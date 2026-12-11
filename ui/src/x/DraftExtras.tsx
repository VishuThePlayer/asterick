import { Copy, Film, Image, Search } from "lucide-react";
import { useState } from "react";

import type { Draft } from "../api";
import { Button, buttonClass } from "../ui/Button";
import { isEpisodeUrl } from "./StoryHeader";

/** Reply and quote target the draft's source post, so they need an X status link. */
export function isXStatus(url: string | null | undefined): boolean {
  return Boolean(url && /^https:\/\/(x|twitter)\.com\/[^/]+\/status\/\d+/.test(url));
}

function useCopy(text: string): [boolean, () => void] {
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    await navigator.clipboard.writeText(text);
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  };
  return [copied, () => void copy()];
}

/** The source link goes in the user's own first reply, not the post: link posts get less reach. */
export function CopyLinkButton({ url }: { url: string }) {
  const [copied, copy] = useCopy(url);
  return (
    <Button size="sm" icon={Copy} onClick={copy} title="Paste it as your first reply">
      {copied ? "Copied" : "Link for first reply"}
    </Button>
  );
}

/** Where the draft came from, with the link button. The Queue shows the story in its header instead. */
export function SourceLine({ draft }: { draft: Draft }) {
  if (!draft.story_url) return null;
  if (isEpisodeUrl(draft.story_url)) {
    return (
      <p className="draft-source">
        <span>From</span>
        <span>Build in public: {draft.story_title}</span>
      </p>
    );
  }
  return (
    <p className="draft-source">
      <span>From</span>
      <a href={draft.story_url} target="_blank" rel="noreferrer" title={draft.story_title ?? draft.story_url}>
        {draft.story_title ?? draft.story_url}
      </a>
      <CopyLinkButton url={draft.story_url} />
    </p>
  );
}

/** A small marker in the compact meta row when the draft suggests media. */
export function MediaIcon({ kind }: { kind: string | null | undefined }) {
  const Icon = kind === "gif" ? Film : Image;
  return <Icon className="media-icon" aria-label={`Suggests ${kind ?? "media"}`} role="img" />;
}

export function MediaSuggestion({ kind, query }: { kind: string | null | undefined; query: string }) {
  const [copied, copy] = useCopy(query);
  const isGif = kind === "gif";
  const searchUrl = isGif
    ? `https://giphy.com/search/${encodeURIComponent(query)}`
    : `https://www.google.com/search?tbm=isch&q=${encodeURIComponent(query)}`;
  return (
    <div className="media">
      <span className="mono">Suggested {kind ?? "media"}</span>
      <p>{query}</p>
      <div className="media-actions">
        <a className={buttonClass({ size: "sm" })} href={searchUrl} target="_blank" rel="noreferrer">
          <Search aria-hidden="true" /> {isGif ? "Search GIF" : "Search images"}
        </a>
        <Button size="sm" icon={Copy} onClick={copy}>
          {copied ? "Copied" : "Copy"}
        </Button>
      </div>
    </div>
  );
}
