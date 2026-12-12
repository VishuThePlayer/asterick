import { motion } from "motion/react";
import type { ReactNode } from "react";

import { ScrollPage } from "../components/ScrollPage";
import { pageIn } from "../ui/motion";
import { SkeletonList } from "../ui/Skeleton";
import { History } from "./bip/History";
import { DraftItem } from "./DraftItem";
import { useAutopilot, useDrafts, useMe } from "./hooks";
import { JumpNav } from "./JumpNav";
import { Log, Scheduled } from "./posts/Log";
import { Numbers } from "./posts/Numbers";
import { PostTable } from "./posts/PostTable";
import { ShipLogPanel } from "./ShipLogPanel";
import { buildQueue } from "./stories";
import { pastStories, useBuildInPublic } from "./today/BuildInPublicSection";
import { useDraftTriage } from "./useDraftTriage";

function Section({ id, title, note, children }: { id: string; title: string; note?: ReactNode; children: ReactNode }) {
  return (
    <section id={id} className="x-section" aria-labelledby={`${id}-title`} tabIndex={-1}>
      <div className="x-section-head">
        <h2 id={`${id}-title`} className="section-title">
          {title}
        </h2>
        {note && <span className="mono">{note}</span>}
      </div>
      {children}
    </section>
  );
}

/** What is on its way, what was done, and how it did: scheduled posts, the log, the numbers, the stories, the old drafts. */
export function Posts() {
  const scheduled = useAutopilot().data?.scheduled.length;
  return (
    <ScrollPage wide>
      <motion.div className="x-page" variants={pageIn} initial="hidden" animate="shown">
        <JumpNav
          label="On this page"
          items={[
            { id: "scheduled", label: "Scheduled on X", note: scheduled },
            { id: "log", label: "Log" },
            { id: "numbers", label: "Numbers" },
            { id: "your-posts", label: "Your posts" },
            { id: "stories", label: "Story history" },
            { id: "old-drafts", label: "Old drafts" },
          ]}
        />
        <Section id="scheduled" title="Scheduled on X" note="X holds these and publishes them at their time">
          <Scheduled />
        </Section>
        <Section id="log" title="Log" note="every send, skip and failure, with the work behind it">
          <Log />
        </Section>
        <Section id="numbers" title="Numbers">
          <Numbers />
        </Section>
        <Section id="your-posts" title="Your posts" note="a row opens its numbers">
          <PostTable />
        </Section>
        <Section id="stories" title="Story history">
          <Stories />
        </Section>
        <Section id="old-drafts" title="Old drafts">
          <OldDrafts />
        </Section>
      </motion.div>
    </ScrollPage>
  );
}

/** The project posts that went out and the stories of earlier days, then what else was made from his own work. */
function Stories() {
  const { query } = useBuildInPublic();
  const view = query.data;
  return (
    <>
      {query.isLoading && <SkeletonList rows={3} height={48} />}
      {query.error && !view && <p className="error">Story history could not load: {query.error.message}</p>}
      {view && <History stories={pastStories(view)} auto={view.auto} posting={view.posting} />}
      <ShipLogPanel />
    </>
  );
}

/** Drafts from before the three tabs, mostly news takes: closed by default, each still postable or discardable. */
function OldDrafts() {
  const drafts = useDrafts();
  const triage = useDraftTriage();
  const me = useMe();
  if (drafts.isLoading) return <SkeletonList rows={1} height={40} />;
  if (drafts.error) return <p className="error">Old drafts could not load: {drafts.error.message}</p>;
  // A project story's draft lives on its story card, so only the others are old drafts.
  const waiting = (drafts.data ?? []).filter((draft) => !triage.isHeld(draft) && draft.auto?.state !== "scheduled");
  const stories = buildQueue(waiting).stories;
  const all = stories.flatMap((story) => story.drafts);
  const expired = all.filter((draft) => draft.expires_at !== null && new Date(draft.expires_at).getTime() < Date.now()).length;
  if (stories.length === 0) return <p className="quiet">No old drafts are waiting.</p>;
  return (
    <details className="x-fold">
      <summary>
        {all.length} {all.length === 1 ? "draft" : "drafts"} in {stories.length} {stories.length === 1 ? "story" : "stories"}
        {expired > 0 && <span className="mono"> · {expired} expired</span>}
        <span className="mono"> · Ctrl+Z undoes a discard</span>
      </summary>
      <ul className="sg-list sg-grid">
        {stories.map((story) => (
          <DraftItem key={story.key} story={story} me={me} onDiscard={triage.discard} />
        ))}
      </ul>
    </details>
  );
}
