import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { api, type Made } from "../api";
import { ago } from "../format";
import { Button } from "../ui/Button";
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

/** When posts go out, and what was made from his own work lately. */
export function ShipLogPanel() {
  const queryClient = useQueryClient();
  const toast = useToast();
  const ship = useQuery({ queryKey: ["ship-log"], queryFn: api.shipLog, refetchInterval: 60_000 });
  const done = (message: string) => {
    toast.show({ message, duration: 5000 });
    return queryClient.invalidateQueries({ queryKey: ["ship-log"] });
  };
  const fail = (error: Error) => toast.show({ message: error.message, tone: "error" });
  const run = useMutation({ mutationFn: api.runShipLog, onSuccess: () => done("Drafting today's ship log. It lands in Suggestions."), onError: fail });
  const remix = useMutation({ mutationFn: api.runRemix, onSuccess: () => done("Looking for viral formats to remix. Remixes land in Suggestions."), onError: fail });
  const data = ship.data;
  if (ship.error) return <p className="error">{ship.error.message}</p>;
  if (!data) return null;
  const hours = [...data.timing.hours].sort((a, b) => a - b).map((hour) => `${String(hour).padStart(2, "0")}:00`);
  const days = data.timing.days.map((day) => DAY_NAMES[day] ?? "?");
  return (
    <section className="ship" aria-label="Posts from your own work">
      <div className="section-head">
        <h3 className="section-title">From your own work</h3>
        <div className="ship-actions">
          <Button size="sm" loading={run.isPending} onClick={() => run.mutate()}>
            Make today's ship log
          </Button>
          <Button size="sm" variant="ghost" loading={remix.isPending} onClick={() => remix.mutate()}>
            Remix a viral format
          </Button>
        </div>
      </div>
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
