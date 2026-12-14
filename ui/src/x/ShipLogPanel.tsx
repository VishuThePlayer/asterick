import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { api, type Made } from "../api";
import { ago } from "../format";
import { ActionButton } from "../kit/arc/ActionButton";
import { useWriterDown } from "../shell/useModelDown";
import { useToast } from "../ui/Toast";

const DAY_NAMES = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];

const KIND: Record<Made["kind"], string> = {
  shiplog: "Ship log",
  thread: "Weekly thread (old)",
  weekly: "Weekly post",
  week: "Week plan",
  encore: "Encore",
  remix: "Remix (beta)",
};

/** "Make today's ship log": at the right end of the Story history head. Errors go to the toast, as before. */
export function ShipLogButton() {
  const queryClient = useQueryClient();
  const toast = useToast();
  const run = useMutation({
    mutationFn: api.runShipLog,
    onSuccess: () => {
      toast.show({ message: "Drafting today's ship log. It shows on Today.", duration: 5000 });
      return queryClient.invalidateQueries({ queryKey: ["ship-log"] });
    },
    onError: (error: Error) => toast.show({ message: error.message, tone: "error" }),
  });
  const writerDown = useWriterDown("posts");
  const modelDown = writerDown !== null;
  return (
    <ActionButton
      size="sm"
      variant="secondary"
      aria-disabled={modelDown || undefined}
      title={writerDown ? `${writerDown}: nothing can be written` : undefined}
      label="Make today's ship log"
      pendingLabel="Reading today's commits"
      successLabel="Story below"
      onAction={() => run.mutateAsync()}
      onActionError={() => undefined}
    />
  );
}

/** When posts go out, and what was made from his own work lately. */
export function ShipLogPanel() {
  const ship = useQuery({ queryKey: ["ship-log"], queryFn: api.shipLog, refetchInterval: 60_000 });
  const data = ship.data;
  if (ship.error) return <p className="error">{ship.error.message}</p>;
  if (!data) return null;
  const hours = [...data.timing.hours].sort((a, b) => a - b).map((hour) => `${String(hour).padStart(2, "0")}:00`);
  const days = data.timing.days.map((day) => DAY_NAMES[day] ?? "?");
  return (
    <section className="x-sub ship" aria-label="Posts from your own work">
      <h3 className="x-sub-title">From your own work</h3>
      <p className="quiet">
        Posts go out at {hours.join(", ")}
        {data.timing.hours_learned ? " (learned from your posts)" : " (mornings until your posts say otherwise)"}; full days on {days.join(", ")}
        {data.timing.days_learned ? "" : " (Tue to Thu until there is data)"}, one post on the others. {data.timing.detail}.
      </p>
      <ul className="ship-list">
        {data.made.map((made) => (
          <li key={made.key} className="ship-row" data-skipped={made.skipped ? "true" : undefined}>
            <span className="mono">{KIND[made.kind] ?? made.kind}</span>
            <span className="truncate">{made.skipped ? `Skipped: ${made.skipped}` : made.key.replace(/^[a-z]+:/, "")}</span>
            <span className="mono">{made.media.length > 0 ? `${made.media.length} file${made.media.length === 1 ? "" : "s"} · ` : ""}{ago(made.created_at)}</span>
          </li>
        ))}
        {data.made.length === 0 && <li className="quiet">Nothing made yet: the first ship log comes this evening.</li>}
      </ul>
    </section>
  );
}
