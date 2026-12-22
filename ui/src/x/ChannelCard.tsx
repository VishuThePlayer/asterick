import { useState, type ReactNode } from "react";
import { Link } from "react-router";

import { api, type Autopilot, type AutopilotChannelName, type AutopilotMode } from "../api";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Meter } from "../kit/arc/Meter";
import { friendlyIds } from "../modelNames";
import { AUTO_ANY_ASK, autoAskWords, fallbackWords, quietWords } from "./cardNotice";
import { useWriterDown } from "../shell/useModelDown";
import { AgentCard } from "../ui/AgentCard";
import { Button } from "../ui/Button";
import { ModeSwitch } from "../ui/ModeSwitch";
import { Switch } from "../ui/Switch";
import { Skeleton } from "../ui/Skeleton";
import { useToast } from "../ui/Toast";
import { useAutopilot } from "./hooks";
import { CHANNEL_WORD, hasModes, autoReplyAny, modeOf, todayOf, useSetMode } from "./pilot";

const clockTime = (iso: string) => new Date(iso).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });

const STATE: Record<AutopilotChannelName, Record<AutopilotMode, string>> = {
  replies: {
    off: "Nothing is written or sent by itself",
    draft: "Writes and checks, then waits for your Send",
    auto: "Sends what passes, inside the caps",
  },
  posts: {
    off: "Nothing is scheduled by itself",
    draft: "You approve, then X schedules it",
    auto: "Schedules project posts that clear 8.5",
  },
};

type Props = {
  channel: AutopilotChannelName;
  /** The heading of the section this channel runs. */
  title: string;
  titleId: string;
  /** A live note beside the heading. */
  status?: ReactNode;
  /** What went out today when the server does not count it. */
  sentFallback?: number | null;
  /** The cap when the server does not give one for the day. */
  capFallback?: number | null;
  children?: (data: Autopilot) => ReactNode;
};

