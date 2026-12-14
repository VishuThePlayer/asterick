import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Fragment, useState } from "react";
import { Link, useNavigate, useParams } from "react-router";

import { api, type ChatChoice } from "../api";
import { friendlyIds } from "../modelNames";
import { dayKey, ThreadDay, ThreadScroller } from "../kit/arc/ChatThread";
import { Conversation } from "../kit/Bubble";
import { ModelDownNotice } from "../shell/ModelDownNotice";
import { useChatDown } from "../shell/useModelDown";
import { Button } from "../ui/Button";
import { Skeleton } from "../ui/Skeleton";
import { ChipRow } from "./chips/ChipRow";
import { AUTO_CHOICE } from "./ChoiceChips";
import { Composer } from "./Composer";
import { openPlan } from "./parts/plan";
import { PlanContext } from "./parts/PlanCard";
import { useRuns } from "./runs";
import { SidePane } from "./SidePane";
import { hasCommands, TerminalPane } from "./TerminalPane";
import { AssistantReply, TurnView, UserBubble } from "./TurnView";
import { shownRun, statsOf } from "./turns";
import { useSessionChat } from "./useSessionChat";

function greeting(now = new Date()): string {
  const hour = now.getHours();
  if (hour < 5) return "Burning the midnight oil";
  if (hour < 12) return "Good morning";
  if (hour < 18) return "Good afternoon";
  return "Good evening";
}

/** `/`: a greeting and a centred composer. The first message creates the session and moves to it. */
export function NewChat() {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { ask } = useRuns();
  // Picked before the chat exists; saved on it with the first message.
  const [choice, setChoice] = useState<ChatChoice>(AUTO_CHOICE);
  const [workdir, setWorkdir] = useState<string | null>(null);
  const start = useMutation({
    mutationFn: async (text: string) => {
      const id = await api.createSession();
      if (choice.private || (choice.mode ?? "ask") !== "ask") await api.setChatChoice(id, { private: choice.private, mode: choice.mode });
      if (workdir !== null) await api.setChatWorkdir(id, workdir);
      void ask(id, text, { model: choice.model, thinking: choice.thinking });
      return id;
    },
    onSuccess: async (id) => {
      await queryClient.invalidateQueries({ queryKey: ["sessions"] });
      void navigate(`/c/${id}`);
    },
  });
  // Chat answers on the cloud too, so only a chat with no step that can answer stops the composer.
  const chatDown = useChatDown();

  return (
    <div className="chat-empty">
      <h1 className="greeting">{greeting()}</h1>
      {/* The line above the box is kept for the model-down notice, so the box never moves when it comes or goes. */}
      <div className="composer-notice">
        <ModelDownNotice down={chatDown}>No model is connected, so nothing can be written.</ModelDownNotice>
      </div>
      <Composer
        autoFocus
        running={false}
        disabled={start.isPending || (chatDown && !choice.private)}
        placeholder={chatDown && !choice.private ? "No model is connected" : "How can I help you today?"}
        onSend={start.mutate}
        onStop={() => undefined}
        footer={<ChipRow session={null} choice={choice} onChange={(change) => setChoice((was) => ({ ...was, ...change }))} disabled={start.isPending} workdir={workdir} onWorkdir={setWorkdir} />}
      />
      {/* One line under the box: what went wrong, or else how the keys work. It keeps its height either way. */}
      {start.error ? (
        <p className="error chat-empty-note" role="alert">
          Could not start the chat: {start.error.message}
        </p>
      ) : (
        <p className="chat-empty-note">
          <kbd>Enter</kbd> sends, <kbd>Shift</kbd> <kbd>Enter</kbd> starts a new line
        </p>
      )}
    </div>
  );
}

/** Lines in the shape of a short exchange, while the log is read. */
function ThreadSkeleton() {
  return (
    <div className="thread-loading" aria-busy="true" aria-label="Loading the conversation">
      <Skeleton className="thread-loading-said" width="38%" height={38} />
      <Skeleton width="92%" height={14} />
      <Skeleton width="84%" height={14} />
      <Skeleton width="56%" height={14} />
    </div>
  );
}

