import { motion } from "motion/react";
import type { ReactNode } from "react";

import { ScrollPage } from "../components/ScrollPage";
import { Accordion } from "../kit/arc/Accordion";
import { pageIn } from "../ui/motion";
import { SkeletonList } from "../ui/Skeleton";
import { History } from "./bip/History";
import { DraftItem } from "./DraftItem";
import { useAutopilot, useDrafts, useMe } from "./hooks";
import { JumpNav } from "./JumpNav";
import { Log } from "./posts/Log";
import { Numbers } from "./posts/Numbers";
import { PostTable } from "./posts/PostTable";
import { Scheduled } from "./posts/Scheduled";
import { ShipLogButton, ShipLogPanel } from "./ShipLogPanel";
import { buildQueue } from "./stories";
import { pastStories, useBuildInPublic } from "./today/BuildInPublicSection";
import { useDraftTriage } from "./useDraftTriage";

function Section({ id, title, note, action, children }: { id: string; title: string; note?: ReactNode; action?: ReactNode; children: ReactNode }) {
  return (
    <section id={id} className="x-section" aria-labelledby={`${id}-title`} tabIndex={-1}>
      <div className="x-section-head">
        <h2 id={`${id}-title`} className="section-title">
          {title}
        </h2>
        {note && <span className="x-sub-note">{note}</span>}
        {action && <span className="x-section-action">{action}</span>}
      </div>
      {children}
    </section>
  );
}

/**
 * What was done and how it did: the log, his posts, the stories, the old drafts; and in the aside (a second column on
 * a wide screen, under the rest otherwise) what is scheduled on X and the numbers.
 */
export function Posts() {
  const scheduled = useAutopilot().data?.scheduled.length;
  return (
    <ScrollPage>
      <motion.div className="x-page" variants={pageIn} initial="hidden" animate="shown">
        <JumpNav
          label="On this page"
          items={[
            { id: "log", label: "Log" },
            { id: "your-posts", label: "Your posts" },
            { id: "stories", label: "Story history" },
            { id: "old-drafts", label: "Old drafts" },
            { id: "scheduled", label: "Scheduled on X", note: scheduled },
            { id: "numbers", label: "Numbers" },
          ]}
        />
        <div className="page-split">
          <div className="x-page">
            <Section id="log" title="Log">
              <Log />
            </Section>
            <Section id="your-posts" title="Your posts">
              <PostTable />
            </Section>
            <Section id="stories" title="Story history" action={<ShipLogButton />}>
              <Stories />
            </Section>
            <Section id="old-drafts" title="Old drafts">
              <OldDrafts />
            </Section>
          </div>
          <aside className="page-aside page-aside-static" aria-label="Scheduled and numbers">
            <Section id="scheduled" title="Scheduled on X">
              <Scheduled />
            </Section>
            <Section id="numbers" title="Numbers">
              <Numbers />
            </Section>
          </aside>
        </div>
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
    <Accordion
      className="old-drafts"
      label="Old drafts"
      items={[
        {
          id: "old",
          title: `${stories.length} ${stories.length === 1 ? "story" : "stories"}${expired > 0 ? `, ${expired} expired` : ""}`,
          meta: all.length,
          content: (
            <ul className="sg-cards">
              {stories.map((story) => (
                <DraftItem key={story.key} story={story} me={me} onDiscard={triage.discard} />
              ))}
            </ul>
          ),
        },
      ]}
    />
  );
}
