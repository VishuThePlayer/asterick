import { useMutation, useQueryClient } from "@tanstack/react-query";
import { ArrowUpRight } from "lucide-react";
import { useState } from "react";

import { api, type Autopilot, type Draft, type XAuthor } from "../api";
import { ago } from "../format";
import { Button } from "../ui/Button";
import { useToast } from "../ui/Toast";
import { DraftEditor } from "./DraftEditor";
import { clearEdit, useDraftText } from "./draftEdits";
import { isEpisodeUrl, isXStatus, MediaSuggestion } from "./DraftExtras";
import { draftMedia, MadeSource, madeLabel, MediaPicker, suggestionsOnly, ThreadParts } from "./MadeExtras";
import { useAutopilot } from "./hooks";
import { Work } from "./ReplyItem";
import type { StoryGroup } from "./stories";
import { usePublish } from "./usePublish";
import { asQuoted, draftPost, XPostCard } from "./XPostCard";

const MAX_CHARS = 280;

const clockTime = (iso: string) => new Date(iso).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
const slotTime = (iso: string) => new Date(iso).toLocaleString([], { weekday: "short", hour: "2-digit", minute: "2-digit" });

/** "techcrunch.com · 2 h ago": where the story came from. */
function storyLine(story: StoryGroup, draft: Draft): string {
  let host = "";
  try {
    host = draft.made ? madeLabel(draft.made) : isEpisodeUrl(story.url) ? "build in public" : story.url ? new URL(story.url).hostname.replace(/^www\./, "") : "";
  } catch {
    host = "";
  }
  return [story.title ?? "story", host, ago(draft.created_at)].filter(Boolean).join(" · ");
}

/** What happens to the draft next, in one line, from what the server says and the posts switch. */
function stateLine(draft: Draft, autopilot: Autopilot | undefined): { text: string; attention?: boolean } | null {
  const auto = draft.auto;
  if (draft.made?.kind === "remix") return { text: "Remix (beta): Suggestions only. Autopilot never posts it; the source is shown below." };
  if (draft.made?.kind === "thread") {
    const when = draft.made.not_before ? ` Best slot: ${slotTime(draft.made.not_before)}.` : "";
    return { text: `A thread: post it yourself on X.${when}` };
  }
  const posts = autopilot?.posts;
  if (!posts || !autopilot) return null;
  if (!posts.running) return { text: `Autopilot posts is ${posts.paused ? `paused: ${posts.paused}` : "off"}. Nothing goes out by itself.` };
  const verb = autopilot.settings.posts.press === "post" ? "Posts" : "Schedules";
  switch (auto?.state) {
    case "held":
      return { text: "Held. Autopilot will not touch this." };
    case "skipped":
      return { text: `Autopilot did not put this on X: ${auto.why}.`, attention: true };
    case "waiting": {
      const planned = draft.made?.not_before && new Date(draft.made.not_before).getTime() > Date.now() ? ` Planned for ${slotTime(draft.made.not_before)}.` : "";
      const next = planned || (autopilot.posts_next_slot ? ` Next free slot on X: ${slotTime(autopilot.posts_next_slot)}.` : "");
      return { text: `${verb} itself after ${clockTime(auto.looks_at)}, if it clears the checks.${next}` };
    }
    default:
      return null;
  }
}

/** One of his posts waiting to go out: the best version as X will show it, and what will happen to it. */
export function DraftItem({ story, me, onDiscard }: { story: StoryGroup; me: XAuthor; onDiscard: (draft: Draft) => void }) {
  const [best, ...others] = story.drafts;
  if (!best) return null;
  return <DraftCardItem key={best.id} draft={best} others={others} story={story} me={me} onDiscard={onDiscard} />;
}

function DraftCardItem({ draft, others, story, me, onDiscard }: { draft: Draft; others: Draft[]; story: StoryGroup; me: XAuthor; onDiscard: (draft: Draft) => void }) {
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
  const card = { ...draftPost(me, text, quote && draft.target ? asQuoted(draft.target) : null), media: draftMedia(draft) };

  return (
    <li className="sg-item">
      <div className="sg-head">
        <span className="mono truncate">{storyLine(story, draft)}</span>
        {story.url && !isEpisodeUrl(story.url) && (
          <a className="link" href={story.url} target="_blank" rel="noreferrer" aria-label="Open the story">
            <ArrowUpRight aria-hidden="true" />
          </a>
        )}
      </div>
      {thread ? (
        <ThreadParts text={text} card={(part) => draftPost(me, part)} />
      ) : (
        <XPostCard post={card} draft>
          {draft.media_query && draft.media_kind !== "file" && <MediaSuggestion kind={draft.media_kind} query={draft.media_query} />}
        </XPostCard>
      )}
      {made && !thread && <MediaPicker draft={draft} made={made} />}
      {made && <MadeSource made={made} />}
      {editing && (
        <DraftEditor
          initial={text}
          onSave={(next) => {
            setText(next);
            setEditing(false);
            // An edited draft waits for him: autopilot would otherwise post the old text.
            if (next !== draft.text && !held) hold.mutate(true);
          }}
          onCancel={() => setEditing(false)}
        />
      )}
      <div className="sg-state" data-tone={line?.attention ? "attention" : undefined}>
        {line && <span>{line.text}</span>}
        {!thread && (
          <span className={over ? "mono over" : "mono"}>
            {length}/{MAX_CHARS}
          </span>
        )}
      </div>
      <div className="sg-option-foot">
        {auto?.state !== "skipped" && autopilot?.posts.running && !suggestionsOnly(made) && (
          <Button size="sm" loading={hold.isPending} onClick={() => hold.mutate(!held)}>
            {held ? "Release" : "Hold"}
          </Button>
        )}
        <Button size="sm" variant="ghost" onClick={() => setEditing(true)} disabled={editing}>
          Edit
        </Button>
        {canPost && !thread && (
          <Button size="sm" variant="primary" loading={press.isPending && press.variables === "post"} disabled={over || busy} onClick={() => press.mutate("post")}>
            Post now
          </Button>
        )}
        {!thread && (
          <Button size="sm" variant={canPost ? "secondary" : "primary"} loading={press.isPending && press.variables === "schedule"} disabled={over || busy} onClick={() => press.mutate("schedule")}>
            {auto?.state === "skipped" ? "Schedule anyway" : "Schedule now"}
          </Button>
        )}
        <Button size="sm" variant="ghost" icon={ArrowUpRight} loading={publish.isPending} disabled={over || busy} onClick={() => publish.mutate(quote ? "quote" : "post")}>
          Open in X
        </Button>
        <Button size="sm" variant="ghost" onClick={() => onDiscard(draft)}>
          Dismiss
        </Button>
      </div>
      {publish.error && <p className="error">{publish.error.message}</p>}
      {others.length > 0 && (
        <details className="sg-work">
          <summary className="mono">{others.length === 1 ? "1 more version" : `${others.length} more versions`}</summary>
          <ul className="sg-options">
            {others.map((other) => (
              <li key={other.id} className="sg-option">
                <p className="sg-option-text">{other.text}</p>
              </li>
            ))}
          </ul>
        </details>
      )}
      <Work trace={`draft:${draft.id}`} />
    </li>
  );
}
