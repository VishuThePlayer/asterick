import { RefreshCw } from "lucide-react";
import { motion } from "motion/react";
import { useEffect, useId, useRef, type KeyboardEvent, type ReactNode } from "react";
import { useLocation, useNavigate } from "react-router";

import { ScrollPage } from "../components/ScrollPage";
import { ActionButton } from "../kit/arc/ActionButton";
import { Selection } from "../kit/arc/Selection";
import { SegmentedControl } from "../ui/SegmentedControl";
import { pageIn } from "../ui/motion";
import { SkeletonList } from "../ui/Skeleton";
import { Projects } from "./bip/Projects";
import { AccountsSection } from "./setup/AccountsSection";
import { AutomationSection } from "./setup/AutomationSection";
import { VoiceRulesSection } from "./setup/VoiceRulesSection";
import { useBuildInPublic, useSyncGithub } from "./today/BuildInPublicSection";
import "./setup/setup.css";

type SectionId = "automation" | "accounts" | "voice" | "projects";
const SECTIONS: { id: SectionId; title: string; about: string }[] = [
  { id: "automation", title: "Automation", about: "The limits Auto works inside, and whether this is a dry run." },
  { id: "accounts", title: "Accounts and searches", about: "Who is read, who gets Auto replies, and who never gets one." },
  { id: "voice", title: "Voice and rules", about: "What the writers are told, and the lines they learn your voice from." },
  { id: "projects", title: "Projects", about: "Which repos may be posted about." },
];
/** Old links: `#learned` was the rules page. */
const ALIAS: Record<string, SectionId> = { learned: "voice", rules: "voice", searches: "accounts" };

/** Four sections, one open at a time, chosen in the rail or by `#automation`, `#accounts`, `#voice`, `#projects`. */
export function Setup({ section: fixed }: { /** Shows this section whatever the link says: for the ship log's screenshots. */ section?: SectionId } = {}) {
  const { hash } = useLocation();
  const navigate = useNavigate();
  const rail = useRef<HTMLDivElement>(null);
  const fill = useId();
  const name = hash.replace(/^#/, "");
  const open: SectionId = fixed ?? SECTIONS.find((section) => section.id === name)?.id ?? ALIAS[name] ?? "automation";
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
              {/* One fill for the rail: it glides to the section that was chosen, as in Settings. */}
              {one.id === open && <Selection layoutId={fill} />}
              <span>{one.title}</span>
            </button>
          ))}
        </div>
        {/* Under 900 px the rail is a segmented control across the top (the CSS shows one or the other). */}
        <div className="setup-switch">
          <SegmentedControl label="Setup sections" value={open} onChange={go} options={SECTIONS.map((one) => ({ value: one.id, label: one.id === "accounts" ? "Accounts" : one.id === "voice" ? "Voice" : one.title }))} />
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
  // A block body: Chrome's scrollTo now returns a promise, and an effect may only return a cleanup.
  useEffect(() => {
    void heading.current?.closest(".scroll")?.scrollTo({ top: 0 });
  }, [title]);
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
  return <ActionButton size="sm" variant="secondary" icon={RefreshCw} label="Sync GitHub now" pendingLabel="Syncing" successLabel="Synced" onAction={() => sync.mutateAsync()} onActionError={() => undefined} />;
}

function ProjectsSection() {
  const { query } = useBuildInPublic();
  if (query.isLoading) return <SkeletonList rows={4} height={36} />;
  if (!query.data) return <p className="error">Projects could not load: {query.error?.message}</p>;
  return <Projects projects={query.data.projects} action={<SyncGithub />} />;
}
