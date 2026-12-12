import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Save } from "lucide-react";
import { useState } from "react";
import { Link } from "react-router";

import { api, ApiError, isMissingRoute, type Autopilot, type AutopilotChannelName } from "../../api";
import { Button } from "../../ui/Button";
import { EmptyState } from "../../ui/EmptyState";
import { Input } from "../../ui/Field";
import { SkeletonList } from "../../ui/Skeleton";
import { useToast } from "../../ui/Toast";
import { useAutopilot } from "../hooks";
import { CHANNEL_WORD, limitValues, MODE_WORD, modeOf, nest, REPLY_KINDS, type LimitGroup, type LimitValue } from "../pilot";
import { KIND_LABEL } from "../ReplyItem";

const GROUPS: { group: LimitGroup; title: string; note: string }[] = [
  { group: "Caps", title: "How much", note: "The most that goes out. Auto stops itself at the day's cap." },
  { group: "Hours", title: "When", note: "Your clock. Nothing is sent outside these hours." },
  { group: "Kinds", title: "What Auto may send", note: "Anything else still comes to you as a draft." },
  { group: "Gap", title: "How far apart", note: "The wait between two sends." },
  { group: "Reach", title: "Which posts", note: "What makes a post worth a reply." },
];

type Edits = Record<string, string | string[]>;

/** "at most 2", "at least 20": the side of a limit its ceiling in asterick.toml bounds. */
function ceilingWord(row: LimitValue): string | null {
  const { ceiling, field } = row;
  if (ceiling === undefined || ceiling === null || Array.isArray(ceiling) || !field.bound) return null;
  if (field.kind === "time") return field.bound === "least" ? `not before ${String(ceiling)}` : `not after ${String(ceiling)}`;
  return `${field.bound === "least" ? "at least" : "at most"} ${String(ceiling)}`;
}

/** Why a typed value cannot be saved, or null. A value may never be looser than its ceiling; the server checks the same and answers 422. */
function problem(row: LimitValue, typed: string | string[]): string | null {
  const { field, ceiling } = row;
  if (field.kind === "int" || field.kind === "score") {
    const number = Number(typed);
    if (typeof typed !== "string" || typed.trim() === "" || !Number.isFinite(number) || number < 0) return "A number";
    if (field.kind === "int" && !Number.isInteger(number)) return "A whole number";
    if (typeof ceiling === "number" && field.bound === "most" && number > ceiling) return `At most ${ceiling}`;
    if (typeof ceiling === "number" && field.bound === "least" && number < ceiling) return `At least ${ceiling}`;
  }
  if (field.kind === "time") {
    if (typeof typed !== "string" || !/^([01]\d|2[0-3]):[0-5]\d$/.test(typed)) return "A time, like 09:30";
    if (typeof ceiling === "string" && field.bound === "least" && typed < ceiling) return `Not before ${ceiling}`;
    if (typeof ceiling === "string" && field.bound === "most" && typed > ceiling) return `Not after ${ceiling}`;
  }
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
      <div className="setup-state">
        <ChannelFact channel="replies" data={data} />
        <ChannelFact channel="posts" data={data} />
        <p>
          {data.dry_run ? (
            <>
              <strong>This is a dry run.</strong> Every press is skipped and logged as what would have happened. Nothing reaches X.
            </>
          ) : data.dry_run === undefined ? (
            "The dry run comes with the new server build."
          ) : (
            <>
              Presses are real. For a dry run, set <code>dry_run = true</code> under <code>[autopilot]</code> in asterick.toml and restart.
            </>
          )}
        </p>
      </div>
      <Limits key={JSON.stringify(data.limits ?? null)} data={data} />
    </>
  );
}

