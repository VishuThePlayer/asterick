import { useQuery } from "@tanstack/react-query";
import { useRef, useState } from "react";

import { api, type ChatModel, type Message } from "../../api";
import { Meter } from "../../kit/arc/Meter";
import { Popover } from "../../kit/arc/Popover";
import { modelName } from "../../modelNames";
import "../parts/permission.css";
import type { ChipProps } from "./index";

const windowWord = (cap: NonNullable<ChatModel["cap"]>) => (cap.window === "day" ? "today" : "this hour");

/** This chat's replies by the model that finished each, newest model first. */
function repliesByModel(messages: Message[]): [string, number][] {
  const counts = new Map<string, number>();
  for (const message of messages) {
    if (message.role !== "user" && message.role !== "system" && message.reply) counts.set(message.reply.model, (counts.get(message.reply.model) ?? 0) + 1);
  }
  return [...counts].reverse();
}

/** The picked model's calls against its cap, as a bar; a popover with every model's cap and this chat's replies. */
export function MeterChip({ session, choice }: ChipProps) {
  const chip = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  // The same query as the model picker, refreshed after every reply.
  const models = useQuery({ queryKey: ["chat-models"], queryFn: api.chatModels, staleTime: 15_000 });
  const messages = useQuery({ queryKey: ["messages", session], queryFn: () => api.messages(session as number), enabled: session !== null && open });
  const rows = models.data ?? [];
  const picked = choice.private ? rows.find((row) => row.id === "glm") : rows.find((row) => row.id === choice.model);
  const cap = picked?.cap ?? null;
  const capped = rows.filter((row) => row.cap);
  const replies = repliesByModel(messages.data ?? []);
  const name = picked ? modelName(picked.id) : "Auto";

  return (
    <>
      <button
        ref={chip}
        type="button"
        className="choice-chip"
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-label={cap ? `${name}: ${Math.max(cap.limit - cap.used, 0)} calls left ${windowWord(cap)}` : "Model caps"}
        title={cap ? `${Math.max(cap.limit - cap.used, 0)} calls left ${windowWord(cap)}` : `${name} has no cap here`}
        onClick={() => setOpen((was) => !was)}
      >
        {cap ? <Meter segments={[{ id: "used", label: "used", value: cap.used }]} limit={cap.limit} label={windowWord(cap)} width={40} /> : <span>No cap</span>}
      </button>
      <Popover open={open} onClose={() => setOpen(false)} anchor={chip} label="Model caps" className="choice-panel">
        <div className="choice-rows grant-rows">
          {models.isLoading && <p className="choice-note">Reading the caps…</p>}
          {models.error && <p className="choice-note error">{models.error.message}</p>}
          <h3 className="choice-group-name">Caps</h3>
          {!models.isLoading && capped.length === 0 && <p className="choice-note">No model has a cap. Set one with Cap in the model picker.</p>}
          {capped.map((row) =>
            row.cap ? (
              <div key={row.id} className="grant-row">
                <span>{modelName(row.id)}</span>
                <span>
                  {Math.max(row.cap.limit - row.cap.used, 0)} left · {row.cap.used} of {row.cap.limit} {windowWord(row.cap)}
                </span>
              </div>
            ) : null,
          )}
          <h3 className="choice-group-name">This chat</h3>
          {session === null && <p className="choice-note">No replies yet.</p>}
          {session !== null && messages.isLoading && <p className="choice-note">Reading the chat…</p>}
          {session !== null && messages.data && replies.length === 0 && <p className="choice-note">No replies yet.</p>}
          {replies.map(([model, count]) => (
            <div key={model} className="grant-row">
              <span>{modelName(model)}</span>
              <span>
                {count} {count === 1 ? "reply" : "replies"}
              </span>
            </div>
          ))}
        </div>
      </Popover>
    </>
  );
}
