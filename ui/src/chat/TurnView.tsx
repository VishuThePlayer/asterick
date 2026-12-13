import { Markdown } from "../components/Markdown";
import { MessageActions, type MessageActionKey } from "../kit/affect/MessageActions";
import { ConversationBubble, ConversationContent } from "../kit/Bubble";
import { Button } from "../ui/Button";
import { ChatWait } from "./ChatWait";
import type { ReplyStats, Served } from "./runs";
import { PART_VIEWS } from "./parts";
import { ToolCalls } from "./ToolRow";
import type { Part, ToolPart, Turn } from "./turns";
import { modelName } from "../modelNames";

const clockTime = (iso: string) => new Date(iso).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
const fullTime = (iso: string) => new Date(iso).toLocaleString([], { weekday: "long", day: "numeric", month: "long", year: "numeric", hour: "2-digit", minute: "2-digit" });

/** When a message was said: the clock time, with the whole date on hover. */
function Said({ at }: { at: string }) {
  return (
    <time dateTime={at} title={fullTime(at)}>
      {clockTime(at)}
    </time>
  );
}

type UserProps = { text: string; at?: string | null; /** Just sent: it comes in. */ live?: boolean };

/** What he said, on his side. Its time and Copy are beside it on hover or focus. */
export function UserBubble({ text, at, live = false }: UserProps) {
  return (
    <ConversationBubble align="end" animated={live} data-ui-message="">
      <ConversationContent>{text}</ConversationContent>
      <MessageActions className="said-actions" text={text} actions={["copy"]} align="end" label="Your message">
        {at ? <Said at={at} /> : null}
      </MessageActions>
    </ConversationBubble>
  );
}

type ReplyProps = {
  parts: Part[];
  at?: string | null;
  /** Still arriving. */
  pending?: boolean;
  error?: string | null;
  /** Part of the run in flight, not of the stored log: it comes in. */
  live?: boolean;
  /** The newest reply keeps its actions on show; older ones show them on hover or focus. */
  last?: boolean;
  /** How the reply went, for the newest one. */
  stats?: ReplyStats;
  /** Sends the question again. */
  onAgain?: () => void;
  /** Carries on a reply the output limit cut off. */
  onContinue?: () => void;
};

/** An assistant reply: tool calls and serif markdown in the order they happened, then what can be done with it. */
export function AssistantReply({ parts, at, pending = false, error, live = false, last = false, stats, onAgain, onContinue }: ReplyProps) {
  const blocks = blocksOf(parts);
  const text = parts.flatMap((part) => (part.kind === "text" ? [part.text] : [])).join("\n\n");
  const actions: MessageActionKey[] = [...(text ? (["copy"] as const) : []), ...(onAgain ? (["regenerate"] as const) : [])];
  return (
    <ConversationBubble variant="ghost" className="reply" animated={live} data-ui-message="">
      {blocks.map((block, index) =>
        block.kind === "text" ? (
          <Markdown key={index} streaming={pending && !error && index === blocks.length - 1}>
            {block.text}
          </Markdown>
        ) : block.kind === "tools" ? (
          <ToolCalls key={block.tools[0]?.id ?? index} tools={block.tools} />
        ) : (
          <PartBlock key={index} part={block.part} />
        ),
      )}
      {pending && !error && awaitingModel(parts) && <ChatWait />}
      {onContinue && (
        <p className="quiet reply-cut" role="note">
          <span>The answer stopped at the output limit.</span>{" "}
          <Button size="sm" variant="ghost" onClick={onContinue}>
            Continue
          </Button>
        </p>
      )}
      {error && (
        <p className="error reply-error" role="alert">
          <span>{error}</span>
          {onAgain && (
            <Button size="sm" variant="ghost" onClick={onAgain}>
              Try again
            </Button>
          )}
        </p>
      )}
      {!pending && (
        <MessageActions className="reply-actions" text={text || undefined} actions={actions} regenerateLabel="Ask again" onRegenerate={onAgain} quiet={!last} label="Reply">
          {at || stats ? (
            <>
              {at && <Said at={at} />}
              {at && stats && <span aria-hidden="true">·</span>}
              {stats && (
                <span>
                  {stats.served && `${servedLabel(stats.served)} · `}
                  {plausibleRate(stats.tokensPerSecond) && `${stats.tokensPerSecond} tok/s · `}
                  {stats.seconds} s
                </span>
              )}
            </>
          ) : null}
        </MessageActions>
      )}
    </ConversationBubble>
  );
}

/** A rate over this is a timing that went wrong, as replies stored before the server checked it can carry. */
const MAX_RATE = 2000;

function plausibleRate(rate: number | null): rate is number {
  return rate !== null && rate > 0 && rate <= MAX_RATE;
}

/** The footer's model, as "Claude Sonnet, without tools" when it answered without them. */
function servedLabel(served: Served): string {
  return served.tools ? modelName(served.model) : `${modelName(served.model)}, without tools`;
}

/** A part of a kind drawn by a later level, from `PART_VIEWS`; nothing when no view is listed for it. */
function PartBlock({ part }: { part: Part }) {
  const View = PART_VIEWS[part.kind];
  return View ? <View part={part} /> : null;
}

type Block = { kind: "text"; text: string } | { kind: "tools"; tools: ToolPart[] } | { kind: "part"; part: Part };

/** Calls made one after another, with no words between them, are one block. */
function blocksOf(parts: Part[]): Block[] {
  const blocks: Block[] = [];
  for (const part of parts) {
    const last = blocks.at(-1);
    if (part.kind === "text") blocks.push(part);
    else if (part.kind !== "tool") blocks.push({ kind: "part", part });
    else if (last?.kind === "tools") last.tools.push(part);
    else blocks.push({ kind: "tools", tools: [part] });
  }
  return blocks;
}

/** Before the first word, and between tool steps, the model is the thing being waited for. */
function awaitingModel(parts: Part[]): boolean {
  const last = parts.at(-1);
  return last === undefined || (last.kind === "tool" && last.state !== "running");
}

type TurnProps = { turn: Turn; last?: boolean; stats?: ReplyStats; onAgain?: () => void; onContinue?: () => void };

export function TurnView({ turn, last, stats, onAgain, onContinue }: TurnProps) {
  return turn.role === "user" ? (
    <UserBubble text={turn.text} at={turn.at} />
  ) : (
    <AssistantReply parts={turn.parts} at={turn.at} last={last} stats={stats} onAgain={onAgain} onContinue={onContinue} />
  );
}
