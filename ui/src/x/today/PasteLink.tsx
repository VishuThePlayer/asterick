import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowUpRight, Link2, Pencil, Undo2, X } from "lucide-react";
import { useCallback, useEffect, useId, useRef, useState, type FormEvent } from "react";

import { api, type ReplySuggestions, type Task, type XPost } from "../../api";
import { count } from "../../format";
import { DraftCard } from "../../kit/affect/DraftCard";
import { ActionButton } from "../../kit/arc/ActionButton";
import "../../kit/transitions/transitions.css";
import { isOpen } from "../../shell/tasks";
import { useWriterDown } from "../../shell/useModelDown";
import { buttonClass } from "../../ui/Button";
import { useToast } from "../../ui/Toast";
import { Blindness, KIND_LABEL, TaskLine } from "../ReplyItem";
import { UNDO_WINDOW_MS, useDeferredDiscard } from "../useDeferredDiscard";
import { XPostCard } from "../XPostCard";

/** A link to one post: x.com or twitter.com, any path that ends in /status/<digits>. */
const POST_LINK = /^https?:\/\/(?:[a-z]+\.)?(?:x|twitter)\.com\/.+\/status(?:es)?\/\d+/i;
/** transitions.dev's error state: the field shakes for 280 ms and the message stays until he types again. */
const SHAKE_MS = 280;

/** Any post by its link: one field with its button inside, and the options for the last few links pasted. */
export function PasteLink() {
  const [url, setUrl] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [shaking, setShaking] = useState(false);
  const form = useRef<HTMLFormElement>(null);
  const message = useId();
  const queryClient = useQueryClient();
  // The last few links with their options, kept on the server: a link pasted before lunch still shows them.
  const links = useQuery({ queryKey: ["suggested-links"], queryFn: api.suggestedLinks });
  const suggest = useMutation({ mutationFn: (link: string) => api.suggestReplies(link) });
  const link = url.trim();
  // A card's ✕ hides it at once and removes it on the server after the undo window.
  const toast = useToast();
  const commit = useCallback(
    (id: number) => {
      void api.dismissLinkTask(id).finally(() => queryClient.invalidateQueries({ queryKey: ["suggested-links"] }));
    },
    [queryClient],
  );
  const { heldIds, discard, undo } = useDeferredDiscard<number>(commit);
  useEffect(() => {
    if (heldIds.length === 0) return;
    const id = toast.show({ message: "Link removed", action: { label: "Undo", icon: Undo2, onClick: undo }, duration: UNDO_WINDOW_MS, pauseOnHover: false });
    return () => toast.dismiss(id);
  }, [heldIds, toast, undo]);
  const writerDown = useWriterDown("replies");
  const modelDown = writerDown !== null;

  useEffect(() => {
    if (!shaking) return;
    const timer = window.setTimeout(() => setShaking(false), SHAKE_MS);
    return () => window.clearTimeout(timer);
  }, [shaking]);

  const refuse = (why: string) => {
    setError(why);
    setShaking(true);
  };
  const run = async () => {
    if (!POST_LINK.test(link)) throw new Error("That is not a link to a post. It looks like https://x.com/name/status/123…");
    await suggest.mutateAsync(link);
    setUrl("");
    await queryClient.invalidateQueries({ queryKey: ["suggested-links"] });
  };
  // Enter in the field presses the button, so the button shows the work either way.
  const submit = (event: FormEvent) => {
    event.preventDefault();
    form.current?.querySelector<HTMLButtonElement>("button")?.click();
  };

  return (
    <div className="x-sub" aria-label="Reply to any post">
      <h3 className="x-sub-title">
        Reply under any post
        <span className="x-sub-note">paste its link from X</span>
      </h3>
      <form ref={form} className={shaking ? "paste-link t-input is-shaking" : "paste-link t-input"} data-error={error ? "" : undefined} noValidate onSubmit={submit}>
        <Link2 aria-hidden="true" />
        <input
          className="paste-link-input"
          type="url"
          inputMode="url"
          autoComplete="off"
          spellCheck={false}
          value={url}
          aria-label="Post link"
          aria-invalid={error ? true : undefined}
          aria-describedby={error ? message : undefined}
          placeholder="https://x.com/someone/status/…"
          onChange={(event) => {
            setUrl(event.target.value);
            setError(null);
          }}
        />
        <ActionButton
          size="sm"
          variant={link ? "primary" : "ghost"}
          disabled={!link}
          aria-disabled={modelDown || undefined}
          title={writerDown ? `${writerDown}: nothing can be written` : undefined}
          label="Suggest replies"
          pendingLabel="Reading the post"
          successLabel="Options below"
          onAction={run}
          onActionError={(failure) => refuse(failure instanceof Error ? failure.message : "That did not work.")}
        />
      </form>
      <p id={message} className={error ? "paste-link-error t-error-msg is-shown" : "paste-link-error t-error-msg"} role="alert">
        {error}
      </p>
      {links.error && <p className="error">{links.error.message}</p>}
      {(links.data ?? [])
        .filter((task) => !heldIds.includes(task.id))
        .map((task) => (
          <LinkResult key={task.id} task={task} onDismiss={() => discard([task.id])} />
        ))}
    </div>
  );
}