/** One channel's mode in a sentence, and its pause with Resume. The mode itself is changed on Today. */
function ChannelFact({ channel, data }: { channel: AutopilotChannelName; data: Autopilot }) {
  const queryClient = useQueryClient();
  const toast = useToast();
  const state = data[channel];
  const resume = useMutation({
    mutationFn: () => api.resumeAutopilot(channel),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["autopilot"] }),
    onError: (failure) => toast.show({ message: failure.message, tone: "error" }),
  });
  if (state.paused) {
    return (
      <p className="attention-text">
        {CHANNEL_WORD[channel]} paused itself: {state.paused}
        <Button size="sm" loading={resume.isPending} onClick={() => resume.mutate()}>
          Resume
        </Button>
      </p>
    );
  }
  return (
    <p>
      {CHANNEL_WORD[channel]} are <strong>{!state.configured ? "off in asterick.toml" : `in ${MODE_WORD[modeOf(data, channel)]}`}</strong>
      {state.fell_back ? <span className="attention-text"> (went from Auto to Draft by itself: {state.fell_back})</span> : null}.{" "}
      <Link className="link" to="/x">
        Change it on Today
      </Link>
    </p>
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
        nest(changed.map((row) => [row.field.path, row.field.kind === "int" || row.field.kind === "score" ? Number(edits[row.field.path]) : edits[row.field.path]])),
      ),
    onSuccess: () => {
      toast.show({ message: "Limits saved.", duration: 4000 });
      setEdits({});
      return queryClient.invalidateQueries({ queryKey: ["autopilot"] });
    },
  });
  // What the server refused (422: a value looser than its ceiling), said beside the Save button and not in a toast
  // that leaves. Nothing was stored, so what he typed stays for him to correct.
  const refusal = save.error
    ? isMissingRoute(save.error)
      ? "This server cannot change limits yet. They come from asterick.toml until the new build runs."
      : save.error instanceof ApiError && save.error.status === 422
        ? `Not saved: ${save.error.message}. A limit may be tighter than asterick.toml's, never looser.`
        : `Not saved: ${save.error.message}`
    : null;

  return (
    <form
      className="limits"
      onSubmit={(event) => {
        event.preventDefault();
        if (changed.length > 0 && !invalid) save.mutate();
      }}
    >
      {!editable && (
        <p className="quiet" role="note">
          Read-only on this server: these come from asterick.toml. The new build lets you set them here, never looser than the file's.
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
              <LimitRow
                key={row.field.path}
                row={row}
                typed={edits[row.field.path]}
                onType={(value) => {
                  save.reset();
                  setEdits((all) => ({ ...all, [row.field.path]: value }));
                }}
              />
            ))}
          </fieldset>
        );
      })}
      {editable && (
        <div className="limits-foot">
          {refusal ? (
            <span className="error" role="alert">
              {refusal}
            </span>
          ) : (
            <span className="quiet">Each limit can be made tighter than asterick.toml's, never looser. Loosening one takes a file edit and a restart.</span>
          )}
          <Button
            variant="ghost"
            disabled={changed.length === 0}
            onClick={() => {
              save.reset();
              setEdits({});
            }}
          >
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
        <span className="limit-note">{field.hint}</span>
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
          inputMode={field.kind === "int" ? "numeric" : field.kind === "score" ? "decimal" : undefined}
          step={field.kind === "score" ? 0.1 : undefined}
          min={field.kind === "time" ? undefined : typeof ceiling === "number" && field.bound === "least" ? ceiling : 0}
          max={typeof ceiling === "number" && field.bound === "most" ? ceiling : undefined}
          value={(typed as string | undefined) ?? String(value)}
          readOnly={!editable}
          invalid={wrong !== null}
          aria-describedby={`${id}-note`}
          onChange={(event) => onType(event.target.value)}
        />
        {field.unit && <span className="limit-unit">{field.unit}</span>}
      </span>
      <span id={`${id}-note`} className="limit-note">
        {wrong ? <span className="over">{wrong}</span> : editable ? ceilingWord(row) : "set in asterick.toml"}
        {field.hint && !wrong && <span className="limit-hint">{field.hint}</span>}
      </span>
    </div>
  );
}
