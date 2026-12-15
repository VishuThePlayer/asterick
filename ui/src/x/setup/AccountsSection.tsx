import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowUpRight, Pause, Pin, PinOff, Play, Plus, X } from "lucide-react";
import { useState, type FormEvent, type ReactNode } from "react";

import { api, type Author, type AuthorStatus, type ReplyLoop, type SavedSearch } from "../../api";
import { ago, count } from "../../format";
import { Switch as ArcSwitch } from "../../kit/arc/Switch";
import { TagInput } from "../../kit/arc/TagInput";
import { Button } from "../../ui/Button";
import { Input } from "../../ui/Field";
import { IconButton } from "../../ui/IconButton";
import { SkeletonList } from "../../ui/Skeleton";
import { Switch } from "../../ui/Switch";
import { Tooltip } from "../../ui/Tooltip";
import { useAuthors, useAutopilot, useSearches } from "../hooks";
import { AUTO_ANY_NOTE } from "../cardNotice";
import { autoReplyAny } from "../pilot";

/** Why an account is on the list and not read. Amber and red only where he can do something about it. */
const STATUS: Record<AuthorStatus, { label: string; tone?: "attention" | "danger" }> = {
  active: { label: "Reading" },
  candidate: { label: "Waiting for a slot" },
  suggested: { label: "Suggested" },
  out_of_band: { label: "Under 500 followers", tone: "attention" },
  unreadable: { label: "Unreadable", tone: "danger" },
};

/** A read that failed because the browser bridge was briefly down: neutral, not red. */
const RETRYING: { label: string; tone?: "attention" | "danger" } = { label: "Temporary: retrying" };

type Act = (action: () => Promise<unknown>) => void;

