import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";

import { api } from "../api";
import { ActionButton } from "../kit/arc/ActionButton";
import { Alert } from "../kit/arc/Alert";
import { Input } from "../ui/Field";

const MAX_CHARS = 200;

/** The one line that tells the agent what is being built. Saved on Enter; empty clears it; Escape puts the saved line back. */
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

  return (
    <form className="now-building" onSubmit={(event) => event.preventDefault()}>
      <label htmlFor="now-building" className="section-title">
        Now building
      </label>
      <div className="now-building-row">
        <Input
          id="now-building"
          value={text}
          maxLength={MAX_CHARS}
          placeholder="What are you building?"
          aria-describedby="now-building-help"
          onChange={(event) => setText(event.target.value)}
          onKeyDown={(event) => event.key === "Escape" && setText(note.data?.text ?? "")}
        />
        {/* A click and Enter in the field both arrive here: Enter presses the form's submit button. */}
        <ActionButton type="submit" label="Save" onAction={() => save.mutateAsync()} onActionError={() => undefined} disabled={!changed && !save.isPending} />
      </div>
      <p id="now-building-help" className="now-building-help">
        <span>Every chat and the X Manager read this line, so they know what you are working on.</span>
        {changed && (
          <span className="now-building-count">
            {text.length} of {MAX_CHARS}
          </span>
        )}
      </p>
      <Alert tone="danger" open={Boolean(save.error)} title={save.error?.message ?? ""} />
    </form>
  );
}
