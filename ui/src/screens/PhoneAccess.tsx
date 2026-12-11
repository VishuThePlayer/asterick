import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { jobsApi, type RemoteStatus } from "../jobs/api";
import { Button } from "../ui/Button";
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

  if (status.error) return <p className="error">The job engine did not answer: {status.error.message}</p>;
  if (!phone) return <p className="quiet">Checking…</p>;
  if (!phone.installed) {
    return (
      <p className="quiet">
        Cloudflare's tunnel client is not installed. In a terminal run <code>winget install Cloudflare.cloudflared</code>, then reopen this page.
      </p>
    );
  }

  return (
    <div className="phone-access">
      {phone.running && phone.url ? (
        <dl className="facts">
          <div><dt className="mono">Open on the phone</dt><dd><a href={phone.url} target="_blank" rel="noreferrer noopener">{phone.url.replace("https://", "")}</a></dd></div>
          <div><dt className="mono">Pairing code</dt><dd className="pairing-code-shown">{phone.code}</dd></div>
          <div><dt className="mono">Paired phones</dt><dd>{phone.devices}</dd></div>
        </dl>
      ) : (
        <p className="quiet">Off. Nothing on this laptop is reachable from outside.</p>
      )}
      <div className="settings-actions">
        {phone.running ? (
          <Button disabled={busy} loading={stop.isPending} onClick={() => stop.mutate()}>Turn off</Button>
        ) : (
          <Button variant="primary" disabled={busy} loading={start.isPending} onClick={() => start.mutate()}>Turn on phone access</Button>
        )}
        <Button variant="ghost" disabled={busy} loading={revoke.isPending} onClick={() => revoke.mutate()}>New code, sign phones out</Button>
      </div>
      <p className="quiet">
        The link changes each time you turn this on. A phone sees the X queue, fresh posts, job approvals and runs. It cannot reach the model controls, Comma, saved logins, these settings or the system view.
      </p>
    </div>
  );
}
