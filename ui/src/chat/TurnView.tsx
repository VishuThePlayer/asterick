import { Check, Copy } from "lucide-react";
import { useState } from "react";

import { Markdown } from "../components/Markdown";
import { IconButton } from "../ui/IconButton";
import { ChatWait } from "./ChatWait";
import { ToolRow } from "./ToolRow";
import type { Part, Turn } from "./turns";

export function UserBubble({ text }: { text: string }) {
  return (
    <div className="turn user">
      <p className="bubble">{text}</p>
    </div>
  );
}

/** An assistant reply: tool rows and serif markdown in the order they happened. */
export function AssistantReply({ parts, pending = false, error }: { parts: Part[]; pending?: boolean; error?: string | null }) {
  const text = parts.flatMap((part) => (part.kind === "text" ? [part.text] : [])).join("\n\n");
  return (
    <div className="turn assistant">
      {parts.map((part, index) =>
        part.kind === "text" ? <Markdown key={index}>{part.text}</Markdown> : <ToolRow key={part.id} tool={part} />,
      )}
      {pending && !error && awaitingModel(parts) && <ChatWait />}
      {error && <p className="error">{error}</p>}
      {text && !pending && <CopyAction text={text} />}
    </div>
  );
}

/** Before the first word, and between tool steps, the model is the thing being waited for. */
function awaitingModel(parts: Part[]): boolean {
  const last = parts.at(-1);
  return last === undefined || (last.kind === "tool" && last.state !== "running");
}

export function TurnView({ turn }: { turn: Turn }) {
  return turn.role === "user" ? <UserBubble text={turn.text} /> : <AssistantReply parts={turn.parts} />;
}

function CopyAction({ text }: { text: string }) {
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    await navigator.clipboard.writeText(text);
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  };
  return (
    <div className="reply-actions">
      <IconButton icon={copied ? Check : Copy} label={copied ? "Copied" : "Copy reply"} onClick={() => void copy()} />
    </div>
  );
}
