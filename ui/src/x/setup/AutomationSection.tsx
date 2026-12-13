import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Save } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { Link } from "react-router";

import { api, ApiError, isMissingRoute, type Autopilot, type AutopilotChannelName } from "../../api";
import { FormField } from "../../kit/affect/FormField";
import { ActionButton } from "../../kit/arc/ActionButton";
import { Checkbox } from "../../kit/arc/Checkbox";
import { NumberField, type NumberFieldEdge } from "../../kit/arc/NumberField";
import { TextSwap } from "../../kit/transitions/TextSwap";
import { Button } from "../../ui/Button";
import { EmptyState } from "../../ui/EmptyState";
import { Input } from "../../ui/Field";
import { SkeletonList } from "../../ui/Skeleton";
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

type Typed = number | string | string[];
type Edits = Record<string, Typed>;
/** What was refused, by the limit's path: said beside that limit until he changes it. */
type Refusal = { fields: Record<string, string>; form: string | null; at: number };

/** "at most 2", "at least 20", "not before 09:00": the side of a limit its ceiling in asterick.toml bounds. The unit stands in the field. */
function ceilingWord(row: LimitValue): string | null {
  const { ceiling, field } = row;
  if (ceiling === undefined || ceiling === null || Array.isArray(ceiling) || !field.bound) return null;
  if (field.kind === "time") return field.bound === "least" ? `not before ${String(ceiling)}` : `not after ${String(ceiling)}`;
  return `${field.bound === "least" ? "at least" : "at most"} ${typeof ceiling === "number" ? ceiling.toLocaleString("en-US") : String(ceiling)}`;
}

/** Why a typed time cannot be saved, or null. Numbers cannot be typed past their ceiling: the number field holds them. */
function problem(row: LimitValue, typed: Typed): string | null {
  const { field, ceiling } = row;
  if (field.kind !== "time") return null;
  if (typeof typed !== "string" || !/^([01]\d|2[0-3]):[0-5]\d$/.test(typed)) return "A time, like 09:30";
  if (typeof ceiling === "string" && field.bound === "least" && typed < ceiling) return `Not before ${ceiling}`;
  if (typeof ceiling === "string" && field.bound === "most" && typed > ceiling) return `Not after ${ceiling}`;
  return null;
}

/**
 * Which limits a 422 is about, and why, from the server's sentence (`Limits::within` names the first limit that is
 * looser than its ceiling the way the body does: "replies per_day must be from 1 to 8, not 12"). A sentence that
 * names no limit shown here is returned for the form as a whole.
 */
function readRefusal(message: string, rows: LimitValue[]): Pick<Refusal, "fields" | "form"> {
  const has = (path: string) => rows.some((row) => row.field.path === path && row.editable);
  const channel = /^(replies|posts)\b/.exec(message)?.[1];
  const said = message.replace(/^(replies|posts)\s+/, "");
  const fields: Record<string, string> = {};
  const put = (name: string, why: string) => {
    if (channel && has(`${channel}.${name}`)) fields[`${channel}.${name}`] = why;
  };
  let match: RegExpExecArray | null;
  if (/^max_gap_minutes is below min_gap_minutes/.test(said)) put("max_gap_minutes", "Not shorter than the shortest gap");
  else if ((match = /^send_from and send_until must be HH:MM, inside (\S+) to (\S+)/.exec(said))) {
    const why = `From before until, inside ${match[1]} to ${match[2]}`;
    put("send_from", why);
    put("send_until", why);
  } else if ((match = /^kind "?(\w+)"? may not be sent on its own/.exec(said))) put("kinds", `${KIND_LABEL[match[1]!] ?? match[1]} stays draft-only (settings file)`);
  else if ((match = /^reach must be at least (\d+) views or (\d+) followers/.exec(said))) {
    put("min_views", `At least ${Number(match[1]).toLocaleString("en-US")} views`);
    put("min_followers", `At least ${Number(match[2]).toLocaleString("en-US")} followers`);
  } else if ((match = /^(\w+) must be (from \S+ to \S+|at least \S+)(?:, not (\S+))?/.exec(said))) put(match[1]!, `${match[2]!.replace(/^./, (first) => first.toUpperCase())}${match[3] ? `, not ${match[3]}` : ""}`);
  return Object.keys(fields).length > 0 ? { fields, form: null } : { fields, form: message };
}

