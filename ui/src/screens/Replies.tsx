import { useMutation } from "@tanstack/react-query";
import { ArrowUpRight } from "lucide-react";
import { useState, type FormEvent } from "react";

import { api, type ReplySuggestion } from "../api";
import { ScrollPage } from "../components/ScrollPage";
import { count } from "../format";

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
      <p className="quiet">Your best numbers came from replies under big posts. Paste one, pick a reply, send it from X.</p>
      <form className="reply-form" onSubmit={submit}>
        <input
          type="text"
          value={url}
          aria-label="Post link"
          placeholder="https://x.com/someone/status/…"
          onChange={(event) => setUrl(event.target.value)}
        />
        <button type="submit" className="primary-btn" disabled={suggest.isPending || !url.trim()}>
          {suggest.isPending ? "Reading…" : "Suggest replies"}
        </button>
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
      <span className="mono">{KIND_LABEL[reply.kind] ?? reply.kind}</span>
      <textarea value={text} rows={2} aria-label="Reply text" onChange={(event) => setText(event.target.value)} />
      <a className="chip-btn strong" href={intent.toString()} target="_blank" rel="noreferrer">
        Reply on X <ArrowUpRight aria-hidden="true" />
      </a>
    </li>
  );
}
