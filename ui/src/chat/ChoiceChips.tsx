import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ChevronDown, Lock } from "lucide-react";
import { motion } from "motion/react";
import { useRef, useState } from "react";
import { Link } from "react-router";

import { api, type CapLine, type ChatChoice, type ChatModel, type Thinking } from "../api";
import { Popover, popoverRow } from "../kit/arc/Popover";
import { SegmentedControl } from "../kit/arc/SegmentedControl";
import { Switch } from "../kit/arc/Switch";

export const AUTO_CHOICE: ChatChoice = { model: "auto", thinking: "off", private: false };

type Props = {
  choice: ChatChoice;
  onChange: (change: Partial<ChatChoice>) => void;
  /** The chat already holds messages, so unlocking it asks first. */
  hasMessages?: boolean;
  disabled?: boolean;
};

/** "3 of 20 today", or nothing when the model has no cap here. */
export function capText(cap: CapLine | null): string | null {
  if (!cap) return null;
  return `${cap.used} of ${cap.limit} ${cap.window === "day" ? "today" : "this hour"}`;
}

function thinkingLabel(level: Thinking, levels: Thinking[]): string {
  // A model that only turns thinking off and on (the local one) shows On for its one level.
  if (level === "high" && !levels.includes("low")) return "On";
  return level === "off" ? "Off" : level === "low" ? "Low" : "High";
}

/** The row under the chat box: the model, its thinking level, and the lock to this machine. */
export function ChoiceChips({ choice, onChange, hasMessages = false, disabled = false }: Props) {
  const models = useQuery({ queryKey: ["chat-models"], queryFn: api.chatModels, staleTime: 15_000 });
  const [open, setOpen] = useState(false);
  const chip = useRef<HTMLButtonElement>(null);
  const rows = models.data ?? [];
  const picked = rows.find((row) => row.id === choice.model);
  const levels = choice.private || !picked ? [] : picked.thinking;
  const thinking = levels.includes(choice.thinking) ? choice.thinking : (levels[0] ?? "off");
  const name = choice.private ? "GLM (this machine)" : choice.model === "auto" ? "Auto" : (picked?.label ?? choice.model);

  const lock = (on: boolean) => {
    if (!on && hasMessages && !window.confirm("Unlock this chat? Its earlier messages will be sent to the model you pick, which may be a cloud model.")) return;
    onChange({ private: on });
  };

  return (
    <div className="choice-chips" role="group" aria-label="Chat settings">
      <button
        ref={chip}
        type="button"
        className="choice-chip"
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-label={`Model: ${name}`}
        disabled={disabled || choice.private}
        title={choice.private ? "Locked to this machine: only GLM answers" : picked && !picked.available ? (picked.why_not ?? undefined) : undefined}
        onClick={() => setOpen((was) => !was)}
      >
        {choice.private && <Lock aria-hidden />}
        <span>{name}</span>
        {picked && capText(picked.cap) && <span className="choice-cap">{capText(picked.cap)}</span>}
        <ChevronDown aria-hidden />
      </button>
      <Popover open={open} onClose={() => setOpen(false)} anchor={chip} label="Pick a model" className="choice-panel">
        <ModelRows
          rows={rows}
          loading={models.isLoading}
          error={models.error?.message}
          current={choice.model}
          onPick={(model) => {
            setOpen(false);
            onChange({ model });
          }}
        />
      </Popover>
      {levels.length > 0 && (
        <SegmentedControl<Thinking>
          size="sm"
          label="Thinking"
          className="choice-thinking"
          value={thinking}
          options={levels.map((level) => ({ value: level, label: thinkingLabel(level, levels) }))}
          onValueChange={(level) => onChange({ thinking: level })}
        />
      )}
      <Switch className="choice-lock" label="Private" checked={choice.private} disabled={disabled} onCheckedChange={lock} title="Lock this chat to the local model: nothing in it leaves this machine" />
    </div>
  );
}

