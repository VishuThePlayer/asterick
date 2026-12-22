import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { X } from "lucide-react";
import { Fragment, lazy, Suspense, useEffect, useMemo, useRef, useState } from "react";
import { Link, useNavigate, useParams } from "react-router";

import { api, type ChatChoice } from "../api";
import { friendlyIds, readLast, writeLast } from "../modelNames";
import { dayKey, ThreadDay, ThreadScroller } from "../kit/arc/ChatThread";
import { Conversation } from "../kit/Bubble";
import { focusNow, isUndoKey } from "../kit/arc/toastKeys";
import { ModelDownNotice } from "../shell/ModelDownNotice";
import { useChatDown } from "../shell/useModelDown";
import { Button } from "../ui/Button";
import { isTouch } from "../ui/isTouch";
import { Skeleton } from "../ui/Skeleton";
import { chatStateOf, goneText, type ChatState } from "./chatGone";
import { ChatSharedContext, type ChatShared } from "./chatShared";
import { ChipRow } from "./chips/ChipRow";
import { composerExtras, fillComposer, firstSend, setComposerExtras } from "./composerState";
import { queuedCards, requestId } from "./drawQueue";
import { artifactHistory, artifactsIn, type Artifact } from "./parts/artifact";
import { ApprovalDock, waitingPermission } from "./parts/ApprovalDock";
import { DriftBanner } from "./parts/DriftBanner";
import { imageVersions, shotsIn, type ImagePart } from "./parts/imageReducer";
import { AUTO_CHOICE, ToolsHintLine } from "./ChoiceChips";
import { Composer } from "./Composer";
import { openPlan } from "./parts/plan";
import { PlanContext } from "./parts/PlanCard";
import { nameSession, useRuns } from "./runs";
import { SidePane } from "./SidePane";
import { BackgroundProcesses, useBackgroundProcesses } from "./BackgroundProcesses";
import { hasCommands, newestCommandId } from "./parts/commands";
import { AssistantReply, TurnView, UserBubble, type LiveProps } from "./TurnView";
import { shownRun, statsOf, type Part, type Turn } from "./turns";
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
  const { ask, draw } = useRuns();
  // Picked before the chat exists; saved on it with the first message.
  // A new chat starts on the model and thinking he last sent with.
  const [choice, setChoice] = useState<ChatChoice>(() => {
    const last = readLast();
    return last ? { ...AUTO_CHOICE, model: last.model, thinking: last.thinking as ChatChoice["thinking"] } : AUTO_CHOICE;
  });
  const [workdir, setWorkdir] = useState<string | null>(null);
  // One key per new chat: sending again after a failure part-way returns the chat already made, not a second one.
  const key = useRef(requestId());
  const start = useMutation({
    mutationFn: async (text: string) => {
      // One round trip: the chat is made with its choice and folder.
      const picked = choice.private || (choice.mode ?? "ask") !== "ask" || (choice.build ?? "auto") !== "auto";
      const setup = { ...(picked ? { choice: { private: choice.private, mode: choice.mode, ...(choice.build && choice.build !== "auto" ? { build: choice.build } : {}) } } : {}), ...(workdir !== null ? { workdir } : {}) };
      const id = await api.createSession(key.current, setup);
      // The Image chip picked before the chat existed makes the first message a drawing.
      const first = firstSend(text);
      // The chat was just made, so the run begins at the start of its log.
      if ("draw" in first) void draw(id, first.draw);
      else void ask(id, first.ask, { model: choice.model, thinking: choice.thinking }, undefined, 0);
      writeLast({ model: choice.model, thinking: choice.thinking });
      return { id, text };
    },
    onSuccess: async ({ id, text }) => {
      key.current = requestId();
      void navigate(`/c/${id}`);
      await queryClient.invalidateQueries({ queryKey: ["sessions"] });
      // The list was read before the server stored his message: it is named from his first line meanwhile.
      nameSession(queryClient, id, text);
    },
  });
  // Chat answers on the cloud too, so only a chat with no step that can answer stops the composer.
  const chatDown = useChatDown();

  return (
    <div className="chat-empty">
      {/* His message is drawn at once, before the chat exists: the greeting gives way to it. */}
      {start.isPending && start.variables ? (
        <Conversation className="thread chat-empty-thread">
          <UserBubble text={start.variables} live />
        </Conversation>
      ) : (
        <h1 className="greeting">{greeting()}</h1>
      )}
      {/* The line above the box is kept for the model-down notice, so the box never moves when it comes or goes. */}
      <div className="composer-notice">
        {chatDown ? (
          <ModelDownNotice down={chatDown}>No model is connected, so nothing can be written.</ModelDownNotice>
        ) : (
          <ToolsHintLine choice={choice} onChange={(change) => setChoice((was) => ({ ...was, ...change }))} />
        )}
      </div>
      <Composer
        autoFocus={!isTouch()}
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
        <p className="chat-empty-note chat-empty-keys">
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

const ArtifactPreview = lazy(() => import("./parts/ArtifactPreview"));
// On the first command that shows: most chats run none.
const TerminalPane = lazy(() => import("./TerminalPane").then((module) => ({ default: module.TerminalPane })));

/** A larger preview of an artifact, beside the thread. */
function PanePreview({ artifact, onClose }: { artifact: Artifact; onClose: () => void }) {
  return (
    <section className="side-preview" aria-label={`Preview: ${artifact.title}`}>
      <header className="side-preview-head">
        <span>{artifact.title}</span>
        <button type="button" aria-label="Close the preview" onClick={onClose}>
          <X aria-hidden size={16} />
        </button>
      </header>
      <Suspense fallback={<p className="artifact-stage-note">Loading the preview…</p>}>
        <ArtifactPreview files={artifact.files} title={artifact.title} tall />
      </Suspense>
    </section>
  );
}

const day = (iso: string) => new Date(iso).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" });

/** A chat that cannot be read: in the trash (Restore), purged, never there, or a failure to try again. */
function GoneState({ session, state, onRetry }: { session: number; state: ChatState; onRetry: () => void }) {
  const queryClient = useQueryClient();
  const restore = useMutation({
    mutationFn: () => api.restoreSession(session),
    onSuccess: () => Promise.all([["messages", session], ["sessions"], ["trash"]].map((queryKey) => queryClient.invalidateQueries({ queryKey }))),
  });
  if (state.kind === "failed")
    return (
      <p className="error reply-error" role="alert">
        <span>{goneText(state, day)}</span>
        <Button size="sm" variant="ghost" onClick={onRetry}>
          Try again
        </Button>
      </p>
    );
  return (
    <div className="quiet chat-gone" role="status">
      <p>{goneText(state, day)}</p>
      {restore.error && <p className="error">Could not restore it: {restore.error.message}</p>}
      <p className="chat-gone-actions">
        {state.kind === "deleted" && (
          <Button size="sm" loading={restore.isPending} onClick={() => restore.mutate()}>
            Restore
          </Button>
        )}{" "}
        <Link className="link" to="/">
          Start a new chat
        </Link>
      </p>
    </div>
  );
}

/** `/c/:id`: the transcript, pinned to its newest line, with the composer underneath. */
export function ChatPage() {
  const { id } = useParams();
  const session = id && /^\d+$/.test(id) ? Number(id) : null;
  const chat = useSessionChat(session);
  const { turns, run } = chat;
  const running = Boolean(run && !run.error && !run.ended);
  const gone: ChatState | null = chat.error ? chatStateOf(chat.error) : null;
  const chatDown = useChatDown();
  const queryClient = useQueryClient();
  const saved = useQuery({ queryKey: ["chat-choice", session], queryFn: () => api.chatChoice(session as number), enabled: session !== null });
  const choice = saved.data ?? AUTO_CHOICE;
  const change = useMutation({
    mutationFn: (next: Partial<ChatChoice>) => api.setChatChoice(session as number, next),
    onMutate: (next) => queryClient.setQueryData<ChatChoice>(["chat-choice", session], { ...choice, ...next }),
    onSettled: () => queryClient.invalidateQueries({ queryKey: ["chat-choice", session] }),
  });
  const [pane, setPane] = useState<Artifact | null>(null);
  // With the Image chip on, the message is a drawing request; attached pictures go with either.
  const send = (text: string) => {
    const extras = composerExtras(session);
    const attached = extras.attachments;
    if (attached.length) setComposerExtras(session, { attachments: [] });
    if (extras.image) {
      const [from, ...references] = attached;
      chat.draw({ prompt: text, aspect: extras.aspect, ...(from ? { from_image: from } : {}), ...(references.length ? { reference_images: references } : {}) });
      return;
    }
    chat.send(text, { model: choice.model, thinking: choice.thinking }, attached);
    writeLast({ model: choice.model, thinking: choice.thinking });
  };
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
  const newestReply = lastReply >= 0 ? turns[lastReply] : undefined;
  // A reply that was a drawing from the Image chip is drawn again; any other is asked again.
  const againFor = (turn: (typeof turns)[number], text: string) => {
    const picture = turn.role === "assistant" ? turn.parts.find((part): part is ImagePart => part.kind === "image" && part.source === "chip") : undefined;
    if (picture) chat.draw({ prompt: picture.prompt, aspect: picture.aspect, count: picture.count, ...(picture.fromImage ? { from_image: picture.fromImage } : {}) });
    // Asked again in place: the answer it had is kept as version 1, behind the pager.
    else if (text) chat.again({ model: choice.model, thinking: choice.thinking });
  };
  const shown = run ? shownRun(run) : null;
  // What the turns' buttons do, read at the click: a stored turn is not drawn again for a new closure.
  const latest = useRef({ send, againFor, resume: chat.resume });
  latest.current = { send, againFor, resume: chat.resume };
  // The stored turns, then the run in flight drawn as turns of the same list.
  const liveView: LiveProps | undefined = run ? { pending: !run.ended, quietSince: run.quietSince, error: run.error && friendlyIds(run.error), failure: run.failure, drawing: run.drawing !== null } : undefined;
  const rows: { turn: Turn; live?: LiveProps }[] = [
    ...turns.map((turn) => ({ turn })),
    ...(shown?.user != null ? [{ turn: { role: "user" as const, text: shown.user, at: null }, live: liveView }] : []),
    ...(run && shown ? [{ turn: { role: "assistant" as const, parts: shown.parts, at: null, reply: null }, live: liveView }] : []),
  ];
  // Try again is a retry, not the same words sent again: a picture is drawn in place of its failed call, and a
  // reply goes on from the log. Only a message the server never took is sent again.
  const liveAgain =
    run?.error && (run.user !== null || run.retry)
      ? () => (run.drawing ? chat.draw({ ...run.drawing, again: true }) : run.stored || run.user === null ? chat.retry() : send(run.user))
      : undefined;

  // What every card can see of the rest of the chat: artifact versions, the pictures, and how to act in it.
  const everyPart: Part[] = useMemo(() => [...turns.flatMap((turn) => (turn.role === "assistant" ? turn.parts : [])), ...(shown?.parts ?? [])], [turns, shown?.parts]);
  const shared: ChatShared = useMemo(() => {
    const texts = everyPart.flatMap((part) => (part.kind === "text" ? [part.text] : []));
    const pictures = everyPart.filter((part): part is ImagePart => part.kind === "image");
    return {
      session,
      artifacts: artifactHistory(artifactsIn(texts)),
      gallery: shotsIn(pictures),
      images: imageVersions(pictures),
      running,
      ask: (text: string) => chat.send(text, { model: choice.model, thinking: choice.thinking }),
      newest: newestReply?.role === "assistant" && asked?.role === "user" ? { parts: newestReply.parts, again: (thinking) => chat.send(asked.text, { model: choice.model, thinking: thinking ?? choice.thinking }) } : null,
      draw: (request) => chat.draw(request),
      openPane: setPane,
    };
    // `chat` is rebuilt each render; its functions only close over the session and the runs.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [everyPart, session, running, choice.model, choice.thinking, newestReply, asked]);
  // The question waiting for him, if any: the thread brings it into view or marks the pill, and the dock asks it too.
  const asking = running ? waitingPermission(run?.parts) : null;
  const showAsking = () => {
    if (!asking) return;
    document.querySelector(`[data-attention="${CSS.escape(asking.id)}"]`)?.scrollIntoView({ block: "center", behavior: "smooth" });
  };
  // The terminal opens on the first output, never on a question; under 1400 px it is a sheet he can close.
  const [paneShut, setPaneShut] = useState<string | null>(null);
  const background = useBackgroundProcesses(session);
  const runningBackground = (background.data ?? []).filter((process) => !process.ended).length;
  const terminal = !pane && (hasCommands(turns, run ?? null) || runningBackground > 0);
  const newestCommand = terminal ? newestCommandId(turns, run ?? null) : null;
  // Ctrl+Z with no toast offering Undo: the newest edit whose slip shows Undo is undone.
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented || !(event.ctrlKey || event.metaKey) || !isUndoKey(event, focusNow())) return;
      if (document.querySelector("[data-undo-key]")) return;
      const edits = document.querySelectorAll<HTMLButtonElement>(".thread [data-undo-edit]");
      const newest = edits[edits.length - 1];
      if (!newest) return;
      event.preventDefault();
      newest.click();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
  const drift = everyPart.flatMap((part) => (part.kind === "note" && part.code === "selector_drift" ? [part.text] : [])).at(-1) ?? null;

  return (
    <div className="chat-page">
      <div className="chat-main">
        {/* The count of what this chat left running: a server or a tunnel that outlives its call. */}
        {runningBackground > 0 && paneShut !== null && (
          <button type="button" className="bg-count" onClick={() => setPaneShut(null)} title="Show what runs in the background">
            <span className="bg-process-dot" aria-hidden="true" /> {runningBackground} running
          </button>
        )}
        <ThreadScroller thread={session} count={turns.length + (run ? 2 : 0)} mine={said + (shown?.user != null ? 1 : 0)} following={running} attention={asking?.id ?? null}>
          <ChatSharedContext.Provider value={shared}>
          <PlanContext.Provider value={plans}>
            <Conversation className="thread">
              {chat.loading && <ThreadSkeleton />}
              {session === null && (
                <p className="quiet">
                  There is no conversation at this address. <Link className="link" to="/">Start a new chat</Link>
                </p>
              )}
              {session !== null && !chat.loading && !chat.error && turns.length === 0 && !run && <p className="quiet">Nothing has been said here yet.</p>}
              {gone && session !== null && <GoneState session={session} state={gone} onRetry={chat.reload} />}
              {rows.map(({ turn, live }, index) => {
                const day = turn.at ? new Date(turn.at) : null;
                const before = rows[index - 1]?.turn.at;
                const newDay = day !== null && (!before || dayKey(new Date(before)) !== dayKey(day));
                const newest = index === lastReply;
                // The footer measured on this page while it is open, else the one stored with the reply.
                // The model's own time is only known from the stored reply, so it joins the measured footer.
                const stored = turn.role === "assistant" ? statsOf(turn.reply) : undefined;
                const stats = turn.role === "assistant" ? (newest && chat.stats ? { ...chat.stats, modelSeconds: stored?.modelSeconds ?? null } : stored) : undefined;
                const cut = newest && turn.role === "assistant" && turn.reply?.truncated === true;
                // Keyed by place: the live run's turns take the keys its stored turns will have, so the hand-over keeps them.
                return (
                  <Fragment key={index}>
                    {newDay && <ThreadDay date={day} />}
                    <TurnView
                      turn={turn}
                      last={newest}
                      stats={stats}
                      live={live}
                      onAgain={live ? liveAgain : newest && asked?.role === "user" ? () => latest.current.againFor(turn, asked.text) : undefined}
                      onContinue={cut ? () => latest.current.resume() : undefined}
                      onAskAgain={!run && turn.role === "user" ? () => latest.current.send(turn.text) : undefined}
                    />
                  </Fragment>
                );
              })}
              {run?.error && choice.private && (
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
              {/* Pictures asked for while the chat was busy: each in its place at once, in the order asked. */}
              {queuedCards(chat.queued, running).map((card) => (
                <Fragment key={card.id}>
                  <UserBubble text={card.prompt} live />
                  <AssistantReply parts={[card]} pending live quietSince={card.startedAt ?? new Date().toISOString()} />
                </Fragment>
              ))}
            </Conversation>
          </PlanContext.Provider>
          </ChatSharedContext.Provider>
        </ThreadScroller>
        <div className="dock-fade">
          {session !== null && <DriftBanner model={choice.model} noted={drift} />}
          <div className="composer-notice composer-notice-dock">
            {asking ? (
              <ApprovalDock key={asking.id} session={session} card={asking} onShow={showAsking} />
            ) : chatDown ? (
              <ModelDownNotice down={chatDown}>No model is connected, so nothing can be written.</ModelDownNotice>
            ) : (
              session !== null && <ToolsHintLine choice={choice} disabled={running} onChange={(next) => change.mutate(next)} />
            )}
          </div>
          <Composer
            running={running}
            disabled={session === null || (gone !== null && gone.kind !== "failed") || (chatDown && !running && !choice.private)}
            placeholder={chatDown && !choice.private ? "No model is connected" : undefined}
            onSend={send}
            onStop={() => {
              // Stopped before anything was answered: his words come back to the box, so "stop, fix a word, send" is one edit.
              if (run?.user && !run.parts.some((part) => part.kind === "text" || part.kind === "tool")) fillComposer(session, run.user);
              chat.stop();
            }}
            session={session}
            footer={session !== null && <ChipRow session={session} choice={choice} hasMessages={turns.length > 0} disabled={running || saved.isLoading} onChange={(next) => change.mutate(next)} />}
          />
        </div>
      </div>
      <SidePane sheet={!pane} onClose={pane ? undefined : () => setPaneShut(newestCommand)}>
        {pane && (
          <ChatSharedContext.Provider value={shared}>
            <PanePreview key={pane.title} artifact={pane} onClose={() => setPane(null)} />
          </ChatSharedContext.Provider>
        )}
        {terminal && paneShut !== newestCommand && (
          <>
            <BackgroundProcesses session={session} />
            {hasCommands(turns, run ?? null) && (
              <Suspense fallback={<section aria-label="Terminal" aria-busy="true" style={{ width: 420, maxWidth: "100%", height: 240 }} />}>
                <TerminalPane session={session} turns={turns} run={run ?? null} />
              </Suspense>
            )}
          </>
        )}
      </SidePane>
    </div>
  );
}
