import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Pause, Pin, PinOff, Play, Plus, X } from "lucide-react";
import { useState, type FormEvent } from "react";
import { useLocation, useNavigate } from "react-router";

import { api, type SavedSearch, type SkippedAuthor, type Author, type AuthorStatus, type GroupMedian, type Reviewer, type ReplyLoop, type Rule, type RuleFile, type RuleStatus } from "../api";
import { LearningSync } from "../components/LearningSync";
import { ScrollPage } from "../components/ScrollPage";
import { ago, count, relativeTime } from "../format";
import { Button } from "../ui/Button";
import { Chip, type ChipTone } from "../ui/Chip";
import { Input, Select } from "../ui/Field";
import { IconButton } from "../ui/IconButton";
import { SegmentedControl } from "../ui/SegmentedControl";
import { SkeletonList } from "../ui/Skeleton";
import { Switch } from "../ui/Switch";
import { FormatsPanel } from "./FormatsPanel";
import { useAuthors, useRules, useSearches } from "./hooks";
import { ToneProfiles, VoiceReview } from "./VoiceCorpus";
import { becauseText, RuleRow } from "./RuleRow";

type Segment = "learned" | "accounts" | "voice";

/** What it has learned about his writing, and the accounts the reply loop reads. `#accounts` opens the second. */
export function Setup() {
  const { hash } = useLocation();
  const navigate = useNavigate();
  const segment: Segment = hash === "#accounts" ? "accounts" : hash === "#voice" ? "voice" : "learned";

  return (
    <ScrollPage>
      <SegmentedControl
        label="Setup"
        value={segment}
        onChange={(next) => void navigate({ hash: next === "learned" ? "" : next }, { replace: true })}
        options={[
          { value: "learned", label: "What it learned" },
          { value: "voice", label: "Your voice" },
          { value: "accounts", label: "Accounts" },
        ]}
      />
      {segment === "learned" ? <Learned /> : segment === "voice" ? <VoiceReview /> : <Accounts />}
    </ScrollPage>
  );
}

/* ---------- what it learned ---------- */

const GROUPS: { title: string; kind: string | null }[] = [
  { title: "Replies", kind: "reply" },
  { title: "Quotes", kind: "quote" },
  { title: "Posts", kind: "original" },
  { title: "Every draft", kind: null },
];

const KIND_WORD: Record<string, string> = { reply: "replies", quote: "quotes", original: "posts" };

/** The voice profile as one paragraph: the model's lines become clauses; the counts stay below in small type. */
function Voice({ text }: { text: string }) {
  const lines = text.split("\n").map((line) => line.trim()).filter(Boolean);
  const traits = lines.filter((line) => line.startsWith("- ")).map((line) => line.slice(2));
  const counts = lines.filter((line) => !line.startsWith("- ")).map((line) => line.replace(/^His /, "Your "));
  return (
    <div className="voice">
      {traits.length > 0 && <p>Your writing {traits.join("; ")}.</p>}
      {counts.map((line) => (
        <p key={line} className="mono muted">
          {line}
        </p>
      ))}
    </div>
  );
}

const WHO: Record<GroupMedian["who"], string> = { him: "You", asterick: "Asterick, sent by you", autopilot: "Autopilot" };
const KIND_TITLE: Record<string, string> = { original: "Posts", quote: "Quotes", reply: "Replies" };

/** Is it learning: his posts against Asterick's by kind, and whether the reviewer decides. Views over time are on Your posts. */
function IsItLearning() {
  const overview = useQuery({ queryKey: ["learning-overview"], queryFn: api.learningOverview, refetchInterval: 60_000 });
  if (overview.error) return <p className="error">{overview.error.message}</p>;
  if (!overview.data) return <SkeletonList rows={1} height={64} />;
  const { medians, reviewer } = overview.data;
  const kinds = [...new Set(medians.map((group) => group.kind))];
  return (
    <>
      <ReviewerSection reviewer={reviewer} />
      {medians.length > 0 && (
        <section className="learned-section">
          <h2 className="section-title">Your posts against Asterick's</h2>
          <p className="quiet">Standing is where a post stands among your own of the kind, 0 to 100, once it is a day old.</p>
          <table className="an-table">
            <thead>
              <tr>
                <th scope="col">Kind</th>
                <th scope="col">Written by</th>
                <th scope="col">Posts</th>
                <th scope="col">Median views</th>
                <th scope="col">Median standing</th>
              </tr>
            </thead>
            <tbody>
              {kinds.flatMap((kind) =>
                medians
                  .filter((group) => group.kind === kind)
                  .map((group) => (
                    <tr key={`${kind}-${group.who}`}>
                      <th scope="row">{KIND_TITLE[kind] ?? kind}</th>
                      <td>{WHO[group.who]}</td>
                      <td>{group.posts}</td>
                      <td>{group.median_views === null ? "–" : count(Math.round(group.median_views))}</td>
                      <td>{group.median_standing === null ? "–" : Math.round(group.median_standing)}</td>
                    </tr>
                  )),
              )}
            </tbody>
          </table>
        </section>
      )}
    </>
  );
}

