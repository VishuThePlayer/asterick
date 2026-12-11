import { useMutation } from "@tanstack/react-query";
import { ArrowUpRight } from "lucide-react";
import { useState, type FormEvent } from "react";

import { api, type ReplySuggestion } from "../api";
import { ScrollPage } from "../components/ScrollPage";
import { count } from "../format";
import { Button, buttonClass } from "../ui/Button";
import { Input, Textarea } from "../ui/Field";
import { Chip } from "../ui/Chip";
import { Authors } from "./Authors";
import { FreshPosts } from "./FreshPosts";

const KIND_LABEL: Record<string, string> = {
  add: "Adds a detail",
  experience: "From experience",
  question: "Question",
};

export function Replies() {
  const [url, setUrl] = useState("");
  const suggest = useMutation({ mutationFn: (link: string) => api.suggestReplies(link) });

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
      {suggest.data && (
        <>
          <div className="source-post">
            <span className="mono">
              @{suggest.data.post.handle} · {count(suggest.data.post.views)} views · {count(suggest.data.post.replies)} replies
            </span>
            <p>{suggest.data.post.text}</p>
          </div>
          <ul className="reply-list">
            {suggest.data.replies.map((reply) => (
              <ReplyRow key={reply.text} reply={reply} />
            ))}
          </ul>
          {suggest.data.replies.length === 0 && <p className="quiet">Every option broke the house rules. Try again.</p>}
        </>
      )}
      <Authors />
    </ScrollPage>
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
