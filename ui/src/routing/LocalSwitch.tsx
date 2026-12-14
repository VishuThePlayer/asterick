import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { Link } from "react-router";

import { api, type RoutingState } from "../api";
import { Switch } from "../kit/arc/Switch";
import { Button } from "../ui/Button";
import { Dialog } from "../ui/Dialog";
import { useToast } from "../ui/Toast";
import { jobTitle } from "./words";

/**
 * Leaves the local model out of every route, and puts it back exactly as it was: no route is edited. It does not stop the model
 * process; the System section does that. Work that only the local model may do stops while it is off, and is listed before.
 */
export function LocalSwitch({ state }: { state: RoutingState }) {
  const queryClient = useQueryClient();
  const toast = useToast();
  const [asking, setAsking] = useState(false);
  const stops = state.jobs.filter((route) => route.needs_local).map((route) => jobTitle(route.job));
  const set = useMutation({
    mutationFn: (off: boolean) => api.routing.setLocal(off, state.revision),
    onSuccess: (next) => {
      queryClient.setQueryData(["routing"], next);
      setAsking(false);
      toast.show({ message: next.local_off ? "The local model is out of every route." : "The local model is back on its routes." });
    },
    onError: (error) => toast.show({ message: error.message, tone: "error" }),
  });
  return (
    <div className="local-switch">
      <Switch
        label="Local model"
        checked={!state.local_off}
        busy={set.isPending}
        onCheckedChange={(on) => (on ? set.mutate(false) : setAsking(true))}
        title={state.local_off ? "Off: no route calls the local model" : "On: routes may call the local model"}
      />
      <Dialog
        open={asking}
        onClose={() => setAsking(false)}
        title="Leave the local model out?"
        description="Every route skips it until you turn it back on. Your routes are not edited, and the model process keeps running."
        footer={
          <>
            <Button variant="ghost" onClick={() => setAsking(false)}>
              Keep it on
            </Button>
            <Button variant="primary" onClick={() => set.mutate(true)} loading={set.isPending}>
              Turn it off
            </Button>
          </>
        }
      >
        {stops.length > 0 && (
          <p className="quiet">
            These stop until it is back on, since their work may not leave this machine: <strong>{stops.join(", ")}</strong>.
          </p>
        )}
        <p className="quiet">
          To stop the model process itself, use{" "}
          <Link to={{ hash: "#system" }} onClick={() => setAsking(false)} className="route-link">
            Local model in System
          </Link>
          .
        </p>
      </Dialog>
    </div>
  );
}