/** Whether the reviewer chooses which draft goes out, why, and a way to measure it again. */
function ReviewerSection({ reviewer }: { reviewer: Reviewer }) {
  const queryClient = useQueryClient();
  const measure = useMutation({
    mutationFn: api.measureReviewer,
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["learning-overview"] }),
  });
  const last = reviewer.runs[0];
  return (
    <section className="learned-section">
      <h2 className="section-title">
        The reviewer <Chip tone={reviewer.ready ? "accent-soft" : "muted"}>{reviewer.ready ? "chooses what goes out" : "not used yet"}</Chip>
      </h2>
      <p>{reviewer.detail}</p>
      {last && (
        <p className="mono">
          Measured {relativeTime(last.at)} with {last.judge}
          {(last.detail.sets ?? []).map((set) => ` · ${set.name}: ${set.correct} of ${set.pairs}${set.unsure ? `, ${set.unsure} unsure` : ""}`).join("")}
        </p>
      )}
      <div>
        <Button size="sm" loading={measure.isPending} disabled={measure.isSuccess} onClick={() => measure.mutate()}>
          {measure.isSuccess ? "Measuring; the result joins the list below" : "Measure it now"}
        </Button>
      </div>
      {measure.error && <p className="error">{measure.error.message}</p>}
    </section>
  );
}

function Learned() {
  const queryClient = useQueryClient();
  const rules = useRules();
  const ledger = useQuery({ queryKey: ["ledger"], queryFn: api.ledger, refetchInterval: 30_000 });
  const refresh = () => Promise.all([queryClient.invalidateQueries({ queryKey: ["rules"] }), queryClient.invalidateQueries({ queryKey: ["ledger"] })]);
  const change = useMutation({
    mutationFn: (action: () => Promise<unknown>) => action(),
    onSuccess: refresh,
  });

  const all = rules.data ?? [];
  const byId = new Map(all.map((rule) => [rule.id, rule]));
  const noticed = all.filter((rule) => rule.status === "candidate");
  const settled = all.filter((rule) => rule.status !== "candidate");
  const edit = (rule: Rule) => (next: { text?: string; status?: RuleStatus }) => change.mutate(() => api.updateRule(rule.id, next));
  const remove = (rule: Rule) => () => change.mutate(() => api.deleteRule(rule.id));

  return (
    <>
      <LearningSync />
      <IsItLearning />
      <FormatsPanel />
      <ToneProfiles />
      {change.error && <p className="error">{change.error.message}</p>}

      {noticed.length > 0 && (
        <section className="learned-section">
          <h2 className="section-title">Noticed</h2>
          <p className="quiet">Patterns it saw in your decisions but does not use yet. Keep the ones that are true.</p>
          <ul className="rule-list">
            {noticed.map((rule) => (
              <RuleRow key={rule.id} rule={rule} candidate onChange={edit(rule)} onDelete={remove(rule)} />
            ))}
          </ul>
        </section>
      )}

      <section className="learned-section">
        <h2 className="section-title">What changed, newest first</h2>
        {ledger.isLoading && <SkeletonList />}
        {ledger.data?.length === 0 && <p className="quiet">Nothing yet. It learns from the drafts you edit, reject or post, and from your own posts.</p>}
        <ul className="rule-list">
          {(ledger.data ?? []).map((row) => {
            const rule = row.rule_id === null ? undefined : byId.get(row.rule_id);
            const because = row.op === "add" ? rule && becauseText(rule) : null;
            const scope = rule?.scope_kind ? `for ${KIND_WORD[rule.scope_kind] ?? rule.scope_kind}` : null;
            return (
              <li key={row.id} className={row.outcome === "refused" ? "rule refused" : "rule"}>
                <div className="rule-main">
                  <span>{row.summary}</span>
                  {row.op === "voice profile" && row.after && <Voice text={row.after} />}
                  <span className="mono">
                    {relativeTime(row.at)}
                    {scope && ` · ${scope}`}
                    {because && ` · ${because}`}
                  </span>
                </div>
              </li>
            );
          })}
        </ul>
      </section>

      {rules.isLoading && <SkeletonList />}
      {GROUPS.map(({ title, kind }) => {
        const group = settled.filter((rule) => (rule.scope_kind ?? null) === kind);
        const on = group.filter((rule) => rule.status === "active");
        const off = group.filter((rule) => rule.status !== "active");
        if (group.length === 0) return null;
        return (
          <section key={title} className="learned-section">
            <h2 className="section-title">
              {kind === null ? "Rules for every draft" : `Rules for ${title.toLowerCase()}`} <span className="mono">{on.length} on</span>
            </h2>
            <ul className="rule-list">
              {on.map((rule) => (
                <RuleRow key={rule.id} rule={rule} onChange={edit(rule)} onDelete={remove(rule)} />
              ))}
            </ul>
            {off.length > 0 && (
              <details className="rules-off">
                <summary className="mono">{off.length} turned off</summary>
                <ul className="rule-list">
                  {off.map((rule) => (
                    <RuleRow key={rule.id} rule={rule} onChange={edit(rule)} onDelete={remove(rule)} />
                  ))}
                </ul>
              </details>
            )}
          </section>
        );
      })}

      <AddRule onAdded={() => void refresh()} />
    </>
  );
}

