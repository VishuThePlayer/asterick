import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";

import { api } from "../api";
import { TagInput } from "../kit/arc/TagInput";
import { SkeletonList } from "../ui/Skeleton";
import "../projects/projects.css";

/** Words and names that never appear in a post or in what the agent says about your work. Secrets, e-mail addresses and local paths are always blocked, whatever is here. */
export function NeverMention() {
  const queryClient = useQueryClient();
  const terms = useQuery({ queryKey: ["never-mention"], queryFn: api.neverMention });
  const refresh = () => queryClient.invalidateQueries({ queryKey: ["never-mention"] });
  // A word on its way to the server stands in the field at once; one on its way out leaves at once.
  const [adding, setAdding] = useState<string[]>([]);
  const [removing, setRemoving] = useState<number[]>([]);
  const add = useMutation({
    mutationFn: (term: string) => api.addNeverTerm(term),
    onSettled: async (_data, _error, term) => {
      await refresh();
      setAdding((all) => all.filter((one) => one !== term));
    },
  });
  const remove = useMutation({
    mutationFn: api.deleteNeverTerm,
    onSettled: async (_data, _error, id) => {
      await refresh();
      setRemoving((all) => all.filter((one) => one !== id));
    },
  });
  const stored = (terms.data ?? []).filter((item) => !removing.includes(item.id));
  const tags = [...stored.map((item) => item.term), ...adding.filter((term) => !stored.some((item) => item.term.toLowerCase() === term.toLowerCase()))];
  const change = (next: string[]) => {
    for (const term of next.filter((one) => !tags.includes(one))) {
      setAdding((all) => [...all, term]);
      add.mutate(term);
    }
    for (const item of stored.filter((one) => !next.includes(one.term))) {
      setRemoving((all) => [...all, item.id]);
      remove.mutate(item.id);
    }
  };
  const failure = add.error ?? remove.error ?? terms.error;

  return (
    <div className="never-form">
      <h2 className="section-title">Never mention</h2>
      <p id="never-about" className="quiet">
        A client, an employer, a private project, a person. Drafts that contain one are dropped, commit subjects that contain one are left out, and the agent is never shown them. Matching ignores case and needs whole words.
        Secrets, e-mail addresses and absolute paths like C:\… are always blocked as well.
      </p>
      {terms.isLoading ? <SkeletonList rows={1} height={36} /> : <TagInput label="A word or name never to mention" aria-describedby="never-about" placeholder={tags.length > 0 ? "A word or name" : "The list is empty. Type a word or name and press Enter"} maxLength={80} value={tags} onValueChange={change} invalid={add.isError} />}
      {failure && (
        <p className="error" role="alert">
          {failure.message}
        </p>
      )}
    </div>
  );
}