/** `/c/:id`: the transcript, pinned to its newest line, with the composer underneath. */
export function ChatPage() {
  const { id } = useParams();
  const session = id && /^\d+$/.test(id) ? Number(id) : null;
  const chat = useSessionChat(session);
  const { turns, run } = chat;
  const running = Boolean(run && !run.error);
  const chatDown = useChatDown();
  const queryClient = useQueryClient();
  const saved = useQuery({ queryKey: ["chat-choice", session], queryFn: () => api.chatChoice(session as number), enabled: session !== null });
  const choice = saved.data ?? AUTO_CHOICE;
  const change = useMutation({
    mutationFn: (next: Partial<ChatChoice>) => api.setChatChoice(session as number, next),
    onMutate: (next) => queryClient.setQueryData<ChatChoice>(["chat-choice", session], { ...choice, ...next }),
    onSettled: () => queryClient.invalidateQueries({ queryKey: ["chat-choice", session] }),
  });
  const send = (text: string) => chat.send(text, { model: choice.model, thinking: choice.thinking });
  // Approve is two ordinary calls: the mode back to Ask, then his message. No grant is made.
  const plans = {
    open: run ? null : openPlan(turns),
    approve: async (text: string) => {
      await change.mutateAsync({ mode: "ask" });
      send(text);
    },
  };
  // Only the newest reply can be asked again, and only while nothing is being written.
  const lastReply = run ? -1 : turns.map((turn) => turn.role).lastIndexOf("assistant");
  const asked = turns.slice(0, Math.max(lastReply, 0)).filter((turn) => turn.role === "user").at(-1);
  const said = turns.filter((turn) => turn.role === "user").length;
  const shown = run ? shownRun(run) : null;

  return (
    <div className="chat-page">
      <div className="chat-main">
        <ThreadScroller thread={session} count={turns.length + (run ? 2 : 0)} mine={said + (shown?.user != null ? 1 : 0)} following={running}>
          <PlanContext.Provider value={plans}>
            <Conversation className="thread">
              {chat.loading && <ThreadSkeleton />}
              {session === null && (
                <p className="quiet">
                  There is no conversation at this address. <Link className="link" to="/">Start a new chat</Link>
                </p>
              )}
              {session !== null && !chat.loading && !chat.error && turns.length === 0 && !run && <p className="quiet">Nothing has been said here yet.</p>}
              {chat.error && (
                <p className="error reply-error" role="alert">
                  <span>Could not read this conversation: {chat.error.message}</span>
                  <Button size="sm" variant="ghost" onClick={chat.reload}>
                    Try again
                  </Button>
                </p>
              )}
              {turns.map((turn, index) => {
                const day = turn.at ? new Date(turn.at) : null;
                const before = turns[index - 1]?.at;
                const newDay = day !== null && (!before || dayKey(new Date(before)) !== dayKey(day));
                const newest = index === lastReply;
                // The footer measured on this page while it is open, else the one stored with the reply.
                const stats = turn.role === "assistant" ? ((newest ? chat.stats : undefined) ?? statsOf(turn.reply)) : undefined;
                const cut = newest && turn.role === "assistant" && turn.reply?.truncated === true;
                return (
                  <Fragment key={index}>
                    {newDay && <ThreadDay date={day} />}
                    <TurnView
                      turn={turn}
                      last={newest}
                      stats={stats}
                      onAgain={newest && asked?.role === "user" ? () => send(asked.text) : undefined}
                      onContinue={cut ? chat.resume : undefined}
                    />
                  </Fragment>
                );
              })}
              {run && shown && (
                <>
                  {shown.user !== null && <UserBubble text={shown.user} live />}
                  <AssistantReply
                    parts={shown.parts}
                    pending
                    live
                    quietSince={run.quietSince}
                    error={run.error && friendlyIds(run.error)}
                    onAgain={run.error && run.user !== null ? () => send(run.user ?? "") : undefined}
                  />
                  {run.error && choice.private && (
                    <p className="quiet private-offer" role="note">
                      This chat is locked to this machine, so only GLM can answer it.{" "}
                      <Link className="link" to="/settings#system">
                        Start GLM
                      </Link>{" "}
                      or{" "}
                      <Button size="sm" variant="ghost" onClick={() => window.confirm("Unlock this chat? Its earlier messages will be sent to the model you pick, which may be a cloud model.") && change.mutate({ private: false })}>
                        Unlock this chat
                      </Button>
                    </p>
                  )}
                </>
              )}
            </Conversation>
          </PlanContext.Provider>
        </ThreadScroller>
        <div className="dock-fade">
          <div className="composer-notice composer-notice-dock">
            <ModelDownNotice down={chatDown}>No model is connected, so nothing can be written.</ModelDownNotice>
          </div>
          <Composer
            running={running}
            disabled={session === null || (chatDown && !running && !choice.private)}
            placeholder={chatDown && !choice.private ? "No model is connected" : undefined}
            onSend={send}
            onStop={chat.stop}
            footer={session !== null && <ChipRow session={session} choice={choice} hasMessages={turns.length > 0} disabled={running || saved.isLoading} onChange={(next) => change.mutate(next)} />}
          />
        </div>
      </div>
      <SidePane>{hasCommands(turns, run ?? null) && <TerminalPane session={session} turns={turns} run={run ?? null} />}</SidePane>
    </div>
  );
}