function AddRule({ onAdded }: { onAdded: () => void }) {
  const [file, setFile] = useState<RuleFile>("style");
  const [text, setText] = useState("");
  const add = useMutation({
    mutationFn: () => api.addRule(file, text.trim()),
    onSuccess: () => {
      setText("");
      onAdded();
    },
  });

  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (text.trim()) add.mutate();
  };

  return (
    <form className="add-rule" onSubmit={submit}>
      <h2 className="section-title">Add a rule</h2>
      <div className="add-rule-row">
        <Select aria-label="Rule list" value={file} onChange={(event) => setFile(event.target.value as RuleFile)}>
          <option value="style">Style</option>
          <option value="lessons">Lesson</option>
        </Select>
        <Input aria-label="Rule" value={text} placeholder="Never open with a question" onChange={(event) => setText(event.target.value)} />
        <Button type="submit" variant="primary" loading={add.isPending} disabled={!text.trim()}>
          Add
        </Button>
      </div>
      {add.error && <p className="error">{add.error.message}</p>}
    </form>
  );
}

/* ---------- accounts ---------- */

const STATUS: Record<AuthorStatus, { label: string; tone: ChipTone }> = {
  active: { label: "Reading", tone: "accent-soft" },
  candidate: { label: "Waiting for a slot", tone: "muted" },
  suggested: { label: "Suggested", tone: "muted" },
  out_of_band: { label: "Under 500 followers", tone: "attention" },
  unreadable: { label: "Unreadable", tone: "danger" },
};

/** The accounts the reply loop reads, what his replies to each did, and the loop's own switch. */
function Accounts() {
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
  const reading = data?.authors.filter((author) => author.status === "active") ?? [];
  const waiting = data?.authors.filter((author) => author.status !== "active") ?? [];
  const failure = add.error ?? change.error ?? authors.error;

  return (
    <section className="authors">
      {authors.isLoading && <SkeletonList />}
      {data && <LoopStatus loop={data.reply_loop} onChange={act} />}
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
          <h3 className="author-subtitle">Suggested</h3>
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
      <h3 className="author-subtitle">Never reply to</h3>
      <p className="quiet">Their posts never become candidates, are never quoted, and they are never suggested as accounts to watch.</p>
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
      <h3 className="author-subtitle">Searches</h3>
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
