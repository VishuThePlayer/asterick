import { Copy, Search } from "lucide-react";
import { useState } from "react";

import { Button, buttonClass } from "../ui/Button";

/** Build-in-public episodes have no page; their story link is only an id. */
export const isEpisodeUrl = (url: string | null | undefined) => Boolean(url?.startsWith("backlog://") || url?.startsWith("made://"));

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
