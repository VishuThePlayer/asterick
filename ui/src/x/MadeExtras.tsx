import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Copy, ImageOff } from "lucide-react";
import { useState } from "react";

import { api, mediaUrl, type Draft, type MadeView, type MediaFile, type XMedia } from "../api";
import { Button } from "../ui/Button";
import { useToast } from "../ui/Toast";
import { XPostCard } from "./XPostCard";

/** Between two posts of a stored thread (`THREAD_BREAK` in the server). */
export const THREAD_BREAK = "\n---\n";

const LABEL: Record<MadeView["kind"], string> = {
  shiplog: "ship log",
  thread: "weekly thread (old)",
  weekly: "weekly post",
  week: "week plan",
  encore: "encore",
  remix: "remix (beta)",
};

export const madeLabel = (made: MadeView) => LABEL[made.kind] ?? made.kind;

/** Remixes and threads never go out by themselves. */
export const suggestionsOnly = (made: MadeView | null | undefined) => made?.kind === "remix" || made?.kind === "thread";

const fileName = (path: string) => path.split(/[\\/]/).pop() ?? path;

/** The file a draft carries, as the card shows it. */
export function draftMedia(draft: Draft): XMedia[] {
  if (draft.media_kind !== "file" || !draft.media_query) return [];
  return [{ kind: /\.gif$/i.test(draft.media_query) ? "gif" : "image", url: mediaUrl(draft.media_query) }];
}

/** Which of his files goes with the post: swap it for another the story offers, or post without one. */
export function MediaPicker({ draft, made }: { draft: Draft; made: MadeView }) {
  const queryClient = useQueryClient();
  const toast = useToast();
  const current = draft.media_kind === "file" ? draft.media_query : null;
  const set = useMutation({
    mutationFn: (path: string | null) => api.setDraftMedia(draft.id, path),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["drafts"] }),
    onError: (error: Error) => toast.show({ message: error.message, tone: "error" }),
  });
  if (made.media.length === 0) return null;
  return (
    <div className="made-media" aria-label="Picture for this post">
      <span className="mono">{current ? `Shows ${fileName(current)}` : "No picture"}</span>
      <div className="made-media-choices">
        {made.media.map((file: MediaFile) => (
          <button
            key={file.path}
            type="button"
            className="made-thumb"
            data-on={file.path === current ? "true" : undefined}
            title={file.why}
            disabled={set.isPending}
            onClick={() => set.mutate(file.path)}
          >
            <img src={mediaUrl(file.path)} alt={file.why} loading="lazy" />
          </button>
        ))}
        {current && (
          <Button size="sm" variant="ghost" icon={ImageOff} loading={set.isPending} onClick={() => set.mutate(null)}>
            No picture
          </Button>
        )}
      </div>
    </div>
  );
}

/** The post a remix borrows the format of, beside it, and what the model said the format is. */
export function MadeSource({ made }: { made: MadeView }) {
  if (!made.source) return null;
  const parts = made.breakdown
    ? [
        ["Hook", made.breakdown.hook],
        ["Shape", made.breakdown.structure],
        ["Length", made.breakdown.length],
        ["Media", made.breakdown.images],
      ].filter((pair): pair is [string, string] => Boolean(pair[1]))
    : [];
  return (
    <details className="made-source" open={made.kind === "remix"}>
      <summary className="mono">{made.kind === "remix" ? "Modelled on this post (format only)" : "Rewrites this post of yours"}</summary>
      <XPostCard post={made.source} />
      {parts.length > 0 && (
        <dl className="made-breakdown">
          {parts.map(([name, value]) => (
            <div key={name}>
              <dt className="mono">{name}</dt>
              <dd>{value}</dd>
            </div>
          ))}
        </dl>
      )}
    </details>
  );
}

/** A thread's posts, one card each, with its own count. */
export function ThreadParts({ text, card }: { text: string; card: (part: string) => Parameters<typeof XPostCard>[0]["post"] }) {
  const toast = useToast();
  const [copied, setCopied] = useState(false);
  const parts = text.split(THREAD_BREAK);
  const copy = async () => {
    await navigator.clipboard.writeText(parts.join("\n\n"));
    setCopied(true);
    toast.show({ message: "Thread copied. Post it on X as a thread.", duration: 4000 });
  };
  return (
    <div className="made-thread">
      {parts.map((part, index) => (
        <XPostCard key={index} post={card(part)} draft thread={index < parts.length - 1}>
          <span className={[...part].length > 280 ? "mono over" : "mono"}>
            {index + 1}/{parts.length} · {[...part].length}/280
          </span>
        </XPostCard>
      ))}
      <Button size="sm" icon={Copy} onClick={() => void copy()}>
        {copied ? "Copied" : "Copy thread"}
      </Button>
    </div>
  );
}
