import type { ReactNode } from "react";

import { relativeTime } from "../format";

/** Build-in-public episodes have no page; their story link is only an id. */
export const isEpisodeUrl = (url: string | null | undefined) => Boolean(url?.startsWith("backlog://"));

/** The host of a link, or null when it is not one. */
export function hostOf(url: string | null): string | null {
  if (isEpisodeUrl(url)) return "build in public";
  try {
    return url ? new URL(url).hostname.replace(/^www\./, "") : null;
  } catch {
    return null;
  }
}

type Props = { title: string | null; url: string | null; at: string; lead?: string; /** Sits at the end of the line, such as a button for the story. */ action?: ReactNode };

/** Headline, source and age on one line, truncated rather than overflowing. */
export function StoryHeader({ title, url, at, lead, action }: Props) {
  const host = hostOf(url);
  const headline = title ?? host ?? "Untitled story";
  return (
    <div className="story-header">
      {lead && <span className="mono story-lead">{lead}</span>}
      {url && !isEpisodeUrl(url) ? (
        <a className="link story-title" href={url} target="_blank" rel="noreferrer" title={headline}>{headline}</a>
      ) : (
        <span className="story-title">{headline}</span>
      )}
      <span className="mono story-meta">{[host, relativeTime(at)].filter(Boolean).join(" · ")}</span>
      {action}
    </div>
  );
}
