import { useQuery, useQueryClient } from "@tanstack/react-query";
import { motion } from "motion/react";
import { lazy, memo, Suspense, useEffect, useRef, useState, type ReactNode } from "react";
import { useParams } from "react-router";

import { api, type ChatChoice } from "../api";
import { Markdown } from "../components/MarkdownLazy";
import { Popover, popoverRow } from "../kit/arc/Popover";
import { MessageActions, type MessageActionKey } from "../kit/affect/MessageActions";
import { ConversationBubble, ConversationContent } from "../kit/Bubble";
import { Button } from "../ui/Button";
import { useNow } from "../jobs/hooks";
import { ChatWait } from "./ChatWait";
import type { ReplyStats, Served } from "./runs";
import { PART_VIEWS } from "./parts";
import { buildWords, servedText } from "./parts/notices";
import { splitArtifacts } from "./parts/artifact";
import { ActionCard } from "./parts/ActionCard";
import { actionCard, type TypedFailure } from "./parts/notes";
import { stageLine, textBlocks } from "./parts/streaming";
import { ToolCalls } from "./ToolRow";
import { blocksOf } from "./blocks";
import { statsOf, waitFor, type Part, type Turn } from "./turns";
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
  /** The error's code and the action it asks for: drawn as a card with the buttons that fix it. */
  failure?: TypedFailure | null;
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
  /** For a reply in flight: when the run last said anything. */
  quietSince?: string;
  /** A drawing from the Image chip: once its picture is settled, nothing more is written. */
  drawing?: boolean;
  /** ‹ 1 / 2 › when the question was asked again: the answers kept as versions. */
  pager?: ReactNode;
};

/** An assistant reply: tool calls and serif markdown in the order they happened, then what can be done with it. */
export function AssistantReply({ parts, at, pending = false, error, failure = null, live = false, last = false, stats, onAgain, onContinue, quietSince, drawing = false, pager = null }: ReplyProps) {
  const blocks = blocksOf(parts);
  const text = parts.flatMap((part) => (part.kind === "text" ? [part.text] : [])).join("\n\n");
  const actions: MessageActionKey[] = [...(text ? (["copy"] as const) : []), ...(onAgain ? (["regenerate"] as const) : [])];
  return (
    <ConversationBubble variant="ghost" className="reply" animated={live} data-ui-message="">
      {blocks.map((block, index) =>
        block.kind === "text" ? (
          <TextBlock key={index} text={block.text} streaming={pending && !error && index === blocks.length - 1} at={at ?? null} model={stats?.served?.model ?? null} />
        ) : block.kind === "tools" ? (
          <ToolCalls key={block.tools[0]?.id ?? index} tools={block.tools} open={last || live} />
        ) : (
          <PartBlock key={index} part={block.part} />
        ),
      )}
      {pending && !error && <Working parts={parts} since={quietSince} drawing={drawing} />}
      {onContinue && (
        <p className="quiet reply-cut" role="note">
          <span>The answer stopped at the output limit.</span>{" "}
          <Button size="sm" variant="ghost" onClick={onContinue}>
            Continue
          </Button>
        </p>
      )}
      {error && failure && actionCard(failure) ? (
        <ActionCard failure={failure} onRetry={onAgain} />
      ) : error && (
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
          {pager}
          {at || stats ? (
            <>
              {at && <Said at={at} />}
              {at && stats && <span aria-hidden="true">·</span>}
              {stats && (
                <span>
                  {stats.served && `${servedLabel(stats.served)} · `}
                  {buildWords(stats.served?.build, parts) && <span className="served-build">{buildWords(stats.served?.build, parts)} · </span>}
                  {plausibleRate(stats.tokensPerSecond) && `${stats.tokensPerSecond} tok/s · `}
                  {footerSeconds(stats)}
                </span>
              )}
            </>
          ) : null}
        </MessageActions>
      )}
      {!pending && onAgain && <RetryOn onAgain={onAgain} served={stats?.served?.model ?? null} />}
    </ConversationBubble>
  );
}

/**
 * Retry on another model: the chat's model is set to the pick, then the same question is sent again,
 * so the L2 choice route carries the model and the footer names it.
 */
