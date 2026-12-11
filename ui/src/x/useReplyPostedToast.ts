import { useEffect, useRef } from "react";

import { useToast } from "../ui/Toast";
import { useFreshPosts } from "./hooks";

/** Posts the user dismissed, which leave the list without their reply being on X. */
const dismissed = new Set<string>();
export const noteDismissed = (postId: string) => void dismissed.add(postId);

/**
 * Says so when a reply Asterick was looking for is confirmed. The row leaves the list when that happens, so a post
 * that had an open reply attempt and is gone, still young and not dismissed, is a reply that reached X.
 */
export function useReplyPostedToast() {
  const posts = useFreshPosts().data;
  const toast = useToast();
  const watching = useRef<Map<string, { handle: string; expiresAt: number }> | null>(null);

  useEffect(() => {
    if (!posts) return;
    const before = watching.current;
    watching.current = new Map(posts.filter((post) => post.reply).map((post) => [post.id, { handle: post.handle, expiresAt: Date.parse(post.expires_at) }]));
    if (!before) return;
    const present = new Set(posts.map((post) => post.id));
    for (const [id, { handle, expiresAt }] of before) {
      if (!present.has(id) && !dismissed.has(id) && expiresAt > Date.now()) toast.show({ message: `Your reply to @${handle} is on X` });
    }
  }, [posts, toast]);
}
