import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Check, ChevronRight, Pencil, RefreshCw, RotateCcw } from "lucide-react";
import { LayoutGroup, motion } from "motion/react";
import { useId, useRef, useState, type KeyboardEvent } from "react";

import { api, mediaUrl, type BipPosting, type BipStory, type BipVersion, type DraftAuto } from "../../api";
import { ago } from "../../format";
import { Accordion, type AccordionItem } from "../../kit/arc/Accordion";
import { motionTokens } from "../../kit/arc/motion-tokens";
import { ScoreRing } from "../../kit/arc/ScoreRing";
import { useWriterDown } from "../../shell/useModelDown";
import { Button } from "../../ui/Button";
import { Chip, type ChipTone } from "../../ui/Chip";
import { Fold } from "../../ui/Fold";
import { Textarea } from "../../ui/Field";
import { IconButton } from "../../ui/IconButton";
import { StatusDot, type Status } from "../../ui/Status";
import { useToast } from "../../ui/Toast";
import { useNow } from "../hooks";
import { WorkSteps } from "../ReplyItem";
import { KIND, liveDraft, modeChip, oldVersionsByRetry, rounds, slotTime, standing } from "./when";

const MAX_CHARS = 280;
const MIN_REASON_WORDS = 3;
/** The mark a project post has to reach. */
const BAR = 8.5;
const REASON_CHIPS = ["Nobody knows what this project is", "Too generic", "Wrong angle", "Doesn't sound like me", "Needs a number/proof", "Picture is wrong/unneeded"];

const wordCount = (text: string) => text.trim().split(/\s+/).filter(Boolean).length;

const isTyping = (target: EventTarget | null) => target instanceof HTMLElement && (target.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName));

/** The picture the post goes out with: the file its draft carries. A text-only post has none. */
function pictureOf(story: BipStory): { path: string; why: string } | null {
  const draft = liveDraft(story);
  if (draft?.media_kind !== "file" || !draft.media_query) return null;
  return { path: draft.media_query, why: story.media.find((file) => file.path === draft.media_query)?.why ?? "The picture this post carries" };
}

/** A small picture that opens full size. */
export function Thumb({ path, why, large = false }: { path: string; why: string; large?: boolean }) {
  return (
    <a className={large ? "bip-thumb bip-thumb-lg" : "bip-thumb"} href={mediaUrl(path)} target="_blank" rel="noreferrer" title={why}>
      <img src={mediaUrl(path)} alt={why} loading="lazy" />
    </a>
  );
}

/** The planner's words without its prompt's capitals: "none, because there are no PICTURES" reads "None, because there are no pictures". */
function calm(text: string): string {
  const quiet = text.replace(/\b[A-Z]{5,}\b/g, (word) => word.toLowerCase()).trim();
  return quiet.charAt(0).toUpperCase() + quiet.slice(1);
}

function verdictChip(version: BipVersion): { label: string; tone: ChipTone; title: string } {
  if (version.chosen_by === "you") return { label: "Your choice", tone: "accent", title: "You chose this version. It is the one in the draft." };
  if (version.verdict === "picked") return { label: "Editor's pick", tone: version.chosen_by ? "accent" : "accent-soft", title: "The strict editor picked this one." };
  if (version.verdict === "cleared") return { label: "Cleared", tone: "info", title: "Passed every check and the 8.5 bar. The editor preferred another, or has not read it." };
  // The mark is the usual reason, and the ring beside it shows a number with no scale: say the bar in words.
  if (version.score !== null && version.score < BAR) return { label: `Under the ${BAR} bar`, tone: "muted", title: `Marked ${version.score.toFixed(1)} of 10; a project post needs ${BAR} to go out on its own.` };
  return { label: "Did not pass", tone: "muted", title: "Broke a rule or was turned down by the editor." };
}

type Actions = { choose: (version: BipVersion) => void; save: (version: BipVersion, text: string) => void; rewrite: (version: BipVersion) => void };

