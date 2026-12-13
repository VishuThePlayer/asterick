import { useQueryClient } from "@tanstack/react-query";
import { useState } from "react";

import { relativeTime } from "../format";
import { Alert } from "../kit/arc/Alert";
import { Button } from "../ui/Button";
import { Dialog } from "../ui/Dialog";
import { useToast } from "../ui/Toast";
import { answerInteraction, type Job } from "./api";
import type { Pending } from "./hooks";
import { Screenshot } from "./Screenshot";

const hostOf = (url: string) => {
  try {
    return new URL(url).host.replace(/^www\./, "");
  } catch {
    return url;
  }
};

type Props = { item: Pending; job: Job | undefined };

/**
 * The last check before an application is sent. It is never swipeable: Submit asks again in a dialog whose
 * focus starts on Cancel, so a stray Enter cannot send anything.
 */
export function ApprovalCard({ item, job }: Props) {
  const { run, interaction } = item;
  const queryClient = useQueryClient();
  const toast = useToast();
  const [confirming, setConfirming] = useState(false);
  const [sending, setSending] = useState<"submit" | "decline" | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const role = job?.title ?? run.title.replace(/^Apply:\s*/, "");
  const company = job?.companyName ?? "the employer";

  const decide = async (submit: boolean) => {
    setSending(submit ? "submit" : "decline");
    setFailure(null);
    try {
      await answerInteraction(run.id, interaction.id, submit, "");
      setConfirming(false);
      toast.show({ message: submit ? `Submitting to ${company}` : "Declined. Nothing was sent." });
      await queryClient.invalidateQueries({ queryKey: ["job-engine", "runs"] });
    } catch (error) {
      setFailure(error instanceof Error ? error.message : "Could not answer.");
    } finally {
      setSending(null);
    }
  };

  return (
    <article className="job-approval" aria-label={`Approval: ${role}`}>
      <header className="job-approval-head">
        <h3 className="job-card-title">{role}</h3>
        <p className="job-card-meta">
          <span className="job-approval-waits">
            <i aria-hidden="true" />
            Filled in and waiting {relativeTime(interaction.createdAt).replace(" ago", "")}
          </span>
          {[job?.companyName, job ? hostOf(job.applyUrl ?? job.canonicalUrl) : ""].filter(Boolean).map((part) => ` · ${part}`)}
        </p>
      </header>
      <div className="job-approval-body">
        <Screenshot runId={run.id} live />
        <div className="job-approval-detail">
          <p className="panel-heading">What the agent will do</p>
          <p className="posting">{interaction.prompt}</p>
        </div>
      </div>
      <Alert tone="danger" open={failure !== null} title={failure ?? ""} />
      <footer className="job-approval-foot">
        <Button loading={sending === "decline"} disabled={sending !== null} onClick={() => void decide(false)}>
          Decline
        </Button>
        <Button variant="primary" disabled={sending !== null} onClick={() => setConfirming(true)}>
          Submit application
        </Button>
      </footer>
      <Dialog
        open={confirming}
        onClose={() => setConfirming(false)}
        title={`Submit to ${company} for ${role}?`}
        description="This sends the application and cannot be undone."
        footer={
          <>
            <Button data-autofocus disabled={sending !== null} onClick={() => setConfirming(false)}>
              Cancel
            </Button>
            <Button variant="primary" loading={sending === "submit"} onClick={() => void decide(true)}>
              Submit
            </Button>
          </>
        }
      />
    </article>
  );
}