function RetryOn({ onAgain, served }: { onAgain: () => void; served: string | null }) {
  const { id } = useParams();
  const session = id && /^\d+$/.test(id) ? Number(id) : null;
  const queryClient = useQueryClient();
  const button = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const [picked, setPicked] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const models = useQuery({ queryKey: ["chat-models"], queryFn: api.chatModels, staleTime: 15_000, enabled: open });
  const choice = useQuery({ queryKey: ["chat-choice", session], queryFn: () => api.chatChoice(session as number), enabled: session !== null });
  // The page hands down a fresh `onAgain` once it has the new model, so the question is sent from that render.
  useEffect(() => {
    if (picked !== null && choice.data?.model === picked) {
      setPicked(null);
      onAgain();
    }
  }, [picked, choice.data?.model, onAgain]);
  if (session === null || choice.data?.private) return null;
  const current = choice.data?.model ?? "auto";
  const rows = (models.data ?? []).filter((row) => row.available && row.id !== current && row.id !== served && row.id !== "glm");

  const retry = async (model: string) => {
    setOpen(false);
    setError(null);
    try {
      const saved = await api.setChatChoice(session, { model });
      queryClient.setQueryData<ChatChoice>(["chat-choice", session], saved);
      setPicked(model);
    } catch (failed) {
      setError(failed instanceof Error ? failed.message : String(failed));
    }
  };

  return (
    <>
      <Button ref={button} size="sm" variant="ghost" className="retry-on" aria-haspopup="dialog" aria-expanded={open} disabled={picked !== null} onClick={() => setOpen((was) => !was)}>
        Retry on another model
      </Button>
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      <Popover open={open} onClose={() => setOpen(false)} anchor={button} label="Retry on another model" className="choice-panel">
        <div className="choice-rows">
          {models.isLoading && <p className="choice-note">Reading the models…</p>}
          {models.error && <p className="choice-note error">{models.error.message}</p>}
          {models.data && rows.length === 0 && <p className="choice-note">No other model can answer now.</p>}
          {rows.map((row) => (
            <motion.button key={row.id} variants={popoverRow} type="button" className="choice-row" onClick={() => void retry(row.id)}>
              <span className="choice-row-name">{modelName(row.id)}</span>
              <span className="choice-row-line">{row.group}</span>
            </motion.button>
          ))}
        </div>
      </Popover>
    </>
  );
}

/** The model's own time when it is known and differs, with the whole wait on hover: "41 s", not "494 s". */
function footerSeconds(stats: ReplyStats) {
  const own = stats.modelSeconds;
  if (own == null || own >= stats.seconds) return `${stats.seconds} s`;
  return (
    <span className="served-seconds" title={`${stats.seconds} s in all, with tools and waiting for you`}>
      {own} s
    </span>
  );
}

/** A rate over this is a timing that went wrong, as replies stored before the server checked it can carry. */
const MAX_RATE = 2000;

function plausibleRate(rate: number | null): rate is number {
  return rate !== null && rate > 0 && rate <= MAX_RATE;
}

/** The footer's model, as "Claude Sonnet, without tools" when it answered without them. */
function servedLabel(served: Served): string {
  return servedText(served.model, served.tools, modelName);
}

/**
 * Words, with any artifact in them drawn as a card in its place, streaming or not: a file being written is already
 * its card (in its writing state), so the end of the run swaps nothing. While it streams, finished blocks are frozen
 * and only the last one is parsed again.
 */
// On first use: most replies hold no artifact.
const ArtifactCard = lazy(() => import("./parts/ArtifactCard").then((module) => ({ default: module.ArtifactCard })));

function TextBlock({ text, streaming, at, model }: { text: string; streaming: boolean; at: string | null; model: string | null }) {
  return (
    <>
      {splitArtifacts(text, { open: streaming }).map((segment, index, all) =>
        segment.kind === "text" ? (
          <ProseBlocks key={index} text={segment.text} streaming={streaming && index === all.length - 1} />
        ) : (
          <Suspense key={index} fallback={<section className="artifact" aria-busy="true" style={{ height: 160 }} />}>
            <ArtifactCard artifact={segment.artifact} at={at} model={model} />
          </Suspense>
        ),
      )}
    </>
  );
}

/**
 * Prose as one memoised block per paragraph: while it streams a new word re-parses only the last, and a stored reply
 * is drawn by the same blocks, so the end of a run changes no element.
 */
function ProseBlocks({ text, streaming }: { text: string; streaming: boolean }) {
  const blocks = textBlocks(text);
  return (
    <>
      {blocks.map((block, index) => (
        <StillMarkdown key={index} text={block} streaming={streaming && index === blocks.length - 1} />
      ))}
    </>
  );
}

