import { useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { Link } from "react-router";

import { Alert } from "../kit/arc/Alert";
import { Button, buttonClass } from "../ui/Button";
import { CodeInput } from "../ui/CodeInput";
import { Dialog } from "../ui/Dialog";
import { Input } from "../ui/Field";
import { SecureInput } from "../ui/SecureInput";
import { Sheet } from "../ui/Sheet";
import { useToast } from "../ui/Toast";
import { useMediaQuery } from "../ui/useMediaQuery";
import { answerInteraction } from "./api";
import { isApproval, type Pending } from "./hooks";
import { actionLabel } from "./pending";
import { Screenshot } from "./Screenshot";

const OTP_LENGTH = 6;
const PHONE = "(max-width: 639px)";

/** The one button for a prompt: approvals are decided in the queue, every other prompt opens here. */
export function HandoffAction({ item, variant = "secondary" }: { item: Pending; variant?: "primary" | "secondary" }) {
  const [open, setOpen] = useState(false);
  const phone = useMediaQuery(PHONE);
  if (isApproval(item)) {
    return <Link to="/jobs" className={buttonClass({ variant, size: "sm" })}>{actionLabel(item)}</Link>;
  }
  const title = item.run.title;
  const form = <HandoffForm item={item} onClose={() => setOpen(false)} />;
  return (
    <>
      <Button size="sm" variant={variant} onClick={() => setOpen(true)}>{actionLabel(item)}</Button>
      {phone ? (
        <Sheet open={open} onClose={() => setOpen(false)} title={title} side="bottom">{form}</Sheet>
      ) : (
        <Dialog open={open} onClose={() => setOpen(false)} title={title}>{form}</Dialog>
      )}
    </>
  );
}

type Phase = "ready" | "sending" | "refused";

/**
 * Mounted only while the dialog is open, so what was typed is gone when it closes. The value goes to the engine in
 * one request and is cleared whether or not it was accepted; it is never in a query, a log, the URL or the stream.
 */
function HandoffForm({ item, onClose }: { item: Pending; onClose: () => void }) {
  const { run, interaction } = item;
  const queryClient = useQueryClient();
  const toast = useToast();
  const [value, setValue] = useState("");
  const [phase, setPhase] = useState<Phase>("ready");
  const secret = interaction.kind === "secret";
  const otp = secret && interaction.secretKind === "otp";
  const sending = phase === "sending";
  const ready = interaction.kind === "human" || value.trim().length >= (otp ? OTP_LENGTH : 1);

  const send = async (ok: boolean) => {
    setPhase("sending");
    try {
      await answerInteraction(run.id, interaction.id, ok, value);
      void queryClient.invalidateQueries({ queryKey: ["job-engine", "runs"] });
      toast.show({ message: secret ? "Sent to the form in your browser" : "Sent" });
      onClose();
    } catch {
      setPhase("refused");
    } finally {
      setValue("");
    }
  };

  return (
    <form
      className="handoff"
      onSubmit={(event) => {
        event.preventDefault();
        if (ready && !sending) void send(true);
      }}
    >
      <p className="quiet">{interaction.prompt}</p>
      {interaction.kind === "human" && <Screenshot runId={run.id} live />}
      {otp && <CodeInput label="One-time code" length={OTP_LENGTH} value={value} onChange={setValue} disabled={sending} invalid={phase === "refused"} autoFocus />}
      {secret && !otp && <SecureInput label={interaction.secretKind === "username" ? "Username" : "Password"} value={value} onChange={(event) => setValue(event.target.value)} disabled={sending} invalid={phase === "refused"} autoFocus />}
      {interaction.kind === "question" && <Input aria-label="Your answer" value={value} onChange={(event) => setValue(event.target.value)} disabled={sending} autoFocus />}
      <Alert tone="danger" open={phase === "refused"} title="Not accepted. Try again." />
      {secret && <p className="handoff-note">Sent only to the form in your browser. Never stored in chat or shown to the model.</p>}
      <div className="handoff-actions">
        <Button variant="ghost" disabled={sending} onClick={onClose}>Cancel</Button>
        <Button type="submit" variant="primary" loading={sending} disabled={!ready}>
          {interaction.kind === "human" ? "I've solved it" : "Send"}
        </Button>
      </div>
    </form>
  );
}
