import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";

import { jobsApi, type RemoteStatus } from "../jobs/api";
import { Alert } from "../kit/arc/Alert";
import { useIsRemote } from "../shell/authSession";
import { Button } from "../ui/Button";
import { CodeInput } from "../ui/CodeInput";
import { Select } from "../ui/Field";
import { Skeleton } from "../ui/Skeleton";
import { StatusChip } from "../ui/Status";
import { useToast } from "../ui/Toast";

const KEY = ["job-engine", "remote"];

const SHOW_HOURS = [1, 2, 4, 8];
const clock = (at: number) => new Date(at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", hour12: false });

/** Turns the tunnel on and off and shows the link and the pairing code. Nothing on the tunnel can do any of this itself. */
export function PhoneAccess() {
  // A remote browser never sees the code or the controls; the server refuses them anyway.
  if (useIsRemote()) {
    return (
      <p className="quiet laptop-only" aria-disabled="true">
        Laptop only. Phone access and show mode are started, ended and re-paired on the laptop.
      </p>
    );
  }
  return <PhoneAccessControls />;
}

function PhoneAccessControls() {
  const toast = useToast();
  const queryClient = useQueryClient();
  const status = useQuery({ queryKey: KEY, queryFn: jobsApi.remoteStatus, retry: false, refetchInterval: (query) => (query.state.data?.show ? 15_000 : false) });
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
      <ShowMode show={phone.show ?? null} url={phone.url} change={change} />
      <p className="settings-foot">
        The link changes each time you turn this on. A phone sees the X queue, fresh posts, job approvals and runs. It cannot reach the model controls, Comma, saved logins, these settings or the system view.
      </p>
    </div>
  );
}

type Change = (action: () => Promise<RemoteStatus>) => {
  mutationFn: () => Promise<RemoteStatus>;
  onSuccess: (next: RemoteStatus) => void;
  onError: (error: Error) => void;
};

/**
 * Show mode: the whole desktop app in another browser for a few hours, with its own 12-character
 * code. Only the tunnel controls, saved secrets and test routes stay on the laptop.
 */
function ShowMode({ show, url, change }: { show: RemoteStatus["show"]; url: string | null; change: Change }) {
  const [hours, setHours] = useState(2);
  const start = useMutation(change(() => jobsApi.startShow(hours)));
  const end = useMutation(change(jobsApi.endShow));
  const busy = start.isPending || end.isPending;

  return (
    <div className="phone-access show-mode">
      <h3 className="section-title">Show mode</h3>
      <p className="quiet">
        Open the full desktop app in another browser, for example in the office. It has full control of this laptop except these settings, saved secrets and test routes, so share the code with no one.
      </p>
      {show && url ? (
        <>
          <p className="model-line">
            <StatusChip status="running" label={`On until ${clock(show.endsAt)}. ${show.devices} ${show.devices === 1 ? "browser" : "browsers"} signed in.`} />
          </p>
          <dl className="phone-facts">
            <div>
              <dt>Open</dt>
              <dd>
                <a className="link" href={url} target="_blank" rel="noreferrer noopener">
                  {url.replace("https://", "")}
                </a>
              </dd>
            </div>
            <div>
              <dt>Show code</dt>
              <dd>
                <CodeInput label="Show code" value={show.code} length={Math.max(show.code.length, 1)} readOnly size="sm" />
              </dd>
            </div>
          </dl>
          {show.log.length > 0 && (
            <details>
              <summary className="quiet">Activity ({show.log.length})</summary>
              <ul className="show-log">
                {show.log
                  .slice()
                  .reverse()
                  .map((entry) => (
                    <li key={`${entry.at}-${entry.event}-${entry.action ?? ""}`}>
                      {clock(entry.at)} {entry.event}
                      {entry.ip ? ` from ${entry.ip}` : ""}
                      {entry.action ? `: ${entry.action}` : ""}
                    </li>
                  ))}
              </ul>
            </details>
          )}
          <div className="settings-actions">
            <Button variant="primary" disabled={busy} loading={end.isPending} onClick={() => end.mutate()} title="Signs every show-mode browser out at once">
              End now
            </Button>
          </div>
        </>
      ) : (
        <div className="settings-actions">
          <label className="quiet">
            Ends after{" "}
            <Select aria-label="Show mode length" value={hours} onChange={(event) => setHours(Number(event.target.value))}>
              {SHOW_HOURS.map((option) => (
                <option key={option} value={option}>
                  {option} h
                </option>
              ))}
            </Select>
          </label>
          <Button disabled={busy} loading={start.isPending} onClick={() => start.mutate()}>
            Start show mode
          </Button>
        </div>
      )}
    </div>
  );
}
