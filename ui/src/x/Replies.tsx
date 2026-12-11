import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowUpRight } from "lucide-react";
import { useState, type FormEvent } from "react";

import { api, type ReplySuggestion, type ReplySuggestions, type Task } from "../api";
import { ScrollPage } from "../components/ScrollPage";
import { count } from "../format";
import { isOpen } from "../shell/tasks";
import { Button, buttonClass } from "../ui/Button";
import { Input, Textarea } from "../ui/Field";
import { Chip } from "../ui/Chip";
import { Authors } from "./Authors";
import { Blindness, FreshPosts, TaskLine } from "./FreshPosts";

const KIND_LABEL: Record<string, string> = {
  add: "Adds a detail",
  experience: "From experience",
  question: "Question",
};

export function Replies() {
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
    <ScrollPage>
      <FreshPosts />
      <p className="quiet">Your best numbers came from replies under big posts. Paste one, pick a reply, send it from X.</p>
      <form className="reply-form" onSubmit={submit}>
        <Input value={url} aria-label="Post link" placeholder="https://x.com/someone/status/…" onChange={(event) => setUrl(event.target.value)} />
        <Button type="submit" variant="primary" loading={suggest.isPending} disabled={!url.trim()}>
          Suggest replies
        </Button>
      </form>
      {suggest.error && <p className="error">{suggest.error.message}</p>}
      {(links.data ?? []).map((task) => (
        <LinkResult key={task.id} task={task} />
      ))}
      <Authors />
    </ScrollPage>
  );
}

/** One pasted link: while it works its stage, when it fails why, when it is done the post and its options. */
function LinkResult({ task }: { task: Task<ReplySuggestions> }) {
  if (isOpen(task)) return <TaskLine progress={task.progress} state={task.state} />;
  if (task.state === "failed") return <p className="error">{task.error ?? "That did not work."}</p>;
  const result = task.result;
  if (task.state !== "done" || !result) return null;
  return (
    <>
      <div className="source-post">
        <span className="mono">
          @{result.post.handle} · {count(result.post.views)} views · {count(result.post.replies)} replies
        </span>
        <p>{result.post.text}</p>
      </div>
      <ul className="reply-list">
        {result.replies.map((reply) => (
          <ReplyRow key={reply.text} reply={reply} />
        ))}
      </ul>
      {result.replies.length === 0 && <p className="quiet">Every option broke the house rules. Try again.</p>}
      <Blindness notes={result.notes} />
    </>
  );
}

function ReplyRow({ reply }: { reply: ReplySuggestion }) {
  const [text, setText] = useState(reply.text);
  // Editing changes the text, so the prefilled link is rebuilt from the edited version.
  const intent = new URL(reply.intent_url);
  intent.searchParams.set("text", text);

  return (
    <li className="reply-option">
      <Chip>{KIND_LABEL[reply.kind] ?? reply.kind}</Chip>
      <Textarea value={text} rows={2} aria-label="Reply text" onChange={(event) => setText(event.target.value)} />
      <a className={buttonClass({ variant: "primary" })} href={intent.toString()} target="_blank" rel="noreferrer">
        Reply on X <ArrowUpRight aria-hidden="true" />
      </a>
    </li>
  );
}
