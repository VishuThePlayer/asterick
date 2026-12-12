import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState, type FormEvent } from "react";

import { api, type ReplySuggestions, type Task, type XPost } from "../../api";
import { isOpen } from "../../shell/tasks";
import { Button } from "../../ui/Button";
import { Input } from "../../ui/Field";
import { Blindness, TaskLine } from "../ReplyItem";
import { XPostCard } from "../XPostCard";

/** Any post by its link: one row, and the options for the last few links pasted. */
export function PasteLink() {
  const [url, setUrl] = useState("");
  const queryClient = useQueryClient();
  // The last few links with their options, kept on the server: a link pasted before lunch still shows them.
  const links = useQuery({ queryKey: ["suggested-links"], queryFn: api.suggestedLinks });
  const suggest = useMutation({
    mutationFn: (link: string) => api.suggestReplies(link),
    onSuccess: () => {
      setUrl("");
      return queryClient.invalidateQueries({ queryKey: ["suggested-links"] });
    },
  });
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (url.trim()) suggest.mutate(url.trim());
  };
  return (
    <div className="x-sub" aria-label="Reply to any post">
      <h3 className="x-sub-title">Reply under any post</h3>
      <form className="reply-form" onSubmit={submit}>
        <Input value={url} aria-label="Post link" placeholder="Paste its link: https://x.com/someone/status/…" onChange={(event) => setUrl(event.target.value)} />
        <Button type="submit" loading={suggest.isPending} disabled={!url.trim()}>
          Suggest replies
        </Button>
      </form>
      {suggest.error && <p className="error">{suggest.error.message}</p>}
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
