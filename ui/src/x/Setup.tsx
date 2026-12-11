import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Pin, PinOff, Plus, X } from "lucide-react";
import { useState, type FormEvent } from "react";
import { useLocation, useNavigate } from "react-router";

import { api, type Author, type AuthorStatus, type LedgerRow, type ReplyLoop, type Rule, type RuleFile, type RuleStatus } from "../api";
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
import { useAuthors, useRules } from "./hooks";
import { becauseText, RuleRow } from "./RuleRow";

type Segment = "learned" | "accounts";

/** What it has learned about his writing, and the accounts the reply loop reads. `#accounts` opens the second. */
export function Setup() {
  const { hash } = useLocation();
  const navigate = useNavigate();
  const segment: Segment = hash === "#accounts" ? "accounts" : "learned";

  return (
    <ScrollPage>
      <SegmentedControl
        label="Setup"
        value={segment}
        onChange={(next) => void navigate({ hash: next === "accounts" ? "accounts" : "" }, { replace: true })}
        options={[
          { value: "learned", label: "What it learned" },
          { value: "accounts", label: "Accounts" },
        ]}
      />
      {segment === "learned" ? <Learned /> : <Accounts />}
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

const ruleText = (rules: Map<number, Rule>, id: number | null) => (id === null ? null : (rules.get(id)?.text ?? null));

/** One ledger line in words: what changed, who changed it, and why when the rule says. */
function describe(row: LedgerRow, rules: Map<number, Rule>): { title: string; detail?: string } {
  const text = row.after ?? row.before ?? ruleText(rules, row.rule_id) ?? "a rule that is gone";
  const ruleOnly = ruleText(rules, row.rule_id) ?? text;
  if (row.outcome === "refused") return { title: `Tried to ${row.op === "add" ? "add" : "change"} "${text}" and was stopped`, detail: row.reason ?? undefined };
  if (row.actor === "user") {
    if (row.op === "add") return { title: `You added "${text}"` };
    if (row.op === "update") return { title: `You rewrote "${row.before ?? ""}" as "${row.after ?? ""}"` };
    if (row.op === "delete") return { title: `You deleted "${text}"` };
    if (row.op === "status") {
      const verb = row.after === "active" ? (row.before === "candidate" ? "kept" : "turned on") : row.before === "candidate" ? "dismissed" : "turned off";
      return { title: `You ${verb} "${ruleOnly}"` };
    }
  }
  switch (row.op) {
    case "add":
      return { title: `Learned "${text}"`, detail: row.actor === "derive" ? "from your own posts" : "from your decisions on drafts" };
    case "update":
      return { title: `Reworded a rule as "${text}"`, detail: "from your decisions on drafts" };
    case "support":
      return { title: `Another decision backed "${ruleOnly}"` };
    case "contradict":
      return { title: `A decision went against "${ruleOnly}"` };
    case "archive":
      return { title: `Dropped "${ruleOnly}"`, detail: "nothing backed it any more" };
    case "voice profile":
      return { title: "Measured how you write" };
    case "voice profile live":
      return { title: "Drafts now follow the measured voice", detail: "it beat the old prompts on a test" };
    case "house rule live":
      return { title: `Now checked on every draft: "${ruleOnly}"` };
    default:
      return { title: `${row.op}: ${text}` };
  }
}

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
            const { title, detail } = describe(row, byId);
            const rule = row.rule_id === null ? undefined : byId.get(row.rule_id);
            const because = row.op === "add" ? rule && becauseText(rule) : null;
            const scope = rule?.scope_kind ? `for ${KIND_WORD[rule.scope_kind] ?? rule.scope_kind}` : null;
            return (
              <li key={row.id} className={row.outcome === "refused" ? "rule refused" : "rule"}>
                <div className="rule-main">
                  <span>{title}</span>
                  {row.op === "voice profile" && row.after && <Voice text={row.after} />}
                  <span className="mono">
                    {relativeTime(row.at)}
                    {scope && ` · ${scope}`}
                    {detail && ` · ${detail}`}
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
