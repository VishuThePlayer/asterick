import { useMutation, useQueryClient } from "@tanstack/react-query";
import { ArrowUpRight, Pencil, Send, Undo2 } from "lucide-react";
import { useState, type KeyboardEvent } from "react";

import { api, type Autopilot, type Draft, type XAuthor } from "../api";
import { ago } from "../format";
import { DraftCard, ReceiptIcon } from "../kit/affect/DraftCard";
import { Button } from "../ui/Button";
import { useToast } from "../ui/Toast";
import { clearEdit, useDraftText } from "./draftEdits";
import { isEpisodeUrl, isXStatus, MediaSuggestion } from "./DraftExtras";
import { draftMedia, MadeSource, madeLabel, MediaPicker, suggestionsOnly } from "./MadeExtras";
import { useAutopilot } from "./hooks";
import { Work } from "./ReplyItem";
import type { StoryGroup } from "./stories";
import { usePublish } from "./usePublish";
import { friendlyIds } from "../modelNames";

const MAX_CHARS = 280;

const clockTime = (iso: string) => new Date(iso).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
const slotTime = (iso: string) => new Date(iso).toLocaleString([], { weekday: "short", hour: "2-digit", minute: "2-digit" });

/** "techcrunch.com": where the story came from, or what kind of thing was made. */
function source(story: StoryGroup, draft: Draft): string {
  try {
    return draft.made ? madeLabel(draft.made) : isEpisodeUrl(story.url) ? "build in public" : story.url ? new URL(story.url).hostname.replace(/^www\./, "") : "";
  } catch {
    return "";
  }
}

const isTyping = (target: EventTarget | null) => target instanceof HTMLElement && (target.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName));
/** The count of characters is shown from here on. */
const COUNT_FROM = 240;

/** What happens to the draft next, in one line, from what the server says and the posts switch. */
function stateLine(draft: Draft, autopilot: Autopilot | undefined): { text: string; attention?: boolean } | null {
  const auto = draft.auto;
  if (draft.made?.kind === "remix") return { text: "Remix (beta): never posted by itself; the source is shown below." };
  if (draft.made?.kind === "thread") {
    const when = draft.made.not_before ? ` Best slot: ${slotTime(draft.made.not_before)}.` : "";
    return { text: `A thread: post it yourself on X.${when}` };
  }
  const posts = autopilot?.posts;
  if (!posts || !autopilot) return null;
  if (!posts.running) return { text: `Autopilot posts is ${posts.paused ? `paused: ${posts.paused}` : "off"}. Nothing goes out by itself.` };
  switch (auto?.state) {
    case "held":
      return { text: "Held. Autopilot will not touch this." };
    case "skipped":
      return { text: `Autopilot did not put this on X: ${friendlyIds(auto.why)}.`, attention: true };
    case "waiting": {
      const planned = draft.made?.not_before && new Date(draft.made.not_before).getTime() > Date.now() ? draft.made.not_before : null;
      const slot = planned ?? autopilot.posts_next_slot;
      return { text: slot ? `Goes out ${slotTime(slot)} unless you hold it.` : `Goes out after ${clockTime(auto.looks_at)} unless you hold it.` };
    }
    default:
      return null;
  }
}

/**
 * One old draft as the same card as a reply on Today (affectUI Email Draft, see `today/ReadyReply.tsx`): the record
 * line, the words in serif edited in place, the versions and tools, then where it stands and the decision. With
 * the card focused: Ctrl+Enter posts (or schedules when posting is not allowed), E edits.
 */
export function DraftItem({ story, me, onDiscard }: { story: StoryGroup; me: XAuthor; onDiscard: (draft: Draft) => void }) {
  const [picked, setPicked] = useState(0);
  const draft = story.drafts[Math.min(picked, story.drafts.length - 1)];
  if (!draft) return null;
  return (
    <li className="sg-card">
      <DraftCardItem key={draft.id} draft={draft} story={story} me={me} onDiscard={onDiscard} onPick={(id) => setPicked(Math.max(0, story.drafts.findIndex((one) => String(one.id) === id)))} />
    </li>
  );
}