type VersionProps = {
  version: BipVersion;
  number: number;
  locked: boolean;
  busy: number | null;
  editing: boolean;
  setEditing: (id: number | null) => void;
  onFocus: () => void;
  actions: Actions;
};

/** The edit box of one version. Ctrl+Enter saves, Escape cancels. */
function VersionEditor({ version, number, saving, onSave, onCancel }: { version: BipVersion; number: number; saving: boolean; onSave: (text: string) => void; onCancel: () => void }) {
  const [text, setText] = useState(version.text);
  const length = [...text].length;
  const over = length > MAX_CHARS;
  const ready = !over && text.trim().length > 0;
  return (
    <>
      <Textarea
        className="draft-edit"
        value={text}
        autoFocus
        aria-label={`Edit version ${number}`}
        invalid={over}
        onChange={(event) => setText(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === "Escape") {
            event.stopPropagation();
            onCancel();
          } else if (event.key === "Enter" && (event.ctrlKey || event.metaKey) && ready) {
            event.preventDefault();
            onSave(text);
          }
        }}
      />
      <div className="bip-actions">
        <span className={over ? "mono over" : "mono"}>
          {length}/{MAX_CHARS}
        </span>
        <Button size="sm" variant="ghost" onClick={onCancel}>
          Cancel
        </Button>
        <Button size="sm" variant="primary" icon={Check} loading={saving} disabled={!ready} onClick={() => onSave(text)}>
          Save
        </Button>
      </div>
    </>
  );
}

/** One version: how it tells the story, its mark against the bar, its words, and what he can do with it. Why it stood where it did is one "Notes" away. */
function VersionCard({ version, number, locked, busy, editing, setEditing, onFocus, actions }: VersionProps) {
  const chip = verdictChip(version);
  const length = [...version.text].length;
  const writerDown = useWriterDown("posts");
  const modelDown = writerDown !== null;
  const working = busy === version.id;
  const [notes, setNotes] = useState(false);
  const notesId = useId();
  const passed = version.verdict !== "failed" || version.chosen_by !== null;
  return (
    <li
      className="bip-version"
      data-chosen={version.chosen_by ? "true" : undefined}
      tabIndex={0}
      aria-label={`Version ${number}, ${version.format}, ${chip.label}${version.score === null ? "" : `, score ${version.score.toFixed(1)}`}`}
      onFocus={onFocus}
    >
      {/* One ring for the version in the draft; it glides to the next one chosen. */}
      {version.chosen_by && <motion.span layoutId="chosen" className="bip-chosen" transition={motionTokens.spring.morph} aria-hidden="true" />}
      <div className="bip-version-head">
        <kbd>{number}</kbd>
        <span className="bip-version-kind">
          <strong>{version.format || "post"}</strong>
          <span className="bip-verdict" data-passed={passed || undefined} title={chip.title}>
            {passed && <Check aria-hidden="true" />}
            {chip.label}
          </span>
          {version.edited && <span className="bip-verdict">edited</span>}
        </span>
        {version.score !== null && (
          <ScoreRing
            value={version.score}
            bar={BAR}
            label={`Version ${number} score`}
            title={`${version.score.toFixed(1)} of 10; a project post needs ${BAR}. ${version.scores ? Object.entries(version.scores).map(([name, value]) => `${name} ${value}`).join(", ") : ""}`}
          />
        )}
      </div>
      {editing ? (
        <VersionEditor version={version} number={number} saving={working} onSave={(text) => actions.save(version, text)} onCancel={() => setEditing(null)} />
      ) : (
        <p className="bip-version-text">{version.text}</p>
      )}
      {version.picture && (
        <div className="bip-picture">
          <Thumb path={version.picture} why={version.picture_why || "The picture this version goes out with"} />
          <p>Goes out with this picture</p>
        </div>
      )}
      {version.needs_picture && !version.picture && (
        <p className="attention-text" role="note">
          Needs a picture, and none was found
        </p>
      )}
      {!editing && (
        <div className="bip-actions">
          {version.chosen_by ? (
            <span className="bip-in-draft">
              <Check aria-hidden="true" /> In the draft
            </span>
          ) : (
            <Button size="sm" loading={working} disabled={locked || busy !== null} onClick={() => actions.choose(version)} title={version.verdict === "failed" ? "It did not pass, so it will be held: posting it is your call" : "Make this the draft"}>
              Use this one
            </Button>
          )}
          <IconButton size="sm" icon={Pencil} label="Edit" shortcut="E" disabled={locked || busy !== null} onClick={() => setEditing(version.id)} />
          <IconButton
            size="sm"
            icon={RefreshCw}
            label={writerDown ? `${writerDown}: nothing can be written` : "Have this angle written again"}
            shortcut={modelDown ? undefined : "R"}
            disabled={locked || busy !== null}
            aria-disabled={modelDown || undefined}
            onClick={() => !modelDown && actions.rewrite(version)}
          />
          {length >= 240 && (
            <span className={length > MAX_CHARS ? "mono over" : "mono"}>
              {length} of {MAX_CHARS}
            </span>
          )}
          <button type="button" className="fold-toggle bip-notes-toggle" aria-expanded={notes} aria-controls={notesId} onClick={() => setNotes(!notes)}>
            <ChevronRight aria-hidden="true" /> Notes
          </button>
        </div>
      )}
      {/* Why it was written this way and how it was marked: the writer's side, one click away. */}
      <Fold open={notes && !editing} id={notesId}>
        <div className="bip-notes">
          {version.angle && <p className="bip-prose">{version.angle}</p>}
          {version.reason && (
            <p className="bip-reason" data-tone={version.verdict === "failed" ? "out" : undefined}>
              {version.reason}
            </p>
          )}
          <p className="bip-prose muted">
            {version.needs_picture ? "Needs a picture" : "Text only, no picture"}
            {version.picture_why && `: ${version.picture_why}`} · {length} of {MAX_CHARS} characters
          </p>
          {version.why && <p className="bip-prose">{version.why}</p>}
          {version.written !== version.text && (
            <>
              <h4 className="bip-label">As first written</h4>
              <p className="bip-prose">{version.written}</p>
            </>
          )}
        </div>
      </Fold>
    </li>
  );
}

