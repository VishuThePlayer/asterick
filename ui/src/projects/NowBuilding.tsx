import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState, type FormEvent } from "react";

import { api } from "../api";
import { Button } from "../ui/Button";
import { Input } from "../ui/Field";

const MAX_CHARS = 200;

/** The one line that tells the agent what is being built. Saved on Enter; empty clears it. */
export function NowBuilding() {
  const queryClient = useQueryClient();
  const note = useQuery({ queryKey: ["now-building"], queryFn: api.nowBuilding });
  const [text, setText] = useState("");
  useEffect(() => setText(note.data?.text ?? ""), [note.data]);
  const save = useMutation({
    mutationFn: () => api.setNowBuilding(text.trim()),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["now-building"] }),
  });
  const changed = text.trim() !== (note.data?.text ?? "");

  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (changed) save.mutate();
  };

  return (
    <form className="now-building" onSubmit={submit}>
      <label htmlFor="now-building" className="section-title">
        Now building
      </label>
      <div className="reply-form">
        <Input
          id="now-building"
          value={text}
          maxLength={MAX_CHARS}
          placeholder="What are you building?"
          onChange={(event) => setText(event.target.value)}
          onKeyDown={(event) => event.key === "Escape" && setText(note.data?.text ?? "")}
        />
        <Button type="submit" loading={save.isPending} disabled={!changed}>
          Save
        </Button>
      </div>
      <p className="quiet">Every chat and the X Manager read this line, so they know what you are working on.</p>
      {save.error && <p className="error">{save.error.message}</p>}
    </form>
  );
}