/** The limits Auto works inside, each at or below its ceiling; whether this is a dry run; and each channel's state. */
export function AutomationSection() {
  const { data, error, isLoading, refetch } = useAutopilot();
  if (isLoading) return <SkeletonList rows={6} height={44} />;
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
        <ChannelFacts data={data} />
        <p>
          {data.dry_run ? (
            <>
              <strong>This is a dry run.</strong> Nothing is sent: each send is skipped and logged as what would have happened. Nothing reaches X.
            </>
          ) : data.dry_run === undefined ? (
            "The dry run comes with the new server build."
          ) : (
            <>
              <span title="dry_run = true under [autopilot] in asterick.toml">Sending is live: what autopilot sends reaches X. For a test run that sends nothing, turn on the dry run in the settings file and restart.</span>
            </>
          )}
        </p>
      </div>
      <Limits data={data} />
    </>
  );
}

const CHANNELS: AutopilotChannelName[] = ["replies", "posts"];

/** Both channels' modes in one sentence, and under it any pause with its Resume. The mode itself is changed on Today. */
function ChannelFacts({ data }: { data: Autopilot }) {
  const queryClient = useQueryClient();
  const resume = useMutation({
    mutationFn: (channel: AutopilotChannelName) => api.resumeAutopilot(channel),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["autopilot"] }),
  });
  const word = (channel: AutopilotChannelName) => (!data[channel].configured ? "off in the settings file" : `in ${MODE_WORD[modeOf(data, channel)]}`);
  return (
    <>
      <p>
        Replies are <strong>{word("replies")}</strong>, posts are <strong>{word("posts")}</strong>.{" "}
        <Link className="link" to="/x">
          Change it on Today
        </Link>
      </p>
      {CHANNELS.map((channel) => {
        const state = data[channel];
        if (state.paused) {
          return (
            <p key={channel} className="attention-text setup-pause">
              <span>
                {CHANNEL_WORD[channel]} paused itself: {state.paused}
              </span>
              <Button size="sm" loading={resume.isPending && resume.variables === channel} onClick={() => resume.mutate(channel)}>
                Resume
              </Button>
            </p>
          );
        }
        return state.fell_back ? (
          <p key={channel} className="attention-text">
            {CHANNEL_WORD[channel]} went from Auto to Draft by itself: {state.fell_back}
          </p>
        ) : null;
      })}
      {resume.error && (
        <p className="error" role="alert">
          Could not resume: {resume.error.message}
        </p>
      )}
    </>
  );
}

