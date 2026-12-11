import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Plus, X } from "lucide-react";
import { useState, type FormEvent } from "react";

import { api } from "../api";
import { Button } from "../ui/Button";
import { Input } from "../ui/Field";
import { IconButton } from "../ui/IconButton";
import "../projects/projects.css";

/** Words and names that never appear in a post or in what the agent says about your work. Secrets, e-mail addresses and local paths are always blocked, whatever is here. */
export function NeverMention() {
  const queryClient = useQueryClient();
  const terms = useQuery({ queryKey: ["never-mention"], queryFn: api.neverMention });
  const refresh = () => queryClient.invalidateQueries({ queryKey: ["never-mention"] });
  const [term, setTerm] = useState("");
  const add = useMutation({
    mutationFn: () => api.addNeverTerm(term.trim()),
    onSuccess: () => {
      setTerm("");
      return refresh();
    },
  });
  const remove = useMutation({ mutationFn: api.deleteNeverTerm, onSuccess: refresh });

  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (term.trim()) add.mutate();
  };

  return (
    <div className="never-form">
      <h2 className="section-title">Never mention</h2>
      <p className="quiet">
        A client, an employer, a private project, a person. Drafts that contain one are dropped, commit subjects that contain one are left out, and the agent is never shown them. Matching ignores case and needs whole words.
        Secrets, e-mail addresses and absolute paths like C:\… are always blocked as well.
      </p>
      <form className="reply-form" onSubmit={submit}>
        <Input value={term} aria-label="A word or name" placeholder="A word or name" maxLength={80} onChange={(event) => setTerm(event.target.value)} />
        <Button type="submit" icon={Plus} loading={add.isPending} disabled={!term.trim()}>
          Add
        </Button>
      </form>
      {(add.error ?? remove.error ?? terms.error) && <p className="error">{(add.error ?? remove.error ?? terms.error)?.message}</p>}
      {terms.data?.length === 0 && <p className="quiet">The list is empty.</p>}
      <ul className="never-list">
        {terms.data?.map((item) => (
          <li key={item.id} className="never-term">
            {item.term}
            <IconButton icon={X} size="sm" label={`Remove ${item.term}`} onClick={() => remove.mutate(item.id)} />
          </li>
        ))}
      </ul>
    </div>
  );
}