function DraftCardItem({ draft, story, onDiscard, onPick }: { draft: Draft; story: StoryGroup; me: XAuthor; onDiscard: (draft: Draft) => void; onPick: (id: string) => void }) {
  const queryClient = useQueryClient();
  const toast = useToast();
  const autopilot = useAutopilot().data;
  const [text, setText] = useDraftText(draft);
  const [editing, setEditing] = useState(false);
  const quote = isXStatus(draft.story_url);
  const publish = usePublish(draft, text);
  const refresh = () => Promise.all([queryClient.invalidateQueries({ queryKey: ["drafts"] }), queryClient.invalidateQueries({ queryKey: ["autopilot"] })]);
  const fail = (error: Error) => toast.show({ message: error.message, tone: "error" });
  const hold = useMutation({ mutationFn: (held: boolean) => api.holdDraft(draft.id, held), onSuccess: refresh, onError: fail });
  const press = useMutation({
    mutationFn: (kind: "schedule" | "post") => (kind === "post" ? api.postDraft(draft.id, text) : api.scheduleDraft(draft.id, text)),
    onSuccess: (answer, kind) => {
      clearEdit(draft.id);
      const done = !("task" in answer);
      toast.show({
        message: kind === "post" ? (done ? "Posted. Asterick will find it on your profile." : "Posting on X…") : done ? "Scheduled on X." : "Scheduling on X…",
        duration: 6000,
      });
      void queryClient.invalidateQueries({ queryKey: ["autopilot-feed"] });
      return refresh();
    },
    onError: fail,
  });
  const auto = draft.auto;
  const held = auto?.state === "held";
  const line = stateLine(draft, autopilot);
  const made = draft.made ?? null;
  const thread = made?.kind === "thread";
  const length = [...text].length;
  const over = !thread && length > MAX_CHARS;
  const canPost = autopilot?.settings.posts.press === "post";
  const busy = press.isPending || publish.isPending;
  const expired = draft.expires_at !== null && new Date(draft.expires_at).getTime() < Date.now();
  const edited = text !== draft.text;
  const media = draftMedia(draft);
  const main: "post" | "schedule" | null = thread ? null : canPost ? "post" : "schedule";

  // An edited draft waits for him: autopilot would otherwise post the old text.
  const leaveEditor = (next: boolean) => {
    setEditing(next);
    if (!next && edited && !held) hold.mutate(true);
  };
  const onKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    if (event.key === "Enter" && (event.ctrlKey || event.metaKey)) {
      event.preventDefault();
      if (main && !over && !busy) {
        leaveEditor(false);
        press.mutate(main);
      }
      return;
    }
    if (event.ctrlKey || event.metaKey || event.altKey || isTyping(event.target)) return;
    if (event.key.toLowerCase() === "e") {
      event.preventDefault();
      setEditing(true);
    }
  };

  return (
    <DraftCard
      label={`Old draft: ${story.title ?? "story"}`}
      onKeyDown={onKeyDown}
      who={source(story, draft) || "Draft"}
      when={ago(draft.created_at)}
      due={expired ? <span className="attention-text">expired</span> : undefined}
      subject={quote && draft.target ? <p>{draft.target.text}</p> : story.title ? <p>{story.title}</p> : undefined}
      text={text}
      onText={setText}
      editing={editing}
      onEditing={leaveEditor}
      editLabel="Edit the draft"
      invalid={over}
      variants={story.drafts.length > 1 ? story.drafts.map((one, index) => ({ id: String(one.id), label: `Version ${index + 1}` })) : []}
      variant={String(draft.id)}
      onVariant={(id) => {
        leaveEditor(false);
        onPick(id);
      }}
      tools={
        <>
          <button type="button" className="draft-card__tool" aria-pressed={editing} aria-label="Edit" title="Edit (E)" disabled={busy} onMouseDown={(event) => event.preventDefault()} onClick={() => leaveEditor(!editing)}>
            <Pencil aria-hidden="true" />
          </button>
          {edited && (
            <button type="button" className="draft-card__tool" aria-label="Back to the draft as written" title="Back to the draft as written" onClick={() => setText(draft.text)}>
              <Undo2 aria-hidden="true" />
            </button>
          )}
          {story.url && !isEpisodeUrl(story.url) && (
            <a className="draft-card__tool" href={story.url} target="_blank" rel="noreferrer" aria-label="Open the story" title="Open the story">
              <ArrowUpRight aria-hidden="true" />
            </a>
          )}
        </>
      }
      hint={!thread && length >= COUNT_FROM ? `${length} of ${MAX_CHARS}` : editing ? "Esc is done" : edited ? "Edited by you" : undefined}
      hintOver={over}
      phase={press.isSuccess ? "done" : press.isPending ? "sending" : "draft"}
      receipt={
        <>
          <ReceiptIcon tone="ok" />
          <span className="draft-card__receipt-text">{press.variables === "post" ? "Posted. Asterick will find it on your profile." : "Scheduled on X."}</span>
        </>
      }
      state={line ? <span className={line.attention ? "attention-text" : "quiet"}>{line.text}</span> : undefined}
      buttons={
        <>
          <Button size="sm" variant="ghost" onClick={() => onDiscard(draft)}>
            Discard
          </Button>
          {auto?.state !== "skipped" && autopilot?.posts.running && !suggestionsOnly(made) && (
            <Button size="sm" variant="ghost" loading={hold.isPending} onClick={() => hold.mutate(!held)}>
              {held ? "Release" : "Hold"}
            </Button>
          )}
          <Button size="sm" variant="ghost" icon={ArrowUpRight} loading={publish.isPending} disabled={over || busy} onClick={() => publish.mutate(quote ? "quote" : "post")}>
            Open in X
          </Button>
          {!thread && (
            <Button size="sm" variant={main === "schedule" ? "primary" : "secondary"} loading={press.isPending && press.variables === "schedule"} disabled={over || busy} title={main === "schedule" ? "Ctrl+Enter" : undefined} onClick={() => press.mutate("schedule")}>
              {auto?.state === "skipped" ? "Schedule anyway" : "Schedule"}
            </Button>
          )}
          {main === "post" && (
            <Button size="sm" variant="primary" icon={Send} loading={press.isPending && press.variables === "post"} disabled={over || busy} title="Ctrl+Enter" onClick={() => press.mutate("post")}>
              Post
            </Button>
          )}
        </>
      }
      below={
        <>
          {publish.error && <p className="error">{publish.error.message}</p>}
          {media.length > 0 && !made && (
            <div className="sg-media">
              {media.map((one) => (
                <img key={one.url} src={one.url} alt="The picture it carries" loading="lazy" />
              ))}
            </div>
          )}
          {draft.media_query && draft.media_kind !== "file" && <MediaSuggestion kind={draft.media_kind} query={draft.media_query} />}
          {made && !thread && <MediaPicker draft={draft} made={made} />}
          {made && <MadeSource made={made} />}
          <Work trace={`draft:${draft.id}`} />
        </>
      }
    />
  );
}
