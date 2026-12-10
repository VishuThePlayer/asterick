import { useInfiniteQuery } from "@tanstack/react-query";
import { LoaderCircle } from "lucide-react";

import { api, type Draft, type FeedItem } from "../api";
import { Composer } from "../chat/Composer";
import type { Turn } from "../chat/turns";
import { AssistantReply, TurnView, UserBubble } from "../chat/TurnView";
import { useSessionChat } from "../chat/useSessionChat";
import { FeedRow } from "./FeedRow";
import { useDrafts, useEngineRunning, useXSession } from "./hooks";
import { NewsRun } from "./NewsRow";
import { EmptyState, SkeletonRows } from "./Placeholders";
import { StoryGroupRow } from "./StoryGroupRow";
import { groupByStory } from "./stories";
import { toBlocks, turnKeys, type Block, type Entry } from "./streamBlocks";
import { useDraftTriage } from "./useDraftTriage";

const PAGE_SIZE = 50;

const time = (iso: string | null | undefined) => (iso ? new Date(iso).getTime() : Number.POSITIVE_INFINITY);

/** Feed items and the X Manager chat, oldest first, in one column. The model never sees the feed. */
export function XStream() {
  const session = useXSession();
  const feed = useInfiniteQuery({
    queryKey: ["x-feed"],
    queryFn: ({ pageParam }) => api.xFeed(pageParam),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (last) => (last.length >= PAGE_SIZE ? last.at(-1)?.created_at : undefined),
  });
  const drafts = useDrafts();
  const triage = useDraftTriage();
  const engineRunning = useEngineRunning();
  const items = feed.data?.pages.flat() ?? [];
  const chat = useSessionChat(session, items.length);

  const blocks = toBlocks([...feedEntries(items), ...chatEntries(chat.turns)]);
  const empty = blocks.length === 0 && !chat.run && !feed.isLoading && !chat.loading;

  /** Drafts of one story become one row; the live copy from the drafts list wins over the feed's snapshot. */
  function feedEntries(feedItems: FeedItem[]): Entry[] {
    const live = new Map((drafts.data ?? []).map((draft) => [draft.id, draft]));
    const seen = new Set<number>();
    const feedDrafts: Draft[] = [];
    const rest: Entry[] = [];
    for (const item of feedItems) {
      if (item.kind === "draft" && item.draft) {
        if (seen.has(item.draft.id)) continue;
        seen.add(item.draft.id);
        const current = live.get(item.draft.id) ?? item.draft;
        if (!triage.isHeld(current)) feedDrafts.push(current);
      } else if (item.kind === "news" && item.story) {
        rest.push({ kind: "news", key: `news-${item.id}`, at: time(item.created_at), story: item.story, time: item.created_at });
      } else {
        rest.push({ kind: "item", key: `feed-${item.kind}-${item.id}`, at: time(item.created_at), item });
      }
    }
    const groups = groupByStory(feedDrafts).map((group): Entry => ({
      kind: "group",
      key: `group-${group.key}`,
      at: Math.max(...group.drafts.map((draft) => time(draft.created_at))),
      group,
    }));
    return [...rest, ...groups];
  }

  function chatEntries(turns: Turn[]): Entry[] {
    const keys = turnKeys(turns);
    return turns.map((turn, index): Entry => ({ kind: "turn", key: keys[index] ?? `turn-${index}`, at: time(turn.at), turn }));
  }

  function renderBlock(block: Block) {
    if (block.kind === "day") return <h2 className="day-label">{block.label}</h2>;
    if (block.kind === "news") return <NewsRun items={block.items} />;
    const { entry } = block;
    if (entry.kind === "group") return <StoryGroupRow group={entry.group} onDiscard={triage.discard} />;
    if (entry.kind === "turn") return <TurnView turn={entry.turn} />;
    if (entry.kind === "item") return <FeedRow item={entry.item} />;
    return null;
  }

  return (
    <div className="chat-page">
      <div className="scroll" ref={chat.scroller} onScroll={chat.onScroll}>
        <div className="column stream">
          {engineRunning && (
            <p className="live-row" role="status">
              <LoaderCircle className="spin" aria-hidden="true" /> Drafting… reviewing
            </p>
          )}
          {feed.hasNextPage && (
            <button type="button" className="chip-btn center" disabled={feed.isFetchingNextPage} onClick={() => void feed.fetchNextPage()}>
              {feed.isFetchingNextPage ? "Loading…" : "Earlier"}
            </button>
          )}
          {(feed.isLoading || drafts.isLoading) && <SkeletonRows />}
          {empty && <EmptyState>Nothing in the stream yet.</EmptyState>}
          {blocks.map((block) => (
            <div key={block.key} className="stream-item">{renderBlock(block)}</div>
          ))}
          {chat.run && (
            <>
              <UserBubble text={chat.run.user} />
              <AssistantReply parts={chat.run.parts} pending error={chat.run.error} />
            </>
          )}
        </div>
      </div>
      <div className="dock-fade">
        <Composer
          running={Boolean(chat.run && !chat.run.error)}
          disabled={session === null}
          placeholder={session === null ? "X Manager chat is not available on this server yet" : "Ask X Manager"}
          onSend={chat.send}
          onStop={chat.stop}
        />
      </div>
      {triage.toast}
    </div>
  );
}
