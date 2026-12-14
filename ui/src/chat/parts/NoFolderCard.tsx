import { useQuery } from "@tanstack/react-query";
import { Check, FolderOpen } from "lucide-react";

import { request } from "../../api";
import { useChatShared } from "../chatShared";
import type { Part } from "../turns";
import { folderCardState, PICK_FOLDER } from "./notices";

/**
 * "No working folder is set" (or "the folder you picked is gone") with a button that opens the folder chip. It never
 * picks one itself. It stays on the saved reply and turns into a done line once the chat has a folder that exists.
 */
export function NoFolderCard({ part }: { part: Part }) {
  const { session } = useChatShared();
  // The folder chip's own query: picking a folder there updates this card too.
  const workdir = useQuery({
    queryKey: ["chat-workdir", session ?? 0],
    queryFn: () => request<{ workdir: string | null; exists?: boolean }>(`/api/sessions/${session}/workdir`),
    enabled: session !== null,
  });
  if (part.kind !== "no_folder") return null;
  const state = folderCardState(part, workdir.data);
  if (state.done) {
    return (
      <div className="no-folder no-folder-done" role="note">
        <Check aria-hidden />
        <span>{state.text}</span>
      </div>
    );
  }
  return (
    <div className="no-folder" role="note">
      <span>{state.text}</span>
      <button type="button" className="no-folder-pick" onClick={() => window.dispatchEvent(new CustomEvent(PICK_FOLDER))}>
        <FolderOpen aria-hidden />
        Pick a folder
      </button>
    </div>
  );
}
