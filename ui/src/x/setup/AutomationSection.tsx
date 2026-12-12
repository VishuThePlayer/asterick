import { useMutation, useQueryClient } from "@tanstack/react-query";
import { FlaskConical, Save } from "lucide-react";
import { useState } from "react";
import { Link } from "react-router";

import { api, isMissingRoute, type Autopilot, type AutopilotChannelName } from "../../api";
import { Button } from "../../ui/Button";
import { Chip } from "../../ui/Chip";
import { EmptyState } from "../../ui/EmptyState";
import { Input } from "../../ui/Field";
import { SkeletonList } from "../../ui/Skeleton";
import { useToast } from "../../ui/Toast";
import { useAutopilot } from "../hooks";
import { CHANNEL_WORD, limitValues, MODE_WORD, modeOf, nest, REPLY_KINDS, type LimitGroup, type LimitValue } from "../pilot";
import { KIND_LABEL } from "../ReplyItem";

const GROUPS: { group: LimitGroup; title: string; note: string }[] = [
  { group: "Caps", title: "Caps", note: "The most that goes out. Auto stops itself at the day's cap." },
  { group: "Hours", title: "Hours", note: "Your clock. Nothing is sent or read outside them." },
  { group: "Kinds", title: "Kinds", note: "What Auto may send by itself." },
  { group: "Gap", title: "Gap", note: "The wait between two sends." },
  { group: "Reach", title: "Reach", note: "Which posts are worth a reply." },
];

type Edits = Record<string, string | string[]>;

/** Why a typed value cannot be saved, or null. A value may never pass its ceiling. */
function problem(row: LimitValue, typed: string | string[]): string | null {
  if (row.field.kind === "int") {
    const number = Number(typed);
    if (typeof typed !== "string" || typed.trim() === "" || !Number.isInteger(number) || number < 0) return "A whole number";
    if (typeof row.ceiling === "number" && number > row.ceiling) return `At most ${row.ceiling}`;
  }
  if (row.field.kind === "time" && (typeof typed !== "string" || !/^([01]\d|2[0-4]):[0-5]\d$/.test(typed))) return "A time, like 09:30";
  return null;
}

/** The limits Auto works inside, each at or below its ceiling; whether this is a dry run; and each channel's state. */
export function AutomationSection() {
  const { data, error, isLoading, refetch } = useAutopilot();
  if (isLoading) return <SkeletonList rows={4} height={44} />;
  if (!data) {
    return (
      <EmptyState title="The automation settings could not load" action={<Button onClick={() => void refetch()}>Try again</Button>}>
        {error?.message}
      </EmptyState>
    );
  }
  return (
    <>
      <div className="setup-facts">
        <ChannelFact channel="replies" data={data} />
        <ChannelFact channel="posts" data={data} />
        <div className="setup-fact" data-tone={data.dry_run ? "info" : undefined}>
          <span className="mono">Dry run</span>
          <strong>
            <FlaskConical aria-hidden="true" /> {data.dry_run === undefined ? "Not on this server" : data.dry_run ? "On" : "Off"}
          </strong>
          <span className="quiet">
            {data.dry_run
              ? "Every press is skipped and logged as what would have happened. Nothing reaches X."
              : data.dry_run === undefined
                ? "The dry run comes with the new server build."
                : "Presses are real. Turn it on with dry_run = true under [autopilot] in asterick.toml, then restart."}
          </span>
        </div>
      </div>
      <Limits key={JSON.stringify(data.limits ?? null)} data={data} />
    </>
  );
}

/** One channel's mode, and its pause with Resume. The mode itself is changed on Today. */
function ChannelFact({ channel, data }: { channel: AutopilotChannelName; data: Autopilot }) {
  const queryClient = useQueryClient();
  const toast = useToast();
  const state = data[channel];
  const resume = useMutation({
    mutationFn: () => api.resumeAutopilot(channel),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["autopilot"] }),
    onError: (failure) => toast.show({ message: failure.message, tone: "error" }),
  });
  return (
    <div className="setup-fact" data-tone={state.paused ? "attention" : undefined}>
      <span className="mono">{CHANNEL_WORD[channel]}</span>
      <strong>{!state.configured ? "Off in asterick.toml" : state.paused ? "Paused" : MODE_WORD[modeOf(data, channel)]}</strong>
      {state.paused ? (
        <>
          <span className="quiet">Paused itself: {state.paused}</span>
          <Button size="sm" loading={resume.isPending} onClick={() => resume.mutate()}>
            Resume
          </Button>
        </>
      ) : (
        <span className="quiet">
          The mode is set on{" "}
          <Link className="link" to="/x">
            Today
          </Link>
          .
        </span>
      )}
    </div>
  );
}

