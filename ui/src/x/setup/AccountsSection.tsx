import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowUpRight, Pause, Pin, PinOff, Play, Plus, X } from "lucide-react";
import { useState, type FormEvent } from "react";

import { api, type Author, type AuthorStatus, type ReplyLoop, type SavedSearch, type SkippedAuthor } from "../../api";
import { ago, count } from "../../format";
import { Button } from "../../ui/Button";
import { Chip, type ChipTone } from "../../ui/Chip";
import { Input } from "../../ui/Field";
import { IconButton } from "../../ui/IconButton";
import { SkeletonList } from "../../ui/Skeleton";
import { Switch } from "../../ui/Switch";
import { Tooltip } from "../../ui/Tooltip";
import { useAuthors, useAutopilot, useSearches } from "../hooks";

const STATUS: Record<AuthorStatus, { label: string; tone: ChipTone }> = {
  active: { label: "Reading", tone: "accent-soft" },
  candidate: { label: "Waiting for a slot", tone: "muted" },
  suggested: { label: "Suggested", tone: "muted" },
  out_of_band: { label: "Under 500 followers", tone: "attention" },
  unreadable: { label: "Unreadable", tone: "danger" },
};

/** The accounts the reply loop reads, what his replies to each did, and the loop's own switch. */
export function AccountsSection() {
  const queryClient = useQueryClient();
  const authors = useAuthors();
  const refresh = () => queryClient.invalidateQueries({ queryKey: ["authors"] });
  const [handle, setHandle] = useState("");
  const add = useMutation({
    mutationFn: api.addAuthor,
    onSuccess: () => {
      setHandle("");
      return refresh();
    },
  });
  const change = useMutation({
    mutationFn: (action: () => Promise<unknown>) => action(),
    onSettled: refresh,
  });
  const act = (action: () => Promise<unknown>) => change.mutate(action);

  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (handle.trim()) add.mutate(handle.trim());
  };
  const data = authors.data;
  const flagged = data?.authors.some((author) => author.auto_reply !== undefined) ?? false;
  const autoCount = data?.authors.filter((author) => author.status === "active" && author.auto_reply).length ?? 0;
  const reading = data?.authors.filter((author) => author.status === "active") ?? [];
  const waiting = data?.authors.filter((author) => author.status !== "active") ?? [];
  const failure = add.error ?? change.error ?? authors.error;

  return (
    <section className="authors">
      {authors.isLoading && <SkeletonList />}
      {data && <LoopStatus loop={data.reply_loop} onChange={act} />}
      <ReadChips />
      <div className="x-sub-head">
        <h3 className="x-sub-title">
          Watched accounts <span className="mono">{reading.length} read{flagged ? ` · ${autoCount} may get Auto replies` : ""}</span>
        </h3>
      </div>
      <p className="quiet">
        {flagged
          ? "Auto sends a reply by itself only under an account with the Auto flag. Every other account still gives you drafts."
          : "The Auto flag per account comes with the new server build. Until then no account is marked."}
      </p>
      {reading.length > 0 && (
        <ul className="author-list">
          {reading.map((author) => (
            <AuthorRow key={author.handle} author={author} onChange={act} />
          ))}
        </ul>
      )}
      {waiting.length > 0 && (
        <details>
          <summary className="mono">{waiting.length} waiting for a slot or not read</summary>
          <ul className="author-list">
            {waiting.map((author) => (
              <AuthorRow key={author.handle} author={author} onChange={act} />
            ))}
          </ul>
        </details>
      )}
      <form className="reply-form" onSubmit={submit}>
        <Input value={handle} aria-label="X handle" placeholder="@handle or profile link" onChange={(event) => setHandle(event.target.value)} />
        <Button type="submit" icon={Plus} loading={add.isPending} disabled={!handle.trim()}>
          Add
        </Button>
      </form>
      {failure && <p className="error">{failure.message}</p>}
      <Searches />
      <NeverReply />

      {data && data.suggested.length > 0 && (
        <>
          <h3 className="x-sub-title">Suggested accounts</h3>
          <ul className="author-list">
            {data.suggested.map((suggested) => (
              <li key={suggested.handle} className="author-row">
                <div className="author-main">
                  <a className="link" href={`https://x.com/${suggested.handle}`} target="_blank" rel="noreferrer">
                    @{suggested.handle}
                  </a>
                  <span className="mono">{suggested.reason}</span>
                </div>
                <Button size="sm" icon={Plus} onClick={() => add.mutate(suggested.handle)}>
                  Add
                </Button>
              </li>
            ))}
          </ul>
        </>
      )}
    </section>
  );
}