/** The head of a channel's section on Today: the heading, what went out today against the cap, the mode (Off, Draft, Auto), and a pause with Resume. */
export function ChannelCard({ channel, title, titleId, status, sentFallback = null, capFallback = null, children }: Props) {
  const { data, error } = useAutopilot();
  const writerDown = useWriterDown(channel);
  const setMode = useSetMode(data);
  const queryClient = useQueryClient();
  const toast = useToast();
  const [asking, setAsking] = useState(false);
  const [askingAny, setAskingAny] = useState(false);
  const resume = useMutation({
    mutationFn: () => api.resumeAutopilot(channel),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["autopilot"] }),
    onError: (failure) => toast.show({ message: failure.message, tone: "error" }),
  });
  const setAny = useMutation({
    mutationFn: (on: boolean) => api.setAutopilotLimits({ replies: { auto_reply_any: on } }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["autopilot"] }),
    onError: (failure) => toast.show({ message: failure.message, tone: "error" }),
    onSettled: () => setAskingAny(false),
  });
  const name = CHANNEL_WORD[channel];
  if (!data) {
    return <AgentCard title={title} titleId={titleId} name={name} status={status} state={error ? { error: error.message } : "Reading its state…"} control={<Skeleton width={176} height={32} />} />;
  }
  const state = data[channel];
  const mode = modeOf(data, channel);
  const today = todayOf(data, channel);
  const sent = today.sent ?? sentFallback;
  const cap = today.cap ?? capFallback;
  const removed = !state.configured;
  const anyReply = channel === "replies" && autoReplyAny(data) === true;
  const choose = (next: AutopilotMode) => {
    if (next === "auto") setAsking(true);
    else {
      setAsking(false);
      setMode.mutate({ channel, mode: next });
    }
  };

  return (
    <AgentCard
      title={title}
      titleId={titleId}
      name={name}
      status={status}
      state={removed ? "Switched off in the settings file" : state.paused ? "Paused itself" : (mode !== "off" && quietWords(state.quiet)) || `${STATE[channel][mode]}${anyReply && mode !== "off" ? " · any account" : ""}`}
      control={
        <ModeSwitch
          label={`${name} mode`}
          value={mode}
          busy={setMode.isPending}
          onChange={choose}
          options={[
            { value: "off", label: "Off", disabled: removed ? "Switched off in the settings file: only the file turns it back on" : undefined },
            { value: "draft", label: "Draft", disabled: removed ? "Switched off in the settings file" : hasModes(data) ? undefined : "Update the server to use modes" },
            { value: "auto", label: "Auto", tone: "accent", disabled: removed ? "Switched off in the settings file" : hasModes(data) ? undefined : "Update the server to use modes" },
          ]}
        />
      }
      meter={
        sent === null ? (
          cap !== null && <span className="agent-cap">up to {cap} a day</span>
        ) : (
          <Meter
            limit={cap}
            label="sent today"
            segments={[
              { id: "sent", label: "sent", value: sent },
              { id: "waiting", label: "waiting for you", value: mode === "draft" ? (today.waiting ?? 0) : 0 },
            ]}
          />
        )
      }
      confirm={
        askingAny ? (
          <div className="agent-confirm" role="alertdialog" aria-label="Send any reply that passes?">
            <span>{AUTO_ANY_ASK}</span>
            <Button size="sm" variant="ghost" onClick={() => setAskingAny(false)}>
              Keep it off
            </Button>
            <Button size="sm" variant="primary" autoFocus loading={setAny.isPending} onClick={() => setAny.mutate(true)}>
              Turn it on
            </Button>
          </div>
        ) : (
          asking && (
          <div className="agent-confirm" role="alertdialog" aria-label={`Turn on Auto for ${name.toLowerCase()}?`}>
            <span>
              {autoAskWords(channel, anyReply)}{" "}
              <Link className="link" to="/x/setup#automation">
                See the caps.
              </Link>
            </span>
            <Button size="sm" variant="ghost" onClick={() => setAsking(false)}>
              Keep {mode === "off" ? "Off" : "Draft"}
            </Button>
            <Button
              size="sm"
              variant="primary"
              autoFocus
              loading={setMode.isPending}
              onClick={() => setMode.mutate({ channel, mode: "auto" }, { onSettled: () => setAsking(false) })}
            >
              Turn on Auto
            </Button>
          </div>
          )
        )
      }
      alert={
        writerDown && !state.paused ? (
          <span className="model-down">
            <i className="model-down-mark" aria-hidden="true" />
            {writerDown}: nothing new is written. What is ready can still be sent.
          </span>
        ) : state.paused ? (
          <>
            <span>Paused itself: {state.paused}</span>
            <Button size="sm" loading={resume.isPending} onClick={() => resume.mutate()}>
              Resume
            </Button>
          </>
        ) : state.no_judge ? (
          <span>
            No judge strong enough answered, so {state.no_judge.left === 1 ? "1 reply was" : `${state.no_judge.left} replies were`} left for you since{" "}
            {clockTime(state.no_judge.since)}: {friendlyIds(state.no_judge.why)}. It tries again at {clockTime(state.no_judge.retry_at)}.
          </span>
        ) : state.fell_back ? (
          <span>
            Went from Auto to Draft by itself: {state.fell_back}. Choose Auto again when you are ready.
          </span>
        ) : undefined
      }
    >
      {channel === "replies" && autoReplyAny(data) !== undefined && (
        <label className="agent-any">
          <Switch checked={anyReply} label="Send any reply that passes" busy={setAny.isPending} onChange={(on) => (on ? setAskingAny(true) : setAny.mutate(false))} />
          <span>Send any reply that passes (not only listed accounts)</span>
        </label>
      )}
      {channel === "replies" && mode === "auto" && fallbackWords(data.auto_falls_back_at) && <p className="agent-any">{fallbackWords(data.auto_falls_back_at)}</p>}
      {children?.(data)}
    </AgentCard>
  );
}
