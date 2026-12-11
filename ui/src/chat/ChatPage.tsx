import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useNavigate, useParams } from "react-router";

import { api } from "../api";
import { Composer } from "./Composer";
import { useRuns } from "./runs";
import { AssistantReply, TurnView, UserBubble } from "./TurnView";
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
  const start = useMutation({
    mutationFn: async (text: string) => {
      const id = await api.createSession();
      void ask(id, text);
      return id;
    },
    onSuccess: async (id) => {
      await queryClient.invalidateQueries({ queryKey: ["sessions"] });
      void navigate(`/c/${id}`);
    },
  });

  return (
    <div className="chat-empty">
      <h1 className="greeting">{greeting()}</h1>
      <Composer running={start.isPending} placeholder="How can I help you today?" onSend={start.mutate} onStop={() => undefined} />
      {start.error && <p className="error">{start.error.message}</p>}
    </div>
  );
}

/** `/c/:id`: the transcript with the composer pinned underneath. */
export function ChatPage() {
  const { id } = useParams();
  const session = id && /^\d+$/.test(id) ? Number(id) : null;
  const chat = useSessionChat(session);

  return (
    <div className="chat-page">
      <div className="scroll" ref={chat.scroller} onScroll={chat.onScroll}>
        <div className="column">
          {chat.turns.map((turn, index) => (
            <TurnView key={index} turn={turn} />
          ))}
          {chat.stats && !chat.run && (
            <p className="mono reply-meta">
              {chat.stats.tokensPerSecond !== null && `${chat.stats.tokensPerSecond} tok/s · `}
              {chat.stats.seconds} s
            </p>
          )}
          {chat.run && (
            <>
              <UserBubble text={chat.run.user} />
              <AssistantReply parts={chat.run.parts} pending error={chat.run.error} />
            </>
          )}
        </div>
      </div>
      <div className="dock-fade">
        <Composer running={Boolean(chat.run && !chat.run.error)} onSend={chat.send} onStop={chat.stop} />
      </div>
    </div>
  );
}