function Limits({ data }: { data: Autopilot }) {
  const queryClient = useQueryClient();
  const toast = useToast();
  const rows = limitValues(data);
  const [edits, setEdits] = useState<Edits>({});
  const editable = rows.some((row) => row.editable);
  const changed = rows.filter((row) => edits[row.field.path] !== undefined && String(edits[row.field.path]) !== String(row.value));
  const invalid = changed.some((row) => problem(row, edits[row.field.path]!) !== null);
  const save = useMutation({
    mutationFn: () =>
      api.setAutopilotLimits(
        nest(changed.map((row) => [row.field.path, row.field.kind === "int" ? Number(edits[row.field.path]) : edits[row.field.path]])),
      ),
    onSuccess: () => {
      toast.show({ message: "Limits saved.", duration: 4000 });
      setEdits({});
      return queryClient.invalidateQueries({ queryKey: ["autopilot"] });
    },
    onError: (failure) =>
      toast.show({ message: isMissingRoute(failure) ? "This server cannot change limits yet. They come from asterick.toml until the new build runs." : failure.message, tone: "error" }),
  });

  return (
    <form
      className="limits"
      onSubmit={(event) => {
        event.preventDefault();
        if (changed.length > 0 && !invalid) save.mutate();
      }}
    >
      {!editable && (
        <p className="limits-note" role="note">
          Read-only on this server: these come from asterick.toml. The new build lets you set them here, at or below the file's ceilings.
        </p>
      )}
      {GROUPS.map(({ group, title, note }) => {
        const mine = rows.filter((row) => row.field.group === group);
        if (mine.length === 0) return null;
        return (
          <fieldset key={group} className="limit-group">
            <legend>
              <span className="limit-group-title">{title}</span>
              <span className="quiet">{note}</span>
            </legend>
            {mine.map((row) => (
              <LimitRow key={row.field.path} row={row} typed={edits[row.field.path]} onType={(value) => setEdits((all) => ({ ...all, [row.field.path]: value }))} />
            ))}
          </fieldset>
        );
      })}
      {editable && (
        <div className="limits-foot">
          <span className="quiet">A ceiling is set in asterick.toml. Raising one takes a file edit and a restart.</span>
          <Button variant="ghost" disabled={changed.length === 0} onClick={() => setEdits({})}>
            Reset
          </Button>
          <Button type="submit" variant="primary" icon={Save} loading={save.isPending} disabled={changed.length === 0 || invalid}>
            Save {changed.length > 0 ? `${changed.length} ${changed.length === 1 ? "change" : "changes"}` : "limits"}
          </Button>
        </div>
      )}
    </form>
  );
}

function LimitRow({ row, typed, onType }: { row: LimitValue; typed: string | string[] | undefined; onType: (value: string | string[]) => void }) {
  const { field, value, ceiling, editable } = row;
  const id = `limit-${field.path.replace(/\W/g, "-")}`;
  const wrong = typed === undefined ? null : problem(row, typed);
  if (field.kind === "kinds") {
    const on = (typed as string[] | undefined) ?? (Array.isArray(value) ? value : []);
    const allowed = Array.isArray(ceiling) ? ceiling : null;
    return (
      <div className="limit-row">
        <span className="limit-label" id={id}>
          {field.label}
        </span>
        <span className="limit-kinds" role="group" aria-labelledby={id}>
          {REPLY_KINDS.map((kind) => {
            const barred = allowed !== null && !allowed.includes(kind);
            return (
              <label key={kind} className="limit-kind" data-on={on.includes(kind) ? "true" : undefined} title={barred ? "asterick.toml keeps this kind draft-only" : undefined}>
                <input
                  type="checkbox"
                  checked={on.includes(kind)}
                  disabled={!editable || barred}
                  onChange={(event) => onType(event.target.checked ? [...on, kind] : on.filter((other) => other !== kind))}
                />
                {KIND_LABEL[kind] ?? kind}
              </label>
            );
          })}
        </span>
        <span className="limit-note mono">{field.hint}</span>
      </div>
    );
  }
  return (
    <div className="limit-row">
      <label className="limit-label" htmlFor={id}>
        {field.label}
      </label>
      <span className="limit-input">
        <Input
          id={id}
          type={field.kind === "time" ? "time" : "number"}
          inputMode={field.kind === "int" ? "numeric" : undefined}
          min={field.kind === "int" ? 0 : undefined}
          max={typeof ceiling === "number" ? ceiling : undefined}
          value={(typed as string | undefined) ?? String(value)}
          readOnly={!editable}
          invalid={wrong !== null}
          aria-describedby={`${id}-note`}
          onChange={(event) => onType(event.target.value)}
        />
        {field.unit && <span className="mono">{field.unit}</span>}
      </span>
      <span id={`${id}-note`} className="limit-note mono">
        {wrong ? <span className="over">{wrong}</span> : ceiling !== undefined && ceiling !== null && !Array.isArray(ceiling) ? <Chip tone="outline">ceiling {String(ceiling)}</Chip> : null}
        {field.hint && <span>{field.hint}</span>}
      </span>
    </div>
  );
}
