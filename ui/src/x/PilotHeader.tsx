import { useMutation, useQueryClient } from "@tanstack/react-query";
import { OctagonX } from "lucide-react";
import { Link } from "react-router";

import { api, type Autopilot, type AutopilotChannelName, type ReplyLoop } from "../api";
import { ActionButton } from "../kit/arc/ActionButton";
import { TextSwap } from "../kit/transitions/TextSwap";
import { friendlyIds } from "../modelNames";
import { Button } from "../ui/Button";
import { useToast } from "../ui/Toast";
import { useAuthors, useAutopilot } from "./hooks";
import { CHANNEL_WORD, MODE_WORD, modeOf, useStopEverything } from "./pilot";

const clockTime = (iso: string) => new Date(iso).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });

/** "on", "off", or why reading stopped itself. */
function readingState(loop: ReplyLoop | undefined): { word: string; paused: string | null } {
  if (!loop) return { word: "…", paused: null };
  if (!loop.on) return { word: "off", paused: null };
  if (loop.pause.state === "until") return { word: "paused", paused: `X showed a wall; reading waits until ${clockTime(loop.pause.until)}` };
  if (loop.pause.state === "until_resumed") return { word: "paused", paused: "X showed its login page" };
  return { word: "on", paused: null };
}

function Segment({ channel, data }: { channel: AutopilotChannelName; data: Autopilot }) {
  const mode = modeOf(data, channel);
  const paused = data[channel].paused !== null;
  return (
    <Link to="/x" className="pill-part" data-state={paused ? "paused" : mode} title={paused ? `${CHANNEL_WORD[channel]} paused itself: ${data[channel].paused}` : `${CHANNEL_WORD[channel]}: ${MODE_WORD[mode]}. Change it on Today`}>
      <i aria-hidden="true" />
      {CHANNEL_WORD[channel]} <TextSwap className="pill-word" text={paused ? "Paused" : MODE_WORD[mode]} />
    </Link>
  );
}

/**
 * The state of the whole pipeline in one pill, and the one button that stops all of it. On every tab.
 * A pause shows its reason here with Resume, so he never has to look for why nothing goes out.
 */
export function PilotHeader() {
  const { data, error } = useAutopilot();
  const loop = useAuthors().data?.reply_loop;
  const queryClient = useQueryClient();
  const toast = useToast();
  const stop = useStopEverything();
  const resume = useMutation({
    mutationFn: (action: () => Promise<unknown>) => action(),
    onSuccess: () => Promise.all([queryClient.invalidateQueries({ queryKey: ["autopilot"] }), queryClient.invalidateQueries({ queryKey: ["authors"] })]),
    onError: (failure) => toast.show({ message: failure.message, tone: "error" }),
  });
  const reading = readingState(loop);
  const pausedChannel = data ? [data.replies, data.posts].find((channel) => channel.paused) : undefined;
  const allStopped = data !== undefined && modeOf(data, "replies") === "off" && modeOf(data, "posts") === "off" && loop !== undefined && !loop.on;

  const reason = pausedChannel
    ? { text: pausedChannel.paused, resume: () => api.resumeAutopilot(pausedChannel.channel) }
    : reading.paused
      ? { text: reading.paused, resume: api.resumeReplyLoop }
      : null;

  return (
    <div className="pilot-header">
      {reason && (
        <span className="pill-reason" role="status">
          {reason.text}
          <Button size="sm" loading={resume.isPending} onClick={() => resume.mutate(reason.resume)}>
            Resume
          </Button>
        </span>
      )}
      {!reason && data?.replies.no_judge && (
        <Link to="/x" className="pill-reason" role="status" title={friendlyIds(data.replies.no_judge.why)}>
          No judge strong enough: {data.replies.no_judge.left === 1 ? "1 reply" : `${data.replies.no_judge.left} replies`} left for you
        </Link>
      )}
      {data?.dry_run && (
        <Link to="/x/setup" className="pill-dry" title="Dry run: nothing is sent; each send is skipped and logged as what would have happened. Nothing reaches X.">
          Dry run
        </Link>
      )}
      <div className="pilot-pill" role="group" aria-label="What runs by itself">
        {data ? (
          <>
            <Segment channel="replies" data={data} />
            <Segment channel="posts" data={data} />
          </>
        ) : (
          <span className="pill-part" data-state={error ? "paused" : "loading"}>
            {error ? "Autopilot state could not be read" : "Reading the state…"}
          </span>
        )}
        <Link to="/x/setup#accounts" className="pill-part" data-state={reading.paused ? "paused" : reading.word === "on" ? "auto" : "off"} title="The reading switch is in Setup, Accounts and searches">
          <i aria-hidden="true" />
          Reading <TextSwap className="pill-word" text={reading.word} />
        </Link>
      </div>
      <ActionButton
        variant="danger"
        size="md"
        icon={OctagonX}
        className="pilot-stop"
        data-idle={allStopped || undefined}
        label="Stop everything"
        pendingLabel="Stopping"
        successLabel="Stopped"
        onAction={() => stop.mutateAsync()}
        title={allStopped ? "Everything is already stopped. Pressing again is harmless." : "Turns Replies and Posts Off and stops reading X, at once"}
      />
    </div>
  );
}
