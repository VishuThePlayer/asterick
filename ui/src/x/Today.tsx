import { motion } from "motion/react";

import { ScrollPage } from "../components/ScrollPage";
import { pageIn } from "../ui/motion";
import { useDrafts } from "./hooks";
import { LivePosts } from "./LivePosts";
import { OnXStrip } from "./OnX";
import { buildQueue } from "./stories";
import { BipCandidates, BuildInPublicSection } from "./today/BuildInPublicSection";
import { PasteLink } from "./today/PasteLink";
import { RepliesSection } from "./today/RepliesSection";

/**
 * What needs him today, in the order he works: the day's project post and the replies; then, in the aside (a second
 * column on a wide screen, under the rest otherwise), what is live on X, any post by its link, and what could be posted.
 */
export function Today() {
  return (
    <ScrollPage>
      <motion.div className="x-page page-split" variants={pageIn} initial="hidden" animate="shown">
        <div className="x-page">
          <BuildInPublicSection candidates={false} />
          <RepliesSection paste={false} />
        </div>
        <aside className="page-aside" aria-label="Also today">
          <OnXSection />
          <PasteLink />
          <BipCandidates />
        </aside>
      </motion.div>
    </ScrollPage>
  );
}

/** His posts in their first hour, and the posts Asterick is looking for on X or could not find. */
function OnXSection() {
  const drafts = useDrafts();
  const queue = drafts.data ? buildQueue(drafts.data) : null;
  return (
    <section className="x-section" aria-labelledby="today-onx">
      <div className="x-section-head">
        <h2 id="today-onx" className="section-title">
          On X now
        </h2>
      </div>
      {drafts.error && <p className="error">{drafts.error.message}</p>}
      <LivePosts />
      {queue && <OnXStrip rows={queue.onX} />}
      <p className="quiet x-onx-empty">Nothing of yours is in its first hour, and nothing is waiting to be found on X.</p>
    </section>
  );
}
