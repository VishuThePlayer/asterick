import { BadgeCheck, ChartNoAxesColumn, Heart, MessageCircle, Play, Repeat2 } from "lucide-react";
import { useState, type ReactNode } from "react";

import type { XAuthor, XMedia, XPost, XQuoted } from "../api";
import { ago, count } from "../format";
import { cx } from "../ui/cx";

/** "now", "12m", "3h", then "Dec 11": the way X writes a post's age. */
function xTime(iso: string): string {
  const minutes = Math.floor((Date.now() - new Date(iso).getTime()) / 60_000);
  if (minutes < 1) return "now";
  if (minutes < 60) return `${minutes}m`;
  if (minutes < 1440) return `${Math.floor(minutes / 60)}h`;
  return new Date(iso).toLocaleDateString("en", { month: "short", day: "numeric" });
}

const TOKEN = /(https?:\/\/\S+|[@#][\p{L}\p{N}_]+)/gu;

/** Links, mentions and hashtags in the link colour; the split puts them at the odd places. */
function rich(text: string): ReactNode[] {
  return text.split(TOKEN).map((part, index) => (index % 2 ? <span key={index} className="xp-link">{part}</span> : part));
}

/** A post that is not on X yet, as his own. */
export function draftPost(me: XAuthor, text: string, quoted: XQuoted | null = null): XPost {
  return { ...me, id: "draft", posted_at: null, text, media: [], quoted, counts: { replies: null, reposts: null, likes: null, views: null }, captured_at: null };
}

/** A post as the box X draws for a quoted post. */
export function asQuoted(post: XPost): XQuoted {
  return { id: post.id, handle: post.handle, text: post.text, media: post.media };
}

type Props = {
  post: XPost;
  /** Draws the line from the avatar down to the reply that follows. */
  thread?: boolean;
  /** Not on X yet: "Draft" where the time would be, and no counts. */
  draft?: boolean;
  /** What stands where the time would be on a card that is not on X to read: "Sent" for a reply that went out. */
  label?: string;
  /** Under the text: a draft's editor or media suggestion. */
  children?: ReactNode;
};

/** One post laid out as X lays it out, in our own markup and tokens. */
export function XPostCard({ post, thread, draft, label = "Draft", children }: Props) {
  const name = post.name ?? post.handle;
  const time = draft ? label : post.posted_at ? xTime(post.posted_at) : null;
  return (
    <article className={cx("xp", thread && "xp-thread", draft && "xp-draft")} aria-label={draft ? (label === "Draft" ? "Your draft" : `Your ${label.toLowerCase()} post`) : `Post by @${post.handle}`}>
      <div className="xp-side">
        <Avatar name={name} src={post.avatar_url} />
      </div>
      <div className="xp-main">
        <header className="xp-head">
          <span className="xp-name truncate">{name}</span>
          {post.verified && <BadgeCheck className="xp-verified" aria-label="Verified" />}
          <span className="xp-handle truncate">@{post.handle}</span>
          {time && <span className="xp-dot" aria-hidden="true">·</span>}
          {time && draft && <span className="xp-time">{time}</span>}
          {time && !draft && (
            <a className="xp-time" href={`https://x.com/${post.handle}/status/${post.id}`} target="_blank" rel="noreferrer" title={post.posted_at ? new Date(post.posted_at).toLocaleString() : undefined}>
              {time}
            </a>
          )}
        </header>
        {post.text && <p className="xp-text">{rich(post.text)}</p>}
        <Media media={post.media} />
        {post.quoted && <Quoted quoted={post.quoted} />}
        {children}
        {!draft && <Counts post={post} />}
      </div>
    </article>
  );
}

/** The picture, or the first letter when there is none or it will not load. */
export function Avatar({ name, src, small }: { name: string; src: string | null; small?: boolean }) {
  const [broken, setBroken] = useState(false);
  const classes = cx("xp-avatar", small && "xp-avatar-sm");
  if (src && !broken) return <img className={classes} src={src} alt="" loading="lazy" referrerPolicy="no-referrer" onError={() => setBroken(true)} />;
  return <span className={classes} aria-hidden="true">{name.slice(0, 1).toUpperCase()}</span>;
}

function Media({ media }: { media: XMedia[] }) {
  const shown = media.slice(0, 4);
  if (shown.length === 0) return null;
  return (
    <div className="xp-media" data-count={shown.length}>
      {shown.map((item) => (
        <MediaItem key={item.url} item={item} />
      ))}
    </div>
  );
}

/** One picture straight from X's image host; one that will not load leaves a sized placeholder, not a broken icon. */
function MediaItem({ item }: { item: XMedia }) {
  const [broken, setBroken] = useState(false);
  return (
        <span className="xp-media-item">
          {broken ? (
            <a className="xp-media-missing" href={item.url} target="_blank" rel="noreferrer">
              The picture did not load. Open it on X's image host
            </a>
          ) : (
            <img src={item.url} alt="" loading="lazy" referrerPolicy="no-referrer" onError={() => setBroken(true)} />
          )}
          {!broken && item.kind !== "image" && (
            <>
              <span className="xp-play"><Play aria-hidden="true" /></span>
              <span className="xp-media-tag" title="Asterick sees only this first frame">{item.kind === "gif" ? "GIF" : "Video"} · first frame</span>
            </>
          )}
        </span>
  );
}

function Quoted({ quoted }: { quoted: XQuoted }) {
  return (
    <div className="xp-quote">
      <header className="xp-head">
        <Avatar small name={quoted.handle ?? "?"} src={null} />
        <span className="xp-name truncate">{quoted.handle ? `@${quoted.handle}` : "Quoted post"}</span>
      </header>
      {quoted.text ? <p className="xp-text">{rich(quoted.text)}</p> : <p className="xp-text xp-unread">The quoted post could not be read.</p>}
      <Media media={quoted.media} />
    </div>
  );
}

const shown = (value: number | null) => (value === null ? "" : count(value));

/** The counts as they were read; nothing here can be pressed. */
function Counts({ post }: { post: XPost }) {
  const { replies, reposts, likes, views } = post.counts;
  return (
    <footer className="xp-counts" title={post.captured_at ? `Counts read ${ago(post.captured_at)}` : "Counts not read yet"}>
      <span><MessageCircle aria-hidden="true" /><span className="sr-only">Replies</span>{shown(replies)}</span>
      <span><Repeat2 aria-hidden="true" /><span className="sr-only">Reposts</span>{shown(reposts)}</span>
      <span><Heart aria-hidden="true" /><span className="sr-only">Likes</span>{shown(likes)}</span>
      <span><ChartNoAxesColumn aria-hidden="true" /><span className="sr-only">Views</span>{shown(views)}</span>
    </footer>
  );
}
