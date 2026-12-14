import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { api, type Job, type RouteRevision, type RoutingState } from "../api";
import { ago } from "../format";
import { Button } from "../ui/Button";
import { Sheet } from "../ui/Sheet";
import { SkeletonList } from "../ui/Skeleton";
import { useToast } from "../ui/Toast";
import { jobTitle, revisionWords } from "./words";

/** What a revision changed: the jobs whose route it set or reset, and the switch. */
function changedLine(revision: RouteRevision): string {
  const { before, after } = revision;
  const jobs = new Set([...Object.keys(before.overrides), ...Object.keys(after.overrides)] as Job[]);
  const touched = [...jobs].filter((job) => JSON.stringify(before.overrides[job] ?? null) !== JSON.stringify(after.overrides[job] ?? null));
  const parts = touched.map(jobTitle);
  if (before.local_off !== after.local_off) parts.push(after.local_off ? "local model off" : "local model on");
  return parts.length > 0 ? parts.join(", ") : "no change";
}

/** Every change, newest first. Each is kept as it was, so any can be undone: the undo is a new change, checked like any other. */
export function HistorySheet({ open, onClose, state }: { open: boolean; onClose: () => void; state: RoutingState }) {
  const queryClient = useQueryClient();
  const toast = useToast();
  const history = useQuery({ queryKey: ["routing-history", state.revision], queryFn: () => api.routing.history(50), enabled: open });
  const undo = useMutation({
    mutationFn: (revision: number) => api.routing.undo(revision, state.revision),
    onSuccess: (next) => {
      queryClient.setQueryData(["routing"], next);
      toast.show({ message: "Undone. The undo is in the history too." });
    },
    onError: (error) => toast.show({ message: error.message, tone: "error" }),
  });
  return (
    <Sheet open={open} onClose={onClose} title="Routing history">
      {history.isPending ? (
        <SkeletonList rows={4} height={44} />
      ) : (history.data ?? []).length === 0 ? (
        <p className="quiet">Nothing changed in the app yet. Every route is the settings file's.</p>
      ) : (
        <ol className="route-history">
          {(history.data ?? []).map((revision) => (
            <li key={revision.id}>
              <div>
                <p className="route-history-what">
                  {revisionWords(revision.source)} <span className="mono">#{revision.id}</span>
                </p>
                <p className="route-history-detail">
                  {changedLine(revision)} · <time dateTime={revision.at}>{ago(revision.at)}</time>
                </p>
                {revision.note && <p className="route-history-note">{revision.note}</p>}
              </div>
              <Button size="sm" variant="ghost" onClick={() => undo.mutate(revision.id)} loading={undo.isPending && undo.variables === revision.id}>
                Undo this
              </Button>
            </li>
          ))}
        </ol>
      )}
    </Sheet>
  );
}
