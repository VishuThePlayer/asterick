import { useMutation, useQueryClient } from "@tanstack/react-query";

import { api } from "../../api";
import { useChatShared } from "../chatShared";
import type { Part } from "../turns";
import { BUILD_SWITCH, BUILD_SWITCH_HIGH } from "./notes";
import "./artifact-preview.css";

/**
 * One quiet line under the answer: thinking not set, the model downgraded, older output shortened. The Build note
 * ("Build is set to Artifact, so nothing in the folder was changed") carries a one-tap switch to Files.
 */
export function NoteLine({ part }: { part: Part }) {
  const { session, newest } = useChatShared();
  const queryClient = useQueryClient();
  // On the newest reply the switch also asks the question again, so it is one click and not two.
  const again = newest?.parts.includes(part) ? newest.again : null;
  const toFiles = useMutation({
    mutationFn: () => api.setChatChoice(session as number, { build: "files" }),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: ["chat-choice", session] });
      again?.();
    },
  });
  const toLow = useMutation({
    mutationFn: () => api.setChatChoice(session as number, { thinking: "low" }),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: ["chat-choice", session] });
      again?.("low");
    },
  });
  if (part.kind !== "note") return null;
  const switchable = part.code === BUILD_SWITCH && session !== null;
  const redo = part.code === BUILD_SWITCH_HIGH && session !== null && again !== null;
  return (
    <p className="reply-note" role="note" data-code={part.code}>
      {toFiles.isSuccess ? (again ? "Build is Files now. Asked again." : "Build is Files now. Send the request again to edit the project.") : toLow.isSuccess ? "Thinking is Low now. Asked again." : part.text}
      {switchable && !toFiles.isSuccess && (
        <button type="button" className="reply-note-action" disabled={toFiles.isPending} onClick={() => toFiles.mutate()}>
          Switch to Files
        </button>
      )}
      {redo && !toLow.isSuccess && (
        <button type="button" className="reply-note-action" disabled={toLow.isPending} onClick={() => toLow.mutate()}>
          Redo on Low
        </button>
      )}
      {(toFiles.error ?? toLow.error) && <span className="error"> Could not switch: {(toFiles.error ?? toLow.error)?.message}</span>}
    </p>
  );
}