/** Authors that are never replied to or quoted, from whatever finds their posts. */
function NeverReply() {
  const queryClient = useQueryClient();
  const skipped = useQuery({ queryKey: ["skipped-authors"], queryFn: api.skippedAuthors });
  const refresh = () => {
    void queryClient.invalidateQueries({ queryKey: ["authors"] });
    return queryClient.invalidateQueries({ queryKey: ["skipped-authors"] });
  };
  const [handle, setHandle] = useState("");
  const add = useMutation({
    mutationFn: api.skipAuthor,
    onSuccess: () => {
      setHandle("");
      return refresh();
    },
  });
  const remove = useMutation({ mutationFn: api.unskipAuthor, onSettled: refresh });
  const failure = add.error ?? remove.error ?? skipped.error;
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (handle.trim()) add.mutate(handle.trim());
  };
  return (
    <section className="authors">
      <h3 className="x-sub-title">Never reply to</h3>
      <p className="quiet">Their posts never become candidates, are never quoted, and they are never suggested as accounts to watch. It is checked again just before any press.</p>
      {skipped.data && skipped.data.length > 0 && (
        <ul className="author-list">
          {skipped.data.map((author: SkippedAuthor) => (
            <li key={author.handle} className="author-row">
              <div className="author-main">
                <span className="author-name">@{author.handle}</span>
                {author.from_config && <span className="mono muted">set in asterick.toml</span>}
              </div>
              {!author.from_config && (
                <div className="author-actions">
                  <IconButton icon={X} size="sm" label="Remove" onClick={() => remove.mutate(author.handle)} />
                </div>
              )}
            </li>
          ))}
        </ul>
      )}
      <form className="reply-form" onSubmit={submit}>
        <Input value={handle} aria-label="Handle never to reply to" placeholder="@handle" onChange={(event) => setHandle(event.target.value)} />
        <Button type="submit" icon={Plus} loading={add.isPending} disabled={!handle.trim()}>
          Add
        </Button>
      </form>
      {failure && <p className="error">{failure.message}</p>}
    </section>
  );
}

/** The saved X searches: their posts, when fresh enough, are offered for replies like a watched account's. */
function Searches() {
  const queryClient = useQueryClient();
  const searches = useSearches();
  const refresh = () => queryClient.invalidateQueries({ queryKey: ["searches"] });
  const [query, setQuery] = useState("");
  const add = useMutation({
    mutationFn: api.addSearch,
    onSuccess: () => {
      setQuery("");
      return refresh();
    },
  });
  const change = useMutation({
    mutationFn: (action: () => Promise<unknown>) => action(),
    onSettled: refresh,
  });
  const data = searches.data;
  const failure = add.error ?? change.error ?? searches.error;
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (query.trim()) add.mutate(query.trim());
  };
  return (
    <section className="authors">
      <h3 className="x-sub-title">
        Searches{data && data.searches.some((search) => search.auto_reply !== undefined) && <span className="mono">{data.searches.filter((search) => search.auto_reply).length} may get Auto replies</span>}
      </h3>
      <p className="quiet">
        Saved X searches, run on a schedule. Use X's own operators, like <span className="mono">rust lang:en min_faves:20</span>. Fresh posts they find are offered for replies like a watched account's.
      </p>
      {searches.isLoading && <SkeletonList rows={2} height={48} />}
      {data?.watch.off_reason && <p className="error">{data.watch.off_reason}</p>}
      {data?.searches.some((search) => search.last_error?.startsWith("X now requires a request header")) && (
        <p className="error">X now requires a request header we don't forge. Web search is off; add an xAI key (XAI_API_KEY) to use the xAI backend.</p>
      )}
      {data && !data.watch.off_reason && data.watch.backend === "xai" && (
        <span className="mono">
          xAI X Search: {count(data.xai.posts_today)} of {count(data.xai.daily_post_cap)} posts fetched in the last 24 h
        </span>
      )}
      {data && data.searches.length > 0 && (
        <ul className="author-list">
          {data.searches.map((search) => (
            <SearchRow key={search.id} search={search} onChange={(action) => change.mutate(action)} />
          ))}
        </ul>
      )}
      <form className="reply-form" onSubmit={submit}>
        <Input value={query} aria-label="X search" placeholder="local llm min_faves:20 lang:en" onChange={(event) => setQuery(event.target.value)} />
        <Button type="submit" icon={Plus} loading={add.isPending} disabled={!query.trim()}>
          Add
        </Button>
      </form>
      {failure && <p className="error">{failure.message}</p>}
    </section>
  );
}