function Limits({ data }: { data: Autopilot }) {
  const queryClient = useQueryClient();
  const rows = limitValues(data);
  const [edits, setEdits] = useState<Edits>({});
  const [refusal, setRefusal] = useState<Refusal | null>(null);
  const form = useRef<HTMLFormElement>(null);
  const editable = rows.some((row) => row.editable);
  const changed = rows.filter((row) => edits[row.field.path] !== undefined && String(edits[row.field.path]) !== String(row.value));
  const save = useMutation({
    mutationFn: () => api.setAutopilotLimits(nest(changed.map((row): [string, Typed | undefined] => [row.field.path, edits[row.field.path]]))),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: ["autopilot"] });
      setEdits({});
    },
  });
  // The button says "Saved" for a moment after the changes are gone; it stays lit for that long.
  const [saved, setSaved] = useState(false);
  const savedTimer = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearTimeout(savedTimer.current), []);

  /** Says which limits were refused and why, beside them; shakes them; and puts the keyboard on the first. */
  const refuse = (next: Pick<Refusal, "fields" | "form">) => {
    setRefusal({ ...next, at: Date.now() });
    const first = rows.find((row) => next.fields[row.field.path] !== undefined);
    if (first) (form.current?.querySelector<HTMLElement>(`#${idOf(first)} [role=checkbox]`) ?? form.current?.querySelector<HTMLElement>(`#${idOf(first)}`))?.focus();
  };

  // Nothing is sent while a time is plainly wrong; the server refuses the rest with 422 and stores nothing. Either
  // way what he typed stays for him to correct, and the reason stands beside the limit, not in a toast that leaves.
  const submit = async () => {
    if (changed.length === 0) return;
    const wrong = Object.fromEntries(changed.flatMap((row) => (problem(row, edits[row.field.path]!) ? [[row.field.path, problem(row, edits[row.field.path]!)!]] : [])));
    if (Object.keys(wrong).length > 0) {
      refuse({ fields: wrong, form: null });
      throw new Error("not sent");
    }
    setRefusal(null);
    try {
      await save.mutateAsync();
      setSaved(true);
      window.clearTimeout(savedTimer.current);
      savedTimer.current = window.setTimeout(() => setSaved(false), 2400);
    } catch (failure) {
      const message = failure instanceof Error ? failure.message : String(failure);
      if (isMissingRoute(failure)) refuse({ fields: {}, form: "This server cannot change limits yet. They come from the settings file until the new build runs." });
      else if (failure instanceof ApiError && failure.status === 422) {
        const read = readRefusal(message, rows);
        refuse(read.form ? { fields: {}, form: `Not saved: ${read.form}. A limit may be tighter than the settings file allows, never looser.` } : read);
      } else refuse({ fields: {}, form: `Not saved: ${message}` });
      throw failure;
    }
  };

  const type = (path: string, value: Typed) => {
    setEdits((all) => ({ ...all, [path]: value }));
    // A refusal stands until he changes one of the limits it names (or, with none named, anything).
    setRefusal((now) => (now && (now.fields[path] !== undefined || now.form !== null) ? null : now));
  };
  const count = changed.length;

  return (
    <form
      ref={form}
      className="limits"
      noValidate
      onSubmit={(event) => event.preventDefault()}
      // Enter in a field saves, as in any form. A number still being typed takes the first Enter to settle itself.
      onKeyDown={(event) => {
        if (event.key !== "Enter" || event.defaultPrevented || !(event.target instanceof HTMLInputElement)) return;
        event.preventDefault();
        form.current?.querySelector<HTMLButtonElement>(".limits-save")?.click();
      }}
    >
      {!editable && (
        <p className="quiet" role="note">
          Read-only on this server: these come from the settings file. The new build lets you set them here, never looser than the file allows.
        </p>
      )}
      <div className="limits-cols" aria-hidden="true">
        <span>Limit</span>
        <span>{editable ? "Now" : "Set to"}</span>
        <span>{editable ? "Most allowed" : ""}</span>
      </div>
      {GROUPS.map(({ group, title, note }) => {
        const mine = rows.filter((row) => row.field.group === group);
        if (mine.length === 0) return null;
        return (
          <fieldset key={group} className="limit-group">
            <legend>
              <span className="limit-group-title">{title}</span>
              <span className="limit-group-note">{note}</span>
            </legend>
            {mine.map((row) => (
              <LimitRow key={row.field.path} row={row} typed={edits[row.field.path]} refused={refusal?.fields[row.field.path]} refusedAt={refusal?.at} fileOnly={!editable} onType={(value) => type(row.field.path, value)} />
            ))}
          </fieldset>
        );
      })}
      {editable && (
        <div className="limits-foot">
          <div className="limits-say">
            <p className={`limits-refusal t-error-msg${refusal?.form ? " is-shown" : ""}`} role={refusal?.form ? "alert" : undefined}>
              {refusal?.form}
            </p>
            {!refusal?.form && <p className="limits-rule">A limit can be made tighter here than the settings file allows, never looser. Loosening one takes a file edit and a restart.</p>}
          </div>
          <Button
            variant="ghost"
            disabled={count === 0}
            onClick={() => {
              setRefusal(null);
              setEdits({});
            }}
          >
            Reset
          </Button>
          <ActionButton className="limits-save" variant="primary" icon={Save} disabled={count === 0 && !saved} label={count > 0 ? `Save ${count} ${count === 1 ? "change" : "changes"}` : "Save limits"} pendingLabel="Saving" successLabel="Saved" onAction={submit} />
        </div>
      )}
    </form>
  );
}

const idOf = (row: LimitValue) => `limit-${row.field.path.replace(/\W/g, "-")}`;
/** How far one press of − or + moves, by what is counted. Typing and the arrow keys still reach every value. */
const PRESS: Record<string, number> = { min: 5, views: 100, followers: 500 };

type LimitRowProps = {
  row: LimitValue;
  typed: Typed | undefined;
  refused: string | undefined;
  refusedAt: number | undefined;
  /** No limit can be set on this server: the column heading says where they come from, once. */
  fileOnly: boolean;
  onType: (value: Typed) => void;
};

