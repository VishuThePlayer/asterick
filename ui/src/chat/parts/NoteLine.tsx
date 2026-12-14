import { useMutation, useQueryClient } from "@tanstack/react-query";

import { api } from "../../api";
import { useChatShared } from "../chatShared";
import type { Part } from "../turns";
import { BUILD_SWITCH } from "./notes";
import "./artifact-preview.css";

/**
 * One quiet line under the answer: thinking not set, the model downgraded, older output shortened. The Build note
 * ("Build is set to Artifact, so nothing in the folder was changed") carries a one-tap switch to Files.
 */
export function NoteLine({ part }: { part: Part }) {
  const { session } = useChatShared();
  const queryClient = useQueryClient();
  const toFiles = useMutation({
    mutationFn: () => api.setChatChoice(session as number, { build: "files" }),
    onSettled: () => queryClient.invalidateQueries({ queryKey: ["chat-choice", session] }),
  });
  if (part.kind !== "note") return null;
  const switchable = part.code === BUILD_SWITCH && session !== null;
  return (
    <p className="reply-note" role="note" data-code={part.code}>
      {toFiles.isSuccess ? "Build is Files now. Send the request again to edit the project." : part.text}
      {switchable && !toFiles.isSuccess && (
        <button type="button" className="reply-note-action" disabled={toFiles.isPending} onClick={() => toFiles.mutate()}>
          Switch to Files
        </button>
      )}
      {toFiles.error && <span className="error"> Could not switch: {toFiles.error.message}</span>}
    </p>
  );
}