/** Why retry? The reason goes to the writer as the top-priority instruction. Ctrl+Enter sends it, Escape cancels. */
function RetryBox({ pending, onSend, onCancel }: { pending: boolean; onSend: (reason: string) => void; onCancel: () => void }) {
  const [text, setText] = useState("");
  const ready = wordCount(text) >= MIN_REASON_WORDS;
  const toggle = (chip: string) =>
    setText((now) => (now.includes(chip) ? now.replace(chip, "").replace(/^[\s.]+|[\s.]+$/g, "").replace(/\.\s*\./g, ".") : now.trim() ? `${now.trim().replace(/\.$/, "")}. ${chip}` : chip));
  return (
    <section className="bip-retry" aria-label="Retry this story">
      <label className="bip-label" htmlFor="retry-reason">
        Why retry? What should be better?
      </label>
      <div className="bip-retry-chips">
        {REASON_CHIPS.map((chip) => (
          <button key={chip} type="button" aria-pressed={text.includes(chip)} onClick={() => toggle(chip)}>
            <Chip tone={text.includes(chip) ? "accent" : "outline"}>{chip}</Chip>
          </button>
        ))}
      </div>
      <Textarea
        id="retry-reason"
        value={text}
        autoFocus
        aria-label="Why retry? What should be better?"
        onChange={(event) => setText(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === "Escape") {
            event.stopPropagation();
            onCancel();
          } else if (event.key === "Enter" && (event.ctrlKey || event.metaKey) && ready && !pending) {
            event.preventDefault();
            onSend(text.trim());
          }
        }}
      />
      <div className="bip-actions">
        <span className="bip-hint">{ready ? "Ctrl+Enter to send, Esc to cancel" : `Say it in at least ${MIN_REASON_WORDS} words`}</span>
        <Button size="sm" variant="ghost" onClick={onCancel}>
          Cancel
        </Button>
        <Button size="sm" variant="primary" icon={RotateCcw} loading={pending} disabled={!ready} onClick={() => onSend(text.trim())}>
          Rewrite with this note
        </Button>
      </div>
    </section>
  );
}