/** True while "send any reply that passes" is on: the per-account and per-search Auto switches then change nothing. */
const useAnyReply = () => {
  const data = useAutopilot().data;
  return data !== undefined && autoReplyAny(data) === true;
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
  const act: Act = (action) => change.mutate(action);
  const anyReply = useAnyReply();

  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (handle.trim()) add.mutate(handle.trim());
  };
  const data = authors.data;
  const flagged = data?.authors.some((author) => author.auto_reply !== undefined) ?? false;
  const reading = data?.authors.filter((author) => author.status === "active") ?? [];
  const waiting = data?.authors.filter((author) => author.status !== "active") ?? [];
  const autoCount = reading.filter((author) => author.auto_reply).length;
  const pinned = reading.filter((author) => author.pinned);
  const inTurn = reading.filter((author) => !author.pinned);
  const failure = add.error ?? change.error ?? authors.error;
  const mutuals = data?.authors.some((author) => author.follows_me !== undefined) ?? false;
  const columns = 5 + (flagged ? 1 : 0) + (mutuals ? 1 : 0);

  return (
    <>
      {authors.isLoading && <SkeletonList rows={8} height={36} />}
      {data && <Reading loop={data.reply_loop} onChange={act} />}

      {data && (
        <section className="setup-part" aria-labelledby="setup-accounts">
          <div className="setup-part-head">
            <h3 id="setup-accounts" className="x-sub-title">
              Watched accounts
              <span className="x-sub-note">
                {reading.length} read{flagged ? `, ${autoCount} with Auto` : ""}
              </span>
            </h3>
            <form className="setup-add" onSubmit={submit}>
              <Input value={handle} aria-label="X handle" placeholder="@handle or profile link" invalid={add.isError} onChange={(event) => setHandle(event.target.value)} />
              <Button type="submit" icon={Plus} loading={add.isPending} disabled={!handle.trim()}>
                Add
              </Button>
            </form>
          </div>
          <p className="setup-about">
            {flagged
              ? anyReply
                ? AUTO_ANY_NOTE
                : "Auto sends a reply by itself only under an account whose Auto switch is on. Every other account still gives you drafts."
              : "The Auto switch per account comes with the new server build. Until then no account is marked."}
          </p>
          {failure && (
            <p className="error" role="alert">
              {failure.message}
            </p>
          )}
          {reading.length === 0 ? (
            <p className="quiet">No account is read yet. Add one above.</p>
          ) : (
            <div className="setup-table-wrap">
              <table className="setup-table" aria-labelledby="setup-accounts">
                <thead>
                  <tr>
                    <th scope="col">Account</th>
                    <th scope="col" className="num">
                      Followers
                    </th>
                    <th scope="col" className="num">
                      Your replies
                    </th>
                    <th scope="col" className="num">
                      Usual views
                    </th>
                    <th scope="col" className="act">
                      <span className="sr-only">Pin or remove</span>
                    </th>
                    {mutuals && (
                      <th scope="col" className="ctl" title="Set it by hand: X does not say who follows you back">
                        Follows you
                      </th>
                    )}
                    {flagged && (
                      <th scope="col" className="ctl" data-idle={anyReply || undefined} title={anyReply ? AUTO_ANY_NOTE : undefined}>
                        Auto
                      </th>
                    )}
                  </tr>
                </thead>
                {pinned.length > 0 && (
                  <tbody>
                    {inTurn.length > 0 && <GroupRow columns={columns}>Pinned: read first</GroupRow>}
                    {pinned.map((author) => (
                      <AuthorRow key={author.handle} author={author} flagged={flagged} mutuals={mutuals} onChange={act} />
                    ))}
                  </tbody>
                )}
                {inTurn.length > 0 && (
                  <tbody>
                    {pinned.length > 0 && <GroupRow columns={columns}>Read in turn</GroupRow>}
                    {inTurn.map((author) => (
                      <AuthorRow key={author.handle} author={author} flagged={flagged} mutuals={mutuals} onChange={act} />
                    ))}
                  </tbody>
                )}
              </table>
            </div>
          )}
          {waiting.length > 0 && (
            <details className="setup-fold">
              <summary>{waiting.length} waiting for a slot or not read</summary>
              <div className="setup-table-wrap">
                <table className="setup-table" aria-label="Accounts waiting for a slot or not read">
                  <thead>
                    <tr>
                      <th scope="col">Account</th>
                      <th scope="col">Why</th>
                      <th scope="col" className="num">
                        Followers
                      </th>
                      <th scope="col" className="act">
                        <span className="sr-only">Pin or remove</span>
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {waiting.map((author) => (
                      <WaitingRow key={author.handle} author={author} onChange={act} />
                    ))}
                  </tbody>
                </table>
              </div>
            </details>
          )}
        </section>
      )}

      <Searches />
      <NeverReply />

      {data && data.suggested.length > 0 && <Suggested suggested={data.suggested} adding={add.isPending ? add.variables : undefined} onAdd={(handle) => add.mutate(handle)} />}
    </>
  );
}

/** How many suggestions stand open; the rest are one press away. */
const SUGGESTED_OPEN = 5;

