import { RefreshCw } from "lucide-react";
import { motion } from "motion/react";
import { useEffect, useRef, type KeyboardEvent, type ReactNode } from "react";
import { useLocation, useNavigate } from "react-router";

import { ScrollPage } from "../components/ScrollPage";
import { Button } from "../ui/Button";
import { pageIn } from "../ui/motion";
import { SkeletonList } from "../ui/Skeleton";
import { Projects } from "./bip/Projects";
import { useAuthors, useAutopilot, useRules, useSearches } from "./hooks";
import { modeOf, MODE_WORD } from "./pilot";
import { AccountsSection } from "./setup/AccountsSection";
import { AutomationSection } from "./setup/AutomationSection";
import { VoiceRulesSection } from "./setup/VoiceRulesSection";
import { useBuildInPublic, useSyncGithub } from "./today/BuildInPublicSection";

type SectionId = "automation" | "accounts" | "voice" | "projects";
const SECTIONS: { id: SectionId; title: string; about: string }[] = [
  { id: "automation", title: "Automation", about: "Caps, hours, kinds, gap, reach and the dry run." },
  { id: "accounts", title: "Accounts and searches", about: "Who is read, who gets Auto replies, and who never gets one." },
  { id: "voice", title: "Voice and rules", about: "What the writers are told, and the lines they learn your voice from." },
  { id: "projects", title: "Projects", about: "Which repos may be posted about." },
];
/** Old links: `#learned` was the rules page. */
const ALIAS: Record<string, SectionId> = { learned: "voice", rules: "voice", searches: "accounts" };

/** One line under each section's name in the rail, from live data, so the rail says something before a click. */
function useRailNotes(): Record<SectionId, string | null> {
  const autopilot = useAutopilot().data;
  const authors = useAuthors().data;
  const searches = useSearches().data;
  const rules = useRules().data;
  const projects = useBuildInPublic().query.data?.projects;
  return {
    automation: autopilot ? `Replies ${MODE_WORD[modeOf(autopilot, "replies")]} · Posts ${MODE_WORD[modeOf(autopilot, "posts")]}${autopilot.dry_run ? " · dry run" : ""}` : null,
    accounts: authors ? `${authors.authors.filter((author) => author.status === "active").length} accounts · ${searches?.searches.length ?? 0} searches · reading ${authors.reply_loop.on ? "on" : "off"}` : null,
    voice: rules ? `${rules.filter((rule) => rule.status === "active").length} rules on` : null,
    projects: projects ? `${projects.filter((project) => project.may_post && project.status === "active").length} may be posted about` : null,
  };
}

/** Four sections, one open at a time, chosen in the rail or by `#automation`, `#accounts`, `#voice`, `#projects`. */
export function Setup({ section: fixed }: { /** Shows this section whatever the link says: for the ship log's screenshots. */ section?: SectionId } = {}) {
  const { hash } = useLocation();
  const navigate = useNavigate();
  const rail = useRef<HTMLDivElement>(null);
  const name = hash.replace(/^#/, "");
  const open: SectionId = fixed ?? SECTIONS.find((section) => section.id === name)?.id ?? ALIAS[name] ?? "automation";
  const notes = useRailNotes();
  const section = SECTIONS.find((one) => one.id === open)!;
  const go = (id: SectionId) => void navigate({ hash: id }, { replace: true });

  const onKeyDown = (event: KeyboardEvent) => {
    const step = event.key === "ArrowDown" || event.key === "ArrowRight" ? 1 : event.key === "ArrowUp" || event.key === "ArrowLeft" ? -1 : 0;
    if (step === 0) return;
    event.preventDefault();
    const at = SECTIONS.findIndex((one) => one.id === open);
    const next = SECTIONS[(at + step + SECTIONS.length) % SECTIONS.length]!;
    go(next.id);
    rail.current?.querySelectorAll<HTMLElement>("[role=tab]")[SECTIONS.indexOf(next)]?.focus();
  };

  return (
    <ScrollPage wide>
      <div className="setup">
        <div ref={rail} className="setup-rail" role="tablist" aria-label="Setup sections" aria-orientation="vertical" onKeyDown={onKeyDown}>
          {SECTIONS.map((one) => (
            <button key={one.id} type="button" role="tab" id={`setup-tab-${one.id}`} aria-selected={one.id === open} aria-controls="setup-panel" tabIndex={one.id === open ? 0 : -1} onClick={() => go(one.id)}>
              <span className="setup-rail-title">{one.title}</span>
              <span className="mono">{notes[one.id] ?? " "}</span>
            </button>
          ))}
        </div>
        <motion.div key={open} id="setup-panel" className="setup-panel x-page" role="tabpanel" aria-labelledby={`setup-tab-${open}`} variants={pageIn} initial="hidden" animate="shown">
          <SectionHead title={section.title} about={section.about} action={open === "projects" ? <SyncGithub /> : undefined} />
          {open === "automation" && <AutomationSection />}
          {open === "accounts" && <AccountsSection />}
          {open === "voice" && <VoiceRulesSection />}
          {open === "projects" && <ProjectsSection />}
        </motion.div>
      </div>
    </ScrollPage>
  );
}

function SectionHead({ title, about, action }: { title: string; about: string; action?: ReactNode }) {
  const heading = useRef<HTMLHeadingElement>(null);
  // A section opened from a link elsewhere starts at its top.
  useEffect(() => heading.current?.closest(".scroll")?.scrollTo({ top: 0 }), [title]);
  return (
    <div className="x-section-head setup-head">
      <div>
        <h2 ref={heading} className="section-title">
          {title}
        </h2>
        <p className="quiet">{about}</p>
      </div>
      {action}
    </div>
  );
}

function SyncGithub() {
  const sync = useSyncGithub();
  return (
    <Button size="sm" icon={RefreshCw} loading={sync.isPending} onClick={() => sync.mutate()}>
      Sync GitHub now
    </Button>
  );
}

function ProjectsSection() {
  const { query } = useBuildInPublic();
  if (query.isLoading) return <SkeletonList rows={4} height={36} />;
  if (!query.data) return <p className="error">Projects could not load: {query.error?.message}</p>;
  return <Projects projects={query.data.projects} />;
}