/** A pasted post as the card draws it, from what the reply writer was shown. */
function linkedPost(result: ReplySuggestions): XPost {
  const { post } = result;
  return {
    handle: post.handle,
    name: null,
    avatar_url: null,
    verified: null,
    id: post.id,
    posted_at: null,
    text: post.text,
    media: [],
    quoted: null,
    counts: { replies: post.replies, reposts: null, likes: null, views: post.views },
    captured_at: null,
  };
}

/** One pasted link: while it works its stage, when it fails why, when it is done the post and its options. */
function LinkResult({ task, onDismiss }: { task: Task<ReplySuggestions>; onDismiss: () => void }) {
  if (isOpen(task)) return <TaskLine progress={task.progress} state={task.state} />;
  if (task.state === "failed")
    return (
      <p className="error">
        {task.error ?? "That did not work."}{" "}
        <button type="button" className="draft-card__tool" aria-label="Remove this link" title="Remove" onClick={onDismiss}>
          <X aria-hidden="true" />
        </button>
      </p>
    );
  const result = task.result;
  if (task.state !== "done" || !result) return null;
  if (result.replies.length === 0)
    return (
      <div className="sg-item">
        <XPostCard post={linkedPost(result)} />
        <p className="quiet">
          Every option broke the house rules. Try again.{" "}
          <button type="button" className="draft-card__tool" aria-label="Remove this link" title="Remove" onClick={onDismiss}>
            <X aria-hidden="true" />
          </button>
        </p>
        <Blindness notes={result.notes} />
      </div>
    );
  return <LinkCard result={result} onDismiss={onDismiss} />;
}

/**
 * One pasted post as the reply card of Today (affectUI Email Draft): the post it answers, the options as variants,
 * the words edited in place, and "Reply on X" as the ink button. An edited reply opens X with the edited words.
 */
function LinkCard({ result, onDismiss }: { result: ReplySuggestions; onDismiss: () => void }) {
  const [picked, setPicked] = useState(0);
  const [edits, setEdits] = useState<Record<number, string>>({});
  const [editing, setEditing] = useState(false);
  const option = result.replies[Math.min(picked, result.replies.length - 1)]!;
  const text = edits[picked] ?? option.text;
  const length = [...text].length;
  const href = text === option.text ? option.intent_url : `https://x.com/intent/post?in_reply_to=${result.post.id}&text=${encodeURIComponent(text)}`;
  const facts = [result.post.views !== null ? `${count(result.post.views)} views` : null, result.post.replies !== null ? `${count(result.post.replies)} replies` : null].filter(Boolean).join(" · ");
  return (
    <DraftCard
      label={`Replies for @${result.post.handle}'s post`}
      who={`@${result.post.handle}`}
      when={facts || undefined}
      subject={<p>{result.post.text || "(media only)"}</p>}
      text={text}
      onText={(next) => setEdits((all) => ({ ...all, [picked]: next }))}
      editing={editing}
      onEditing={setEditing}
      editLabel="Edit the reply"
      invalid={length > 280}
      variants={result.replies.map((reply, index) => ({ id: String(index), label: KIND_LABEL[reply.kind] ?? reply.kind }))}
      variant={String(picked)}
      onVariant={(id) => {
        setEditing(false);
        setPicked(Number(id));
      }}
      tools={
        <>
          <button type="button" className="draft-card__tool" aria-pressed={editing} aria-label="Edit" title="Edit" onMouseDown={(event) => event.preventDefault()} onClick={() => setEditing(!editing)}>
            <Pencil aria-hidden="true" />
          </button>
          <button type="button" className="draft-card__tool" aria-label="Remove this link" title="Remove" onClick={onDismiss}>
            <X aria-hidden="true" />
          </button>
        </>
      }
      hint={length >= 240 ? `${length} of 280` : text !== option.text ? "Edited by you" : undefined}
      hintOver={length > 280}
      phase="draft"
      buttons={
        <a className={buttonClass({ size: "sm", variant: "primary" })} href={href} target="_blank" rel="noreferrer" aria-disabled={length > 280 || undefined}>
          <span className="btn-content">
            Reply on X <ArrowUpRight aria-hidden="true" />
          </span>
        </a>
      }
      below={<Blindness notes={result.notes} />}
    />
  );
}