function SearchRow({ search, onChange }: { search: SavedSearch; onChange: (action: () => Promise<unknown>) => void }) {
  return (
    <li className="author-row">
      <div className="author-main">
        <span className="author-name">
          <span className="mono">{search.query}</span>
          {search.paused && <Chip tone="muted">Paused</Chip>}
          {!search.paused && search.gap_minutes > search.every_minutes && <Chip tone="attention">Slowed to {search.gap_minutes} min</Chip>}
        </span>
        <span className="mono">
          {search.last_run_at ? `last run ${ago(search.last_run_at)}` : "not run yet"} · every {search.every_minutes} min · {count(search.posts_found)} posts found ·{" "}
          {count(search.candidates_made)} candidates made
        </span>
        {search.last_error && <span className="mono muted">{search.last_error}</span>}
      </div>
      <div className="author-actions">
        <AutoFlag on={search.auto_reply} name={search.query} onChange={(auto) => onChange(() => api.setSearchAuto(search.id, auto))} />
        <IconButton
          icon={search.paused ? Play : Pause}
          size="sm"
          label={search.paused ? "Resume this search" : "Pause this search"}
          onClick={() => onChange(() => api.pauseSearch(search.id, !search.paused))}
        />
        <IconButton icon={X} size="sm" label="Remove" onClick={() => onChange(() => api.removeSearch(search.id))} />
      </div>
    </li>
  );
}

function LoopStatus({ loop, onChange }: { loop: ReplyLoop; onChange: (action: () => Promise<unknown>) => void }) {
  const paused = loop.pause.state !== "running";
  return (
    <div className="loop-status">
      <div className="loop-line">
        <Switch checked={loop.on} label="Read accounts for fresh posts" onChange={(on) => onChange(() => api.switchReplyLoop(on))} />
        <span>{loop.on ? `Each account every ${loop.cadence_minutes} min, ${loop.window} IST` : "Switched off: nothing is read for this list"}</span>
      </div>
      {loop.reads.walls > 0 && (
        <span className="mono">
          X showed {loop.reads.walls === 1 ? "a wall" : `${loop.reads.walls} walls`} in the last 24 h · {loop.reads.total} of {loop.read_limit} reads
        </span>
      )}
      {paused && (
        <div className="loop-paused">
          <span>
            {loop.pause.state === "until"
              ? `X showed a wall. Paused until ${new Date(loop.pause.until).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}.`
              : "X showed walls twice in a day. Paused until you resume."}
          </span>
          <Button size="sm" onClick={() => onChange(api.resumeReplyLoop)}>
            Resume
          </Button>
        </div>
      )}
    </div>
  );
}