function Suggested({ suggested, adding, onAdd }: { suggested: { handle: string; reason: string }[]; adding: string | undefined; onAdd: (handle: string) => void }) {
  const [all, setAll] = useState(false);
  const shown = all ? suggested : suggested.slice(0, SUGGESTED_OPEN);
  return (
    <section className="setup-part" aria-labelledby="setup-suggested">
      <h3 id="setup-suggested" className="x-sub-title">
        Suggested accounts
        <span className="x-sub-note">{suggested.length}</span>
      </h3>
      <div className="setup-table-wrap">
        <table className="setup-table" aria-labelledby="setup-suggested">
          <thead>
            <tr>
              <th scope="col">Account</th>
              <th scope="col">Why</th>
              <th scope="col" className="act">
                <span className="sr-only">Add</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {shown.map((one) => (
              <tr key={one.handle}>
                <td>
                  <Handle handle={one.handle} />
                </td>
                <td className="grow" title={one.reason}>
                  {one.reason}
                </td>
                <td className="act">
                  <Button size="sm" variant="ghost" icon={Plus} aria-label={`Add @${one.handle}`} loading={adding === one.handle} onClick={() => onAdd(one.handle)}>
                    Add
                  </Button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {suggested.length > SUGGESTED_OPEN && (
        <Button size="sm" variant="ghost" className="setup-more" aria-expanded={all} onClick={() => setAll(!all)}>
          {all ? "Show fewer" : `Show all ${suggested.length}`}
        </Button>
      )}
    </section>
  );
}

const GroupRow = ({ columns, children }: { columns: number; children: ReactNode }) => (
  <tr className="setup-group">
    <th colSpan={columns} scope="colgroup">
      {children}
    </th>
  </tr>
);

const Handle = ({ handle, title }: { handle: string; title?: string }) => (
  <a className="setup-handle" href={`https://x.com/${handle}`} target="_blank" rel="noreferrer" title={title}>
    @{handle}
  </a>
);

/** Whether the accounts are read at all, the loop's pause, and what the reading brings in: facts with their names above them. */
function Reading({ loop, onChange }: { loop: ReplyLoop; onChange: Act }) {
  const paused = loop.pause.state !== "running";
  return (
    <section className="setup-reading" aria-label="Reading">
      <div className="setup-reading-line">
        <ArcSwitch checked={loop.on} label="Read accounts for fresh posts" aria-describedby="setup-reading-how" onCheckedChange={(on) => onChange(() => api.switchReplyLoop(on))} />
        <span id="setup-reading-how" className="setup-reading-how">
          {loop.on ? `Each account every ${loop.cadence_minutes} min, ${loop.window} IST` : "Switched off: nothing is read for this list"}
        </span>
        <ScheduledLink />
      </div>
      {paused && (
        <p className="attention-text setup-pause">
          <span>
            {loop.pause.state === "until"
              ? `X showed a wall. Paused until ${new Date(loop.pause.until).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}.`
              : "X showed walls twice in a day. Paused until you resume."}
          </span>
          <Button size="sm" onClick={() => onChange(api.resumeReplyLoop)}>
            Resume
          </Button>
        </p>
      )}
      <ReadFacts />
    </section>
  );
}

function ScheduledLink() {
  const autopilot = useAutopilot().data;
  if (!autopilot || autopilot.scheduled.length === 0) return null;
  return (
    <a className="setup-out" href={autopilot.x_scheduled_url} target="_blank" rel="noreferrer">
      {autopilot.scheduled.length} on X's scheduled list <ArrowUpRight aria-hidden="true" />
    </a>
  );
}

/** One fact: its name above it, and what it counts on hover or focus. */
function Fact({ name, about, tone, children }: { name: string; about: string; tone?: "attention"; children: ReactNode }) {
  return (
    <Tooltip label={about}>
      <span className="setup-fact" tabIndex={0} data-tone={tone}>
        <span className="setup-fact-name">{name}</span>
        <span className="setup-fact-value">{children}</span>
      </span>
    </Tooltip>
  );
}

/** What reading X brings in and what the replies reach. */
function ReadFacts() {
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
  const walls = loop.reads.walls;
  return (
    <div className="setup-facts" role="group" aria-label="Reading and reach">
      <Fact name="Reads today" tone={walls > 0 ? "attention" : undefined} about={`Watched accounts and saved searches are read, ${loop.window}. Searches count towards the reads. ${accounts} accounts${searchCount > 0 ? ` and ${searchCount} searches` : ""} now.`}>
        <b>{loop.reads.total.toLocaleString("en-US")}</b> of {loop.read_limit.toLocaleString("en-US")}
        {walls > 0 && <span className="setup-fact-more">X showed {walls === 1 ? "a wall" : `${walls} walls`} in the last 24 h</span>}
      </Fact>
      <Fact name="Fresh posts an hour" about="Fresh original posts first seen per hour over the last six hours (under 30 minutes old when seen), by where they came from.">
        <b>{by.watched.toFixed(1)}</b> watched, <b>{by.search.toFixed(1)}</b> search
        {by.feed > 0 && (
          <>
            , <b>{by.feed.toFixed(1)}</b> feed
          </>
        )}
      </Fact>
      {low && low.read > 0 && (
        <Fact name="Under 5 views after 1 h" tone={low.read >= 20 && low.low / low.read > 0.4 ? "attention" : undefined} about="Autopilot replies that had under 5 views an hour after they went out, of those read then (last 14 days). Auto stops itself when 3 of the last 5 are this low.">
          <b>{low.low}</b> of {low.read} replies
        </Fact>
      )}
      {feed && (
        <Fact name="Home timeline" tone={feed.includes("slowed") ? "attention" : undefined} about="Your home timeline's reading state.">
          {feed.replace(/^Feed:\s*/i, "")}
        </Fact>
      )}
    </div>
  );
}

function RowActions({ children }: { children: ReactNode }) {
  return (
    <td className="act">
      <span className="setup-row-actions">{children}</span>
    </td>
  );
}

function AuthorRow({ author, flagged, mutuals, onChange }: { author: Author; flagged: boolean; mutuals: boolean; onChange: Act }) {
  const anyReply = useAnyReply();
  const replied = author.replies_sent > 0;
  return (
    <tr>
      <td>
        <Handle handle={author.handle} title={author.last_read_at ? `Read ${ago(author.last_read_at)}` : "Not read yet"} />
        {author.retrying && <span className="setup-cell-note">Temporary: retrying</span>}
        {!author.retrying && (author.note ?? author.last_error) && <span className="setup-cell-note">{author.note ?? author.last_error}</span>}
      </td>
      <td className="num" title={author.followers === null ? "Followers not read yet" : undefined}>
        {count(author.followers)}
      </td>
      <td className="num" title={replied ? undefined : "No replies from you yet"}>
        {replied ? author.replies_sent : ""}
      </td>
      <td className="num" title={replied ? `Your best reply here got ${count(author.max_views)} views` : undefined}>
        {replied ? count(author.median_views) : ""}
      </td>
      <RowActions>
        <IconButton icon={author.pinned ? PinOff : Pin} size="sm" label={author.pinned ? "Unpin" : "Pin: read this account first"} onClick={() => onChange(() => api.pinAuthor(author.handle, !author.pinned))} />
        <IconButton icon={X} size="sm" label={`Remove @${author.handle}`} onClick={() => onChange(() => api.removeAuthor(author.handle))} />
      </RowActions>
      {mutuals && (
        <td className="ctl">
          {author.follows_me !== undefined && (
            <Switch
              checked={author.follows_me}
              label={`@${author.handle} follows you`}
              title={author.follows_me ? "Follows you back: their posts come first" : "Does not follow you back, as far as you set it"}
              onChange={(on) => onChange(() => api.setAuthorFollows(author.handle, on))}
            />
          )}
        </td>
      )}
      {flagged && (
        <td className="ctl" data-idle={anyReply || undefined}>
          {author.auto_reply !== undefined && (
            <Switch
              checked={author.auto_reply}
              label={`Auto replies under @${author.handle}`}
              title={anyReply ? "No effect while any reply that passes is on" : author.auto_reply ? "Auto may reply here by itself" : "Drafts only: nothing is sent here by itself"}
              onChange={(auto) => onChange(() => api.setAuthorAuto(author.handle, auto))}
            />
          )}
        </td>
      )}
    </tr>
  );
}

function WaitingRow({ author, onChange }: { author: Author; onChange: Act }) {
  const status = author.retrying ? RETRYING : STATUS[author.status];
  const why = author.note ?? author.last_error;
  return (
    <tr>
      <td>
        <Handle handle={author.handle} title={author.last_read_at ? `Read ${ago(author.last_read_at)}` : "Not read yet"} />
        {author.pinned && <Pin className="setup-pin" aria-label="Pinned: read first" />}
      </td>
      <td className="grow">
        <span data-tone={status.tone}>{status.label}</span>
        {why && <span className="setup-cell-note">{why}</span>}
      </td>
      <td className="num" title={author.followers === null ? "Followers not read yet" : undefined}>
        {count(author.followers)}
      </td>
      <RowActions>
        {author.status === "candidate" && (
          <IconButton icon={author.pinned ? PinOff : Pin} size="sm" label={author.pinned ? "Unpin" : "Pin: read this account first"} onClick={() => onChange(() => api.pinAuthor(author.handle, !author.pinned))} />
        )}
        <IconButton icon={X} size="sm" label={`Remove @${author.handle}`} onClick={() => onChange(() => api.removeAuthor(author.handle))} />
      </RowActions>
    </tr>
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
  const flagged = data?.searches.some((search) => search.auto_reply !== undefined) ?? false;
  const anyReply = useAnyReply();
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (query.trim()) add.mutate(query.trim());
  };
  return (
    <section className="setup-part" aria-labelledby="setup-searches">
      <div className="setup-part-head">
        <h3 id="setup-searches" className="x-sub-title">
          Searches
          {data && flagged && <span className="x-sub-note">{data.searches.filter((search) => search.auto_reply).length} with Auto</span>}
        </h3>
        <form className="setup-add" onSubmit={submit}>
          <Input value={query} aria-label="X search" placeholder="local llm min_faves:20 lang:en" invalid={add.isError} onChange={(event) => setQuery(event.target.value)} />
          <Button type="submit" icon={Plus} loading={add.isPending} disabled={!query.trim()}>
            Add
          </Button>
        </form>
      </div>
      <p className="setup-about">
        Saved X searches, run on a schedule. Use X's own operators, like <code>rust lang:en min_faves:20</code>. Fresh posts they find are offered for replies like a watched account's. Auto is off by default: X's rules forbid automated
        replies found by keyword search. Turn it on at your own risk.{anyReply ? ` ${AUTO_ANY_NOTE}` : ""}
      </p>
      {searches.isLoading && <SkeletonList rows={3} height={36} />}
      {data?.watch.off_reason && <p className="error">{data.watch.off_reason}</p>}
      {data?.searches.some((search) => search.last_error?.startsWith("X now requires a request header")) && (
        <p className="error">X now requires a request header we don't forge. Web search is off; add an xAI key (XAI_API_KEY) to use the xAI backend.</p>
      )}
      {data && !data.watch.off_reason && data.watch.backend === "xai" && (
        <p className="setup-about">
          xAI X Search: {count(data.xai.posts_today)} of {count(data.xai.daily_post_cap)} posts fetched in the last 24 h
        </p>
      )}
      {failure && (
        <p className="error" role="alert">
          {failure.message}
        </p>
      )}
      {data && data.searches.length > 0 && (
        <div className="setup-table-wrap">
          <table className="setup-table" aria-labelledby="setup-searches">
            <thead>
              <tr>
                <th scope="col">Search</th>
                <th scope="col" className="num">
                  Posts found
                </th>
                <th scope="col" className="num">
                  Offered
                </th>
                <th scope="col" className="act">
                  <span className="sr-only">Pause or remove</span>
                </th>
                {flagged && (
                  <th scope="col" className="ctl" data-idle={anyReply || undefined} title={anyReply ? AUTO_ANY_NOTE : undefined}>
                    Auto
                  </th>
                )}
              </tr>
            </thead>
            <tbody>
              {data.searches.map((search) => (
                <SearchRow key={search.id} search={search} flagged={flagged} onChange={(action) => change.mutate(action)} />
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

function SearchRow({ search, flagged, onChange }: { search: SavedSearch; flagged: boolean; onChange: Act }) {
  const anyReply = useAnyReply();
  const slowed = !search.paused && search.gap_minutes > search.every_minutes;
  return (
    <tr data-paused={search.paused || undefined}>
      <td className="grow" title={`${search.last_run_at ? `Last run ${ago(search.last_run_at)}` : "Not run yet"}, every ${search.every_minutes} min`}>
        <code className="setup-query">{search.query}</code>
        {search.paused && (
          <span className="setup-state-word">
            <i className="setup-diamond" aria-hidden="true" />
            Paused
          </span>
        )}
        {slowed && (
          <span className="setup-state-word" data-tone="attention">
            Slowed to {search.gap_minutes} min
          </span>
        )}
        {search.last_error && (
          <span className="setup-cell-note" data-tone="attention">
            {search.last_error}
          </span>
        )}
      </td>
      <td className="num">{count(search.posts_found)}</td>
      <td className="num" title="Posts offered for a reply">
        {count(search.candidates_made)}
      </td>
      <RowActions>
        <IconButton icon={search.paused ? Play : Pause} size="sm" label={search.paused ? "Resume this search" : "Pause this search"} onClick={() => onChange(() => api.pauseSearch(search.id, !search.paused))} />
        <IconButton icon={X} size="sm" label="Remove this search" onClick={() => onChange(() => api.removeSearch(search.id))} />
      </RowActions>
      {flagged && (
        <td className="ctl" data-idle={anyReply || undefined}>
          {search.auto_reply !== undefined && (
            <Switch
              checked={search.auto_reply}
              label={`Auto replies under ${search.query}`}
              title={anyReply ? "No effect while any reply that passes is on" : search.auto_reply ? "Auto may reply here by itself" : "Drafts only: nothing is sent here by itself"}
              onChange={(auto) => onChange(() => api.setSearchAuto(search.id, auto))}
            />
          )}
        </td>
      )}
    </tr>
  );
}

/** The handle in "@name", "name" or a profile link, for showing it at once. */
const handleOf = (typed: string) =>
  typed
    .trim()
    .replace(/^https?:\/\/(www\.)?(x|twitter)\.com\//i, "")
    .replace(/^@/, "")
    .replace(/[/?#].*$/, "");

/** Authors that are never replied to or quoted, from whatever finds their posts. */
function NeverReply() {
  const queryClient = useQueryClient();
  const skipped = useQuery({ queryKey: ["skipped-authors"], queryFn: api.skippedAuthors });
  const refresh = () => {
    void queryClient.invalidateQueries({ queryKey: ["authors"] });
    return queryClient.invalidateQueries({ queryKey: ["skipped-authors"] });
  };
  // A handle on its way to the server stands in the field at once; one on its way out leaves at once.
  const [adding, setAdding] = useState<string[]>([]);
  const [removing, setRemoving] = useState<string[]>([]);
  const add = useMutation({
    mutationFn: api.skipAuthor,
    onSettled: async (_data, _error, typed) => {
      await refresh();
      setAdding((all) => all.filter((one) => one !== handleOf(typed)));
    },
  });
  const remove = useMutation({
    mutationFn: api.unskipAuthor,
    onSettled: async (_data, _error, handle) => {
      await refresh();
      setRemoving((all) => all.filter((one) => one !== handle));
    },
  });
  const failure = add.error ?? remove.error ?? skipped.error;
  const stored = skipped.data ?? [];
  const known = (handle: string) => stored.some((author) => author.handle.toLowerCase() === handle.toLowerCase());
  const tags = [...stored.filter((author) => !removing.includes(author.handle)).map((author) => `@${author.handle}`), ...adding.filter((handle) => !known(handle)).map((handle) => `@${handle}`)];
  const change = (next: string[]) => {
    for (const typed of next.filter((one) => !tags.includes(one))) {
      // "@name", "name" or a profile link: the server reads the handle out of what he typed.
      const handle = handleOf(typed);
      if (!handle || known(handle)) continue;
      setAdding((all) => [...all, handle]);
      add.mutate(typed);
    }
    for (const tag of tags.filter((one) => !next.includes(one))) {
      setRemoving((all) => [...all, handleOf(tag)]);
      remove.mutate(handleOf(tag));
    }
  };
  return (
    <section className="setup-part" aria-labelledby="setup-never">
      <h3 id="setup-never" className="x-sub-title">
        Never reply to
      </h3>
      <p id="setup-never-about" className="setup-about">
        Their posts never become candidates, are never quoted, and they are never suggested as accounts to watch. It is checked again just before any press.
      </p>
      {skipped.isLoading ? (
        <SkeletonList rows={1} height={36} />
      ) : (
        <TagInput
          label="Handle never to reply to"
          aria-describedby="setup-never-about"
          placeholder="@handle"
          value={tags}
          onValueChange={change}
          locked={stored.filter((author) => author.from_config).map((author) => `@${author.handle}`)}
          lockedReason="set in the settings file"
          invalid={add.isError}
        />
      )}
      {failure && (
        <p className="error" role="alert">
          {failure.message}
        </p>
      )}
    </section>
  );
}