function ModelRows({ rows, loading, error, current, onPick }: { rows: ChatModel[]; loading: boolean; error?: string; current: string; onPick: (model: string) => void }) {
  const [capping, setCapping] = useState<string | null>(null);
  if (loading) return <p className="choice-note">Reading the models…</p>;
  if (error) return <p className="choice-note error">Could not read the models: {error}</p>;
  const groups = [...new Set(rows.map((row) => row.group))];
  return (
    <div className="choice-rows">
      <motion.button variants={popoverRow} type="button" className="choice-row" aria-pressed={current === "auto"} onClick={() => onPick("auto")}>
        <span className="choice-row-name">Auto</span>
        <span className="choice-row-line">Walks the chat route; a model that is down or full hands over to the next</span>
      </motion.button>
      {groups.map((group) => (
        <section key={group} className="choice-group" aria-label={group}>
          <h3 className="choice-group-name">{group}</h3>
          {rows
            .filter((row) => row.group === group)
            .map((row) => (
              <div key={row.id} className="choice-row-wrap">
                <motion.button
                  variants={popoverRow}
                  type="button"
                  className="choice-row"
                  aria-pressed={current === row.id}
                  disabled={!row.available}
                  onClick={() => onPick(row.id)}
                >
                  <span className="choice-row-name">{row.label}</span>
                  <span className="choice-row-line">
                    {row.available ? (capText(row.cap) ?? "No cap") : row.why_not}
                    {row.tools === "none" ? " · without tools" : ""}
                  </span>
                  {row.hint && <span className="choice-row-line">{row.hint}</span>}
                </motion.button>
                <button type="button" className="choice-cap-edit" aria-expanded={capping === row.id} aria-label={`Cap for ${row.label}`} onClick={() => setCapping((was) => (was === row.id ? null : row.id))}>
                  Cap
                </button>
                {capping === row.id && <CapForm step={row.id} onDone={() => setCapping(null)} />}
              </div>
            ))}
        </section>
      ))}
      {rows.some((row) => row.group === "Local" && !row.available) && (
        <p className="choice-note">
          <Link className="link" to="/settings#system">
            Start GLM
          </Link>
        </p>
      )}
    </div>
  );
}

const asLimit = (text: string): number | null => {
  const value = Number.parseInt(text, 10);
  return Number.isFinite(value) && value >= 0 ? value : null;
};

/** Per-day and per-hour limits on a model's chat calls; both empty removes the cap. */
function CapForm({ step, onDone }: { step: string; onDone: () => void }) {
  const queryClient = useQueryClient();
  const caps = useQuery({ queryKey: ["chat-caps"], queryFn: api.chatCaps });
  const set = caps.data?.find((cap) => cap.step === step);
  const [day, setDay] = useState(set?.per_day?.toString() ?? "");
  const [hour, setHour] = useState(set?.per_hour?.toString() ?? "");
  const save = useMutation({
    mutationFn: () => api.setChatCap({ step, per_day: asLimit(day), per_hour: asLimit(hour) }),
    onSuccess: async () => {
      await Promise.all([queryClient.invalidateQueries({ queryKey: ["chat-caps"] }), queryClient.invalidateQueries({ queryKey: ["chat-models"] })]);
      onDone();
    },
  });
  return (
    <form
      className="choice-cap-form"
      onSubmit={(event) => {
        event.preventDefault();
        save.mutate();
      }}
    >
      <label>
        Per day <input inputMode="numeric" value={day} placeholder="none" onChange={(event) => setDay(event.target.value)} />
      </label>
      <label>
        Per hour <input inputMode="numeric" value={hour} placeholder="none" onChange={(event) => setHour(event.target.value)} />
      </label>
      <button type="submit" className="choice-cap-edit" disabled={save.isPending}>
        Save
      </button>
      {save.error && <span className="error">{save.error.message}</span>}
      <span className="choice-row-line">Counts chat calls only. Empty means no cap.</span>
    </form>
  );
}
