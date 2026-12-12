import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link2 } from "lucide-react";
import { useEffect, useId, useRef, useState, type FormEvent } from "react";

import { api, type ReplySuggestions, type Task, type XPost } from "../../api";
import { ActionButton } from "../../kit/arc/ActionButton";
import "../../kit/transitions/transitions.css";
import { isOpen } from "../../shell/tasks";
import { Blindness, TaskLine } from "../ReplyItem";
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
      {(links.data ?? []).map((task) => (
        <LinkResult key={task.id} task={task} />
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
function LinkResult({ task }: { task: Task<ReplySuggestions> }) {
  if (isOpen(task)) return <TaskLine progress={task.progress} state={task.state} />;
  if (task.state === "failed") return <p className="error">{task.error ?? "That did not work."}</p>;
  const result = task.result;
  if (task.state !== "done" || !result) return null;
  return (
    <div className="sg-item">
      <XPostCard post={linkedPost(result)} thread={result.replies.length > 0} />
      <ul className="sg-options">
        {result.replies.map((reply) => (
          <li key={reply.text} className="sg-option">
            <p className="sg-option-text">{reply.text}</p>
            <div className="sg-option-foot">
              <span className="sg-option-kind">{reply.kind}</span>
              <a className="link" href={reply.intent_url} target="_blank" rel="noreferrer">
                Reply on X
              </a>
            </div>
          </li>
        ))}
      </ul>
      {result.replies.length === 0 && <p className="quiet">Every option broke the house rules. Try again.</p>}
      <Blindness notes={result.notes} />
    </div>
  );
}
