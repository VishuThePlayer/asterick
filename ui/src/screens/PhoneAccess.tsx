import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { jobsApi, type RemoteStatus } from "../jobs/api";
import { Alert } from "../kit/arc/Alert";
import { Button } from "../ui/Button";
import { CodeInput } from "../ui/CodeInput";
import { Skeleton } from "../ui/Skeleton";
import { StatusChip } from "../ui/Status";
import { useToast } from "../ui/Toast";

const KEY = ["job-engine", "remote"];

/** Turns the tunnel on and off and shows the link and the pairing code. The phone cannot do any of this itself. */
export function PhoneAccess() {
  const toast = useToast();
  const queryClient = useQueryClient();
  const status = useQuery({ queryKey: KEY, queryFn: jobsApi.remoteStatus, retry: false });
  const change = (action: () => Promise<RemoteStatus>) => ({
    mutationFn: action,
    onSuccess: (next: RemoteStatus) => queryClient.setQueryData(KEY, next),
    onError: (error: Error) => toast.show({ message: error.message, tone: "error" }),
  });
  const start = useMutation(change(jobsApi.startRemote));
  const stop = useMutation(change(jobsApi.stopRemote));
  const revoke = useMutation(change(jobsApi.revokeRemote));
  const busy = start.isPending || stop.isPending || revoke.isPending;
  const phone = status.data;

  if (status.error) {
    return (
      <Alert
        tone="danger"
        title={`The job engine did not answer: ${status.error.message}`}
        action={
          <Button size="sm" variant="ghost" onClick={() => void status.refetch()}>
            Try again
          </Button>
        }
      />
    );
  }
  if (!phone) {
    return (
      <div className="phone-access" aria-busy="true" aria-label="Loading">
        <Skeleton width={220} height={16} />
        <Skeleton width={160} height={32} />
      </div>
    );
  }
  if (!phone.installed) {
    return (
      <p className="quiet">
        Cloudflare's tunnel client is not installed. In a terminal run <code>winget install Cloudflare.cloudflared</code>, then reopen this page.
      </p>
    );
  }
  const on = phone.running && phone.url;

  return (
    <div className="phone-access">
      <p className="model-line">
        <StatusChip status={on ? "running" : "stopped"} label={on ? "On. A phone with the link and the code can pair." : "Off. Nothing on this laptop is reachable from outside."} />
      </p>
      {on && phone.url && (
        <dl className="phone-facts">
          <div>
            <dt>Open on the phone</dt>
            <dd>
              <a className="link" href={phone.url} target="_blank" rel="noreferrer noopener">
                {phone.url.replace("https://", "")}
              </a>
            </dd>
          </div>
          <div>
            <dt>Then type this code</dt>
            <dd>
              <CodeInput label="Pairing code" value={phone.code} length={Math.max(phone.code.length, 1)} readOnly size="sm" />
            </dd>
          </div>
        </dl>
      )}
      <div className="settings-actions">
        {phone.running ? (
          <Button disabled={busy} loading={stop.isPending} onClick={() => stop.mutate()}>
            Turn off
          </Button>
        ) : (
          <Button variant="primary" disabled={busy} loading={start.isPending} onClick={() => start.mutate()}>
            Turn on phone access
          </Button>
        )}
        <Button variant="ghost" disabled={busy} loading={revoke.isPending} onClick={() => revoke.mutate()} title="Makes a new pairing code and signs every paired phone out">
          New code, sign phones out
        </Button>
        <span className="phone-paired">
          {phone.devices} {phone.devices === 1 ? "phone" : "phones"} paired
        </span>
      </div>
      <p className="settings-foot">
        The link changes each time you turn this on. A phone sees the X queue, fresh posts, job approvals and runs. It cannot reach the model controls, Comma, saved logins, these settings or the system view.
      </p>
    </div>
  );
}