type Props = { story: BipStory; auto: DraftAuto | undefined; posting: BipPosting; open?: boolean };

/** One story: its status and when it posts, the thinking behind it, and every version side by side. */
export function StoryCard({ story, auto, posting, open = true }: Props) {
  const queryClient = useQueryClient();
  const toast = useToast();
  const now = useNow(30_000);
  const card = useRef<HTMLElement>(null);
  const [editing, setEditing] = useState<number | null>(null);
  const [focused, setFocused] = useState<number | null>(null);
  const [busy, setBusy] = useState<number | null>(null);
  const [retrying, setRetrying] = useState(false);
  const writerDown = useWriterDown("posts");
  const modelDown = writerDown !== null;
  const draft = liveDraft(story);
  const stand = standing(story, draft, auto, posting, now);
  const { latest, earlier } = rounds(story);
  const picture = pictureOf(story);
  /** No version chosen and not rejected: the plan step is what he asked to see, so it starts open. */
  const undecided = !latest.some((version) => version.chosen_by) && stand.label !== "Rejected by you";
  const locked = stand.label === "Posted" || stand.label === "Scheduled";
  const label = KIND[story.kind] ?? story.kind;
  const intro = modeChip(story);
  const lastRetry = story.retries[story.retries.length - 1];
  const rewriting = lastRetry !== undefined && lastRetry.finished_at === null;
  const canRetry = story.story_id !== null && story.retry_blocked === null && stand.label !== "Posted" && !rewriting;
  const stillOnX = lastRetry?.held_for_x && story.scheduled_on_x ? story.scheduled_on_x : null;

  const refresh = () =>
    Promise.all([
      queryClient.invalidateQueries({ queryKey: ["build-in-public"] }),
      queryClient.invalidateQueries({ queryKey: ["drafts"] }),
      queryClient.invalidateQueries({ queryKey: ["autopilot"] }),
    ]);
  const fail = (error: Error) => toast.show({ message: error.message, tone: "error" });
  const settle = () => {
    setBusy(null);
    return refresh();
  };

  const choose = useMutation({
    mutationFn: (version: BipVersion) => api.chooseVersion(version.id),
    onMutate: (version) => setBusy(version.id),
    onSuccess: (done) => toast.show({ message: done.held ? "It is the draft now, and held: it did not pass, so posting it is your call." : "It is the draft now. The rest before posting starts again.", duration: 6000 }),
    onError: fail,
    onSettled: settle,
  });
  const save = useMutation({
    mutationFn: ({ version, text }: { version: BipVersion; text: string }) => api.editVersion(version.id, text.trim()),
    onMutate: ({ version }) => setBusy(version.id),
    onSuccess: (_, { version }) => {
      setEditing(null);
      toast.show({ message: version.chosen_by ? "Saved. The draft has your words and is held until you release it." : "Saved.", duration: 5000 });
    },
    onError: fail,
    onSettled: settle,
  });
  const rewrite = useMutation({
    mutationFn: (version: BipVersion) => api.rewriteVersion(version.id),
    onMutate: (version) => setBusy(version.id),
    onSuccess: (answer) => toast.show({ message: "task" in answer ? "Still writing. The new version shows here when it is done." : "Written again and checked.", duration: 5000 }),
    onError: fail,
    onSettled: settle,
  });
  const retry = useMutation({
    mutationFn: (reason: string) => api.retryStory(story.story_id ?? 0, reason),
    onSuccess: () => {
      setRetrying(false);
      toast.show({ message: "Rewriting with your note. The new plan and versions show here when they are done.", duration: 6000 });
    },
    onError: fail,
    onSettled: refresh,
  });
  const cancelled = useMutation({
    mutationFn: (log: number) => api.autopilotCancelled(log),
    onSuccess: () => {
      toast.show({ message: "Noted. Release the new draft when you are ready.", duration: 5000 });
      void queryClient.invalidateQueries({ queryKey: ["autopilot-feed"] });
      return refresh();
    },
    onError: fail,
  });
  const hold = useMutation({ mutationFn: (held: boolean) => api.holdDraft(draft?.id ?? 0, held), onSuccess: refresh, onError: fail });
  const press = useMutation({
    mutationFn: (kind: "schedule" | "post") => (kind === "post" ? api.postDraft(draft?.id ?? 0) : api.scheduleDraft(draft?.id ?? 0)),
    onSuccess: (answer, kind) => {
      const done = !("task" in answer);
      toast.show({ message: kind === "post" ? (done ? "Posted." : "Posting on X…") : done ? "Approved and scheduled on X." : "Scheduling on X…", duration: 6000 });
      void queryClient.invalidateQueries({ queryKey: ["autopilot-feed"] });
      return refresh();
    },
    onError: fail,
  });
  const reject = useMutation({
    mutationFn: () => api.rejectStory(story.story_id ?? 0),
    onSuccess: () => {
      toast.show({ message: "Story rejected. Nothing of it will post.", duration: 5000 });
      return refresh();
    },
    onError: fail,
  });
  const actions: Actions = { choose: choose.mutate, save: (version, text) => save.mutate({ version, text }), rewrite: rewrite.mutate };
  const canAct = stand.open && draft !== null && draft.status === "proposed";
  const pressing = press.isPending || hold.isPending || reject.isPending;

  /** 1 to 3 choose a version, E edits, R writes again, T retries the story with a reason, H holds or releases, S approves and schedules; arrows move between versions. */
  const onKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    if (event.ctrlKey || event.metaKey || event.altKey || isTyping(event.target)) return;
    const key = event.key.toLowerCase();
    const cards = [...(card.current?.querySelectorAll<HTMLElement>(".bip-versions-now > .bip-version") ?? [])];
    if (event.key === "ArrowRight" || event.key === "ArrowLeft") {
      const at = cards.findIndex((one) => one === document.activeElement || one.contains(document.activeElement));
      if (at < 0) return;
      event.preventDefault();
      cards[(at + (event.key === "ArrowRight" ? 1 : -1) + cards.length) % cards.length]?.focus();
      return;
    }
    const target = latest.find((version) => version.id === focused) ?? latest.find((version) => version.chosen_by) ?? latest[0];
    const numbered = /^[1-9]$/.test(key) ? latest[Number(key) - 1] : undefined;
    if (numbered) {
      event.preventDefault();
      cards[Number(key) - 1]?.focus();
      if (!numbered.chosen_by && !locked && busy === null) choose.mutate(numbered);
    } else if (key === "e" && target && !locked) {
      event.preventDefault();
      setEditing(target.id);
    } else if (key === "r" && target && !locked && busy === null && !modelDown) {
      event.preventDefault();
      rewrite.mutate(target);
    } else if (key === "t" && canRetry && !modelDown) {
      event.preventDefault();
      setRetrying(true);
    } else if (key === "h" && canAct && !pressing) {
      event.preventDefault();
      hold.mutate(!stand.held);
    } else if (key === "s" && canAct && !pressing) {
      event.preventDefault();
      press.mutate("schedule");
    }
  };

  const planList = (plan: { changed: string; why_care: string; number: string; picture?: string; intro?: string }, withPicture: boolean) => (
    <dl className="bip-plan-list">
      <div>
        <dt>About</dt>
        <dd>{plan.changed || "–"}</dd>
      </div>
      <div>
        <dt>The tension</dt>
        <dd>{plan.why_care || "–"}</dd>
      </div>
      <div>
        <dt>The one fact</dt>
        <dd>{plan.number || "–"}</dd>
      </div>
      {plan.intro ? (
        <div>
          <dt>Context</dt>
          <dd>{plan.intro}</dd>
        </div>
      ) : null}
      {withPicture && (
        <div>
          <dt>Picture</dt>
          <dd>{plan.picture ? calm(plan.picture) : "–"}</dd>
        </div>
      )}
    </dl>
  );

  /** Everything behind the versions, in the order it happened: the plan, each retry, the editor, what was cut, the facts, the steps. */
  const behind: AccordionItem[] = [
    ...(story.plan || picture
      ? [
          {
            id: "plan",
            title: `The plan: what it is about, the tension, the one fact${picture ? ", the picture" : ""}`,
            defaultOpen: undecided,
            content: (
              <section className="bip-plan" aria-label="The thinking before writing">
                {story.plan && planList(story.plan, true)}
                {picture && <Thumb path={picture.path} why={picture.why} large />}
              </section>
            ),
          },
        ]
      : []),
    ...story.retries.map((one) => ({
      id: `retry-${one.id}`,
      title: (
        <>
          Retry {one.round}: <q>{one.reason}</q>
          {one.finished_at === null ? " (writing…)" : one.note ? ` (${one.note})` : ""}
        </>
      ),
      content: (
        <>
          {one.plan && planList(one.plan, false)}
          <ul className="bip-list">
            {story.versions
              .filter((version) => version.retry === one.round)
              .map((version) => (
                <li key={version.id}>{version.text}</li>
              ))}
          </ul>
        </>
      ),
    })),
    ...story.verdicts.map((verdict) => ({
      id: `verdict-${verdict.created_at}`,
      title: `Strict editor: ${verdict.outcome === "picked" ? "let one through" : "turned them all down"}`,
      content: (
        <>
          {verdict.reasoning && <p className="bip-prose">{verdict.reasoning}</p>}
          {verdict.detail && <p className="bip-prose muted">{verdict.outcome === "picked" ? `Edits asked for: ${verdict.detail}` : `Why each failed: ${verdict.detail}`}</p>}
        </>
      ),
    })),
    ...oldVersionsByRetry(earlier).map((group) => ({
      id: `old-${group.retry}`,
      title: `${group.retry === 0 ? (story.retries.length > 0 ? "Before any retry" : "Earlier round") : `Retry ${group.retry}, earlier round`}: versions that did not make it`,
      meta: group.versions.length,
      content: (
        <ul className="bip-versions">
          {group.versions.map((version) => (
            <li key={version.id} className="bip-version bip-version-old">
              <div className="bip-version-head">
                <span className="bip-version-kind">
                  <strong>{version.format || "post"}</strong>
                </span>
                {version.score !== null && <ScoreRing value={version.score} bar={BAR} label="Score" />}
              </div>
              <p className="bip-version-text">{version.text}</p>
              {version.reason && (
                <p className="bip-reason" data-tone="out">
                  {version.reason}
                </p>
              )}
              {!locked && (
                <div className="bip-actions">
                  <Button size="sm" variant="ghost" disabled={busy !== null} onClick={() => choose.mutate(version)}>
                    Use this one
                  </Button>
                </div>
              )}
            </li>
          ))}
        </ul>
      ),
    })),
    ...(story.thinking ? [{ id: "thinking", title: "Why this story, and what was cut", content: <p className="bip-prose">{story.thinking}</p> }] : []),
    ...(story.facts.length > 0
      ? [
          {
            id: "facts",
            title: "The facts it may use",
            meta: story.facts.length,
            content: (
              <ul className="bip-list">
                {story.facts.map((fact) => (
                  <li key={fact}>{fact}</li>
                ))}
              </ul>
            ),
          },
        ]
      : []),
    ...(story.story_id !== null ? [{ id: "work", title: "How this was made", content: (isOpen: boolean) => <WorkSteps trace={`story:${story.story_id}`} enabled={isOpen} /> }] : []),
  ];
  const mark: Status = stand.label === "Posted" ? "done" : stand.label === "Will post" ? "running" : stand.label === "Scheduled" || stand.label === "Approved" ? "queued" : stand.attention || stand.tone === "attention" ? "needs-you" : "stopped";

  return (
    <article ref={card} className="bip-story" tabIndex={0} aria-label={`${story.title}: ${stand.label}`} onKeyDown={onKeyDown}>
      <header className="bip-story-head">
        <h4 className="bip-story-title">{story.skipped ? `${label}: nothing to post` : story.title}</h4>
        {intro && (
          <Chip tone="outline" title={intro.title}>
            {intro.label}
          </Chip>
        )}
        <span className="mono">{[story.project, label, ago(story.created_at, now)].filter(Boolean).join(" · ")}</span>
      </header>

      <div className="bip-when" data-tone={stand.attention ? "attention" : undefined} role="status">
        <span className="bip-when-line" title={stand.label}>
          <StatusDot status={mark} />
          {stand.line}
        </span>
        <span className="bip-when-actions">
          {canRetry && !retrying && (
            <Button
              size="sm"
              variant="ghost"
              icon={RotateCcw}
              aria-disabled={modelDown || undefined}
              onClick={() => !modelDown && setRetrying(true)}
              title={writerDown ? `${writerDown}: nothing can be written` : "Say why, and have it planned and written again (T)"}
            >
              Retry
            </Button>
          )}
          {stand.open && draft && (
            <>
              <Button size="sm" variant="ghost" loading={reject.isPending} disabled={pressing} onClick={() => reject.mutate()}>
                Reject story
              </Button>
              {draft.status === "proposed" && (
                <Button size="sm" loading={hold.isPending} disabled={pressing} onClick={() => hold.mutate(!stand.held)}>
                  {stand.held ? "Release" : "Hold"}
                </Button>
              )}
              {posting.can_post_now && (
                <Button size="sm" loading={press.isPending && press.variables === "post"} disabled={pressing} onClick={() => press.mutate("post")}>
                  Post now
                </Button>
              )}
              <Button size="sm" variant="primary" loading={press.isPending && press.variables === "schedule"} disabled={pressing} onClick={() => press.mutate("schedule")} title="Approves this text and schedules it on X at the next free slot">
                Approve and schedule
              </Button>
            </>
          )}
        </span>
      </div>

      {rewriting && (
        <p className="bip-when" role="status">
          <RefreshCw className="spin" aria-hidden="true" /> Rewriting with your note…
        </p>
      )}
      {stillOnX && (
        <div className="bip-when" data-tone="attention" role="status">
          <span className="bip-when-line">
            The old one is still scheduled on X for {stillOnX.scheduled_for ? slotTime(stillOnX.scheduled_for) : "its time"}. Cancel it in X's scheduled posts, then release this one.
          </span>
          <Button size="sm" loading={cancelled.isPending} onClick={() => cancelled.mutate(stillOnX.log_id)}>
            I cancelled it
          </Button>
        </div>
      )}
      {retrying && <RetryBox pending={retry.isPending} onSend={(reason) => retry.mutate(reason)} onCancel={() => setRetrying(false)} />}

      {open && (
        <>
          {latest.length > 0 ? (
            <LayoutGroup id={`story-${story.key}`}>
              <ul className="bip-versions bip-versions-now" aria-label="Versions, side by side">
                {latest.map((version, index) => (
                  <VersionCard
                    key={version.id}
                    version={version}
                    number={index + 1}
                    locked={locked}
                    busy={busy}
                    editing={editing === version.id}
                    setEditing={setEditing}
                    onFocus={() => setFocused(version.id)}
                    actions={actions}
                  />
                ))}
              </ul>
            </LayoutGroup>
          ) : (
            draft && <p className="bip-version-text bip-legacy">{draft.text}</p>
          )}
          {behind.length > 0 && <Accordion className="bip-behind" label="Behind this story" items={behind} />}
        </>
      )}
    </article>
  );
}
