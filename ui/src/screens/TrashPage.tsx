import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Trash2 } from "lucide-react";
import { Link } from "react-router";

import { api, type TrashedChat } from "../api";
import { daysLeft, deletedByText } from "../chat/chatGone";
import { useIsRemote } from "../shell/authSession";
import { WorkspaceHeader } from "../shell/WorkspaceHeader";
import { Button } from "../ui/Button";
import { EmptyState } from "../ui/EmptyState";
import { ScrollPage } from "../components/ScrollPage";

const when = (iso: string) => new Date(iso).toLocaleString(undefined, { day: "numeric", month: "short", hour: "numeric", minute: "2-digit" });

/**
 * `/trash`: chats moved to the Trash, each kept until its purge day and restorable until then. Deleting one for good,
 * or emptying the Trash, is the laptop's alone (the server refuses it through the tunnel) and asks first.
 */
export function TrashPage() {
  const queryClient = useQueryClient();
  const remote = useIsRemote();
  const trash = useQuery({ queryKey: ["trash"], queryFn: api.trash });
  const refresh = () => Promise.all([["trash"], ["sessions"]].map((queryKey) => queryClient.invalidateQueries({ queryKey })));
  const restore = useMutation({ mutationFn: api.restoreSession, onSettled: refresh });
  const purge = useMutation({ mutationFn: api.purgeChat, onSettled: refresh });
  const empty = useMutation({ mutationFn: api.emptyTrash, onSettled: refresh });
  const chats = trash.data ?? [];
  const failed = restore.error ?? purge.error ?? empty.error;

  return (
    <div className="workspace">
      <WorkspaceHeader title="Trash" />
      <ScrollPage>
      <p className="quiet">Deleted chats stay here, whole, until their purge day. Restore brings one back with its pictures.</p>
      {failed && (
        <p className="error" role="alert">
          {failed.message}
        </p>
      )}
      {trash.isSuccess && chats.length === 0 && (
        <EmptyState icon={Trash2} title="The Trash is empty">
          <Link className="link" to="/">
            Start a new chat
          </Link>
        </EmptyState>
      )}
      {chats.map((chat) => (
        <TrashRow
          key={chat.id}
          chat={chat}
          local={!remote}
          busy={restore.isPending || purge.isPending}
          onRestore={() => restore.mutate(chat.id)}
          onPurge={() => window.confirm(`Delete "${chat.title?.trim() || `Chat ${chat.id}`}" for good? Its messages and pictures cannot be brought back.`) && purge.mutate(chat.id)}
        />
      ))}
      {!remote && chats.length > 0 && (
        <p>
          <Button variant="danger" size="sm" loading={empty.isPending} onClick={() => window.confirm(`Delete all ${chats.length} chats in the Trash for good?`) && empty.mutate()}>
            Empty Trash
          </Button>
        </p>
      )}
      </ScrollPage>
    </div>
  );
}

function TrashRow({ chat, local, busy, onRestore, onPurge }: { chat: TrashedChat; local: boolean; busy: boolean; onRestore: () => void; onPurge: () => void }) {
  const left = daysLeft(chat.purge_at, Date.now());
  return (
    <div className="trash-row">
      <div>
        <strong>{chat.title?.trim() || `Chat ${chat.id}`}</strong>
        <p className="quiet">
          Deleted {when(chat.deleted_at)} from {deletedByText(chat.deleted_by)} · purged in {left} {left === 1 ? "day" : "days"}
        </p>
      </div>
      <div className="trash-row-actions">
        <Button size="sm" disabled={busy} onClick={onRestore}>
          Restore
        </Button>
        {local && (
          <Button size="sm" variant="danger" disabled={busy} onClick={onPurge}>
            Delete forever
          </Button>
        )}
      </div>
    </div>
  );
}