function AuthorRow({ author, onChange }: { author: Author; onChange: (action: () => Promise<unknown>) => void }) {
  const status = STATUS[author.status];
  const canPin = author.status === "active" || author.status === "candidate";
  return (
    <li className="author-row">
      <div className="author-main">
        <span className="author-name">
          <a className="link" href={`https://x.com/${author.handle}`} target="_blank" rel="noreferrer">
            @{author.handle}
          </a>
          {author.status !== "active" && <Chip tone={status.tone}>{status.label}</Chip>}
          {author.pinned && <Chip tone="outline">Pinned</Chip>}
        </span>
        <span className="mono">
          {author.followers === null ? "followers not read yet" : `${count(author.followers)} followers`}
          {author.last_read_at && ` · read ${ago(author.last_read_at)}`}
          {author.replies_sent > 0
            ? ` · your replies: ${author.replies_sent}, median ${count(author.median_views)}, best ${count(author.max_views)} views`
            : " · no replies from you yet"}
        </span>
        {(author.note ?? author.last_error) && <span className="mono muted">{author.note ?? author.last_error}</span>}
      </div>
      <div className="author-actions">
        {author.status === "active" && <AutoFlag on={author.auto_reply} name={`@${author.handle}`} onChange={(auto) => onChange(() => api.setAuthorAuto(author.handle, auto))} />}
        {canPin && (
          <IconButton
            icon={author.pinned ? PinOff : Pin}
            size="sm"
            label={author.pinned ? "Unpin" : "Pin: read this account first"}
            onClick={() => onChange(() => api.pinAuthor(author.handle, !author.pinned))}
          />
        )}
        <IconButton icon={X} size="sm" label="Remove" onClick={() => onChange(() => api.removeAuthor(author.handle))} />
      </div>
    </li>
  );
}

/** "Auto" with its switch: Auto mode may send by itself under this account's or search's posts. Hidden on a server without the flag. */
function AutoFlag({ on, name, onChange }: { on: boolean | undefined; name: string; onChange: (auto: boolean) => void }) {
  if (on === undefined) return null;
  return (
    <label className="auto-flag" data-on={on ? "true" : undefined} title={on ? "Auto may reply here by itself" : "Drafts only: nothing is sent here by itself"}>
      Auto
      <Switch checked={on} label={`Auto replies under ${name}`} onChange={onChange} />
    </label>
  );
}

/** What reading X brings in and what the replies reach: the chips that stood on Automation. */
function ReadChips() {
  const reading = useAuthors().data;
  const searches = useSearches().data;
  const autopilot = useAutopilot().data;
  const feed = useQuery({ queryKey: ["ship-log"], queryFn: api.shipLog, refetchInterval: 60_000 }).data?.feed;
  const loop = reading?.reply_loop;
  if (!loop) return null;
  const accounts = reading.authors.filter((author) => author.status === "active").length;
  const searchCount = searches?.searches.filter((search) => !search.paused).length ?? 0;
  const by = loop.fresh_by_source;
  const low = autopilot?.low_reach;
  return (
    <div className="ap-bar" role="group" aria-label="Reading and reach">
      <Tooltip label={`Watched accounts and saved searches are read, ${loop.window}. Searches count towards the reads.`}>
        <span className="ap-chip" tabIndex={0}>
          Reads today <strong>{loop.reads.total}</strong> of {loop.read_limit} · {accounts} accounts{searchCount > 0 ? ` · ${searchCount} searches` : ""}
        </span>
      </Tooltip>
      <Tooltip label="Fresh original posts first seen per hour over the last six hours (under 30 minutes old when seen), by where they came from.">
        <span className="ap-chip" tabIndex={0}>
          Fresh an hour · watched <strong>{by.watched.toFixed(1)}</strong> · search <strong>{by.search.toFixed(1)}</strong>
          {by.feed > 0 && (
            <>
              {" "}
              · feed <strong>{by.feed.toFixed(1)}</strong>
            </>
          )}
        </span>
      </Tooltip>
      {low && low.read > 0 && (
        <Tooltip label="Autopilot replies that had under 5 views an hour after they went out, of those read then (last 14 days). Auto stops itself when 3 of the last 5 are this low.">
          <span className="ap-chip" tabIndex={0} data-tone={low.read >= 20 && low.low / low.read > 0.4 ? "attention" : undefined}>
            Under 5 views at 1 h · <strong>{low.low}</strong> of {low.read}
          </span>
        </Tooltip>
      )}
      {feed && (
        <Tooltip label="Your home timeline's reading state.">
          <span className="ap-chip" tabIndex={0} data-tone={feed.includes("slowed") ? "attention" : undefined}>
            {feed}
          </span>
        </Tooltip>
      )}
      {autopilot && autopilot.scheduled.length > 0 && (
        <a className="ap-chip" href={autopilot.x_scheduled_url} target="_blank" rel="noreferrer">
          {autopilot.scheduled.length} on X's scheduled list <ArrowUpRight aria-hidden="true" />
        </a>
      )}
    </div>
  );
}
