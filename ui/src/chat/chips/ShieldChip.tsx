import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ShieldCheck } from "lucide-react";
import { useRef, useState } from "react";

import { request } from "../../api";
import { Popover } from "../../kit/arc/Popover";
import "../parts/permission.css";
import type { ChipProps } from "./index";

type GrantRow = { id: number; kind: "read" | "write" | "command"; prefix: string; seconds_left: number | null };

const VERBS: Record<GrantRow["kind"], string> = { read: "Read in", write: "Edit in", command: "Run" };

function left(seconds: number | null): string {
  if (seconds === null) return "always";
  if (seconds < 60) return "under a minute left";
  const minutes = Math.round(seconds / 60);
  return minutes < 60 ? `${minutes} min left` : `${Math.floor(minutes / 60)} h ${minutes % 60} min left`;
}

/** The chat's live grants, each with the time it has left and a Revoke button. */
export function ShieldChip({ session, disabled }: ChipProps) {
  const chip = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const queryClient = useQueryClient();
  const key = ["chat-grants", session ?? 0];
  const grants = useQuery({
    queryKey: key,
    queryFn: () => request<GrantRow[]>(`/api/sessions/${session}/grants`),
    enabled: session !== null && open,
    refetchInterval: open ? 30_000 : false,
  });
  const revoke = useMutation({
    mutationFn: (grant: number) => request(`/api/sessions/${session}/grants/${grant}`, { method: "DELETE" }),
    onSettled: () => queryClient.invalidateQueries({ queryKey: key }),
  });
  const rows = grants.data ?? [];

  return (
    <>
      <button
        ref={chip}
        type="button"
        className="choice-chip"
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-label="Permissions"
        title="What this chat may do without asking"
        disabled={disabled || session === null}
        onClick={() => setOpen((was) => !was)}
      >
        <ShieldCheck aria-hidden />
        <span>Permissions</span>
      </button>
      <Popover open={open} onClose={() => setOpen(false)} anchor={chip} label="Permissions" className="choice-panel">
        <div className="choice-rows grant-rows">
          {grants.isLoading && <p className="choice-note">Reading the grants…</p>}
          {grants.error && <p className="choice-note error">{grants.error.message}</p>}
          {revoke.error && <p className="choice-note error">{revoke.error.message}</p>}
          {!grants.isLoading && !grants.error && rows.length === 0 && <p className="choice-note">Nothing is allowed beyond reading the working folder. Each edit asks.</p>}
          {rows.map((grant) => (
            <div key={grant.id} className="grant-row">
              <span>
                {VERBS[grant.kind]} {grant.prefix}: {left(grant.seconds_left)}
              </span>
              <button type="button" disabled={revoke.isPending} onClick={() => revoke.mutate(grant.id)}>
                Revoke
              </button>
            </div>
          ))}
        </div>
      </Popover>
    </>
  );
}
