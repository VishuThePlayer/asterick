import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Check, FolderOpen, FolderPlus } from "lucide-react";

import { api, request, type SessionSummary } from "../../api";
import { useChatShared } from "../chatShared";
import type { Part } from "../turns";
import { folderCardState, folderSlug, PICK_FOLDER } from "./notices";

/**
 * "No working folder is set" (or "the folder you picked is gone") with a button that opens the folder chip. It never
 * picks one itself. It stays on the saved reply and turns into a done line once the chat has a folder that exists.
 */
export function NoFolderCard({ part }: { part: Part }) {
  const { session, ask, running } = useChatShared();
  const queryClient = useQueryClient();
  // The folder chip's own query: picking a folder there updates this card too.
  const workdir = useQuery({
    queryKey: ["chat-workdir", session ?? 0],
    queryFn: () => request<{ workdir: string | null; exists?: boolean; root?: string }>(`/api/sessions/${session}/workdir`),
    enabled: session !== null,
  });
  const sessions = useQuery({ queryKey: ["sessions"], queryFn: api.sessions, enabled: session !== null });
  const title = sessions.data?.find((row: SessionSummary) => row.id === session)?.title ?? null;
  const slug = folderSlug(title, session ?? 0);
  // One new folder under the clone root, set as this chat's, then the request goes ahead in it.
  const create = useMutation({
    mutationFn: async () => {
      const made = await api.createFolder(slug);
      await api.setChatWorkdir(session as number, made.path);
      return made;
    },
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: ["chat-workdir", session ?? 0] });
      if (!running) ask("Go ahead. The folder is set.");
    },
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
      {session !== null && (
        <button type="button" className="no-folder-pick no-folder-create" disabled={create.isPending} onClick={() => create.mutate()}>
          <FolderPlus aria-hidden />
          Create {workdir.data?.root ? `${workdir.data.root.replace(/[\\/]+$/, "")}${workdir.data.root.includes("\\") ? "\\" : "/"}${slug}` : slug}
        </button>
      )}
      <button type="button" className="no-folder-pick" onClick={() => window.dispatchEvent(new CustomEvent(PICK_FOLDER))}>
        <FolderOpen aria-hidden />
        Pick a folder
      </button>
      {create.error && <span className="error">Could not create it: {create.error.message}</span>}
    </div>
  );
}
