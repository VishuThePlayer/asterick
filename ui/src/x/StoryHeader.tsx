import { relativeTime } from "../format";

/** The host of a link, or null when it is not one. */
export function hostOf(url: string | null): string | null {
  try {
    return url ? new URL(url).hostname.replace(/^www\./, "") : null;
  } catch {
    return null;
  }
}

type Props = { title: string | null; url: string | null; at: string; lead?: string };

/** Headline, source and age on one line, truncated rather than overflowing. */
export function StoryHeader({ title, url, at, lead }: Props) {
  const host = hostOf(url);
  const headline = title ?? host ?? "Untitled story";
  return (
    <div className="story-header">
      {lead && <span className="mono story-lead">{lead}</span>}
      {url ? (
        <a className="link story-title" href={url} target="_blank" rel="noreferrer" title={headline}>{headline}</a>
      ) : (
        <span className="story-title">{headline}</span>
      )}
      <span className="mono story-meta">{[host, relativeTime(at)].filter(Boolean).join(" · ")}</span>
    </div>
  );
}