function LimitRow({ row, typed, refused, refusedAt, fileOnly, onType }: LimitRowProps) {
  const { field, value, ceiling, editable } = row;
  const id = idOf(row);
  // The ceiling's words light up while a press or a typed value leans on it: the number field says which side.
  const [leaning, setLeaning] = useState<NumberFieldEdge | null>(null);
  const onLimit = useCallback((edge: NumberFieldEdge | null) => setLeaning(edge), []);
  const wrong = refused ?? (typed === undefined ? null : problem(row, typed));
  const changed = typed !== undefined && String(typed) !== String(value);
  const was = changed && !Array.isArray(value) ? `was ${typeof value === "number" ? value.toLocaleString("en-US") : String(value)}` : "";
  const shared = { layout: "row" as const, className: "limit-row", label: field.label, error: wrong ?? undefined, shake: refused ? refusedAt : undefined, "data-changed": changed || undefined };

  if (field.kind === "kinds") {
    const on = (typed as string[] | undefined) ?? (Array.isArray(value) ? value : []);
    const allowed = Array.isArray(ceiling) ? ceiling : null;
    const barred = REPLY_KINDS.filter((kind) => allowed !== null && !allowed.includes(kind));
    const hint = barred.length > 0 ? `${barred.map((kind) => KIND_LABEL[kind] ?? kind).join(", ")} ${barred.length === 1 ? "stays" : "stay"} draft-only` : field.hint;
    return (
      <FormField {...shared} className="limit-row limit-row-kinds" hint={hint}>
        {(control) => (
          <div id={id} className="limit-kinds" role="group" aria-labelledby={control.labelId} aria-describedby={control["aria-describedby"]}>
            {REPLY_KINDS.map((kind) => {
              const closed = allowed !== null && !allowed.includes(kind);
              return (
                <Checkbox
                  key={kind}
                  label={KIND_LABEL[kind] ?? kind}
                  checked={on.includes(kind)}
                  disabled={!editable || closed}
                  reason={closed ? "The settings file keeps this kind draft-only" : undefined}
                  onCheckedChange={(checked) => onType(checked ? REPLY_KINDS.filter((other) => other === kind || on.includes(other)) : on.filter((other) => other !== kind))}
                />
              );
            })}
          </div>
        )}
      </FormField>
    );
  }

  const bound = ceilingWord(row);
  const hint = !editable ? (fileOnly ? undefined : "Set in the settings file") : (bound ?? field.hint);
  if (!editable) {
    return (
      <FormField {...shared} hint={hint}>
        {(control) => (
          <span id={control.id} className="limit-fixed" aria-describedby={control["aria-describedby"]}>
            {typeof value === "number" ? value.toLocaleString("en-US") : String(value)}
            {field.unit && <span className="limit-unit"> {field.unit}</span>}
          </span>
        )}
      </FormField>
    );
  }
  if (field.kind === "time") {
    return (
      <FormField {...shared} htmlFor={id} aside={<TextSwap text={was} />} hint={hint}>
        <Input type="time" className="limit-time" value={(typed as string | undefined) ?? String(value)} invalid={wrong !== null} onChange={(event) => onType(event.target.value)} />
      </FormField>
    );
  }
  const number = typeof ceiling === "number" ? ceiling : undefined;
  return (
    <FormField {...shared} htmlFor={id} aside={<TextSwap text={was} />} hint={hint ? <span data-leaning={leaning && bound ? "" : undefined}>{hint}</span> : undefined}>
      {(control) => (
        <NumberField
          id={control.id}
          label={field.label}
          aria-describedby={control["aria-describedby"]}
          value={typeof typed === "number" ? typed : Number(value)}
          onValueChange={onType}
          // A count may not be 0 and a mark is out of 10: the server's own bounds. The ceiling bounds the looser side.
          min={field.bound === "least" && number !== undefined ? number : field.bound === "most" ? 1 : 0}
          max={field.bound === "most" && number !== undefined ? number : field.kind === "score" ? 10 : undefined}
          step={field.kind === "score" ? 0.1 : 1}
          pressStep={field.kind === "score" ? 0.1 : (PRESS[field.unit ?? ""] ?? 1)}
          suffix={field.unit ? ` ${field.unit}` : undefined}
          invalid={refused !== undefined}
          onLimit={onLimit}
        />
      )}
    </FormField>
  );
}