const StillMarkdown = memo(function StillMarkdown({ text, streaming }: { text: string; streaming: boolean }) {
  return <Markdown streaming={streaming}>{text}</Markdown>;
});

/** A part of a kind drawn by a later level, from `PART_VIEWS`; nothing when no view is listed for it. */
function PartBlock({ part }: { part: Part }) {
  const View = PART_VIEWS[part.kind];
  return View ? <View part={part} /> : null;
}

/**
 * The line under a reply in flight while the model is what is being waited for: before its first
 * word, and while it writes its next step, which can be minutes of a tool call nothing streams of.
 */
function Working({ parts, since, drawing }: { parts: Part[]; since?: string; drawing: boolean }) {
  const now = useNow();
  const wait = waitFor(parts, since ? now - new Date(since).getTime() : 0, drawing);
  if (wait === null) return null;
  return <ChatWait since={wait === "writing" ? since : undefined} stage={stageLine(parts, now)} />;
}

/** What only a reply in flight has: drawn by the same view as a stored turn, so the end of a run is a prop change. */
export type LiveProps = Pick<ReplyProps, "pending" | "quietSince" | "error" | "failure" | "drawing">;

type TurnProps = {
  turn: Turn;
  last?: boolean;
  stats?: ReplyStats;
  onAgain?: () => void;
  onContinue?: () => void;
  /** Set while this turn is part of the run in flight. */
  live?: LiveProps;
  /** For a question no reply came to: asks it again (the server answers it where it stands). */
  onAskAgain?: () => void;
};

const sameStats = (a?: ReplyStats, b?: ReplyStats) =>
  a === b || (a !== undefined && b !== undefined && a.seconds === b.seconds && a.tokensPerSecond === b.tokensPerSecond && a.modelSeconds === b.modelSeconds && a.served?.model === b.served?.model && a.served?.tools === b.served?.tools && a.served?.build === b.served?.build);

/**
 * A stored turn is drawn again only when it changed: its turn, its place as the newest, its footer, which actions it
 * offers. The page hands down callbacks that read its latest state, so their identity is not compared.
 */
export const TurnView = memo(TurnViewOf, (a, b) =>
  a.turn === b.turn && a.last === b.last && a.live === b.live && sameStats(a.stats, b.stats) && !a.onAgain === !b.onAgain && !a.onContinue === !b.onContinue && !a.onAskAgain === !b.onAskAgain,
);

function TurnViewOf({ turn, last, stats, onAgain, onContinue, live, onAskAgain }: TurnProps) {
  // Which answer the pager shows: the newest unless he paged back.
  const [picked, setPicked] = useState<number | null>(null);
  if (turn.role === "user")
    return (
      <>
        <UserBubble text={turn.text} at={turn.at} live={live !== undefined} />
        {turn.unanswered && onAskAgain !== undefined && <NoReply onAskAgain={onAskAgain} />}
      </>
    );
  const all = [...(turn.versions ?? []), turn];
  const index = Math.min(picked ?? all.length - 1, all.length - 1);
  const shown = all[index] ?? turn;
  const newest = index === all.length - 1;
  const pager =
    all.length > 1 ? (
      <span className="reply-versions" role="group" aria-label="Answers">
        <button type="button" aria-label="Earlier answer" disabled={index === 0} onClick={() => setPicked(index - 1)}>
          ‹
        </button>
        <span aria-live="polite">
          {index + 1} / {all.length}
        </span>
        <button type="button" aria-label="Later answer" disabled={newest} onClick={() => setPicked(index + 1)}>
          ›
        </button>
      </span>
    ) : null;
  return (
    <AssistantReply
      parts={shown.parts}
      at={shown.at}
      last={last}
      stats={newest ? stats : (statsOf(shown.reply) ?? undefined)}
      onAgain={onAgain}
      onContinue={newest ? onContinue : undefined}
      live={live !== undefined}
      pager={pager}
      {...live}
    />
  );
}

/** The stored-looking line under a question that got no answer: it was stopped or failed. */
function NoReply({ onAskAgain }: { onAskAgain: () => void }) {
  return (
    <p className="quiet no-reply" role="note">
      <span>No reply (stopped)</span>
      <Button size="sm" variant="ghost" onClick={onAskAgain}>
        Ask again
      </Button>
    </p>
  );
}
