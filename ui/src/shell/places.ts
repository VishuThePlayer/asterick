import { AtSign, BarChart3, BookOpen, Briefcase, ClipboardList, FolderGit2, Inbox, Library, ListChecks, MessageSquarePlus, Play, Reply, Settings, Sparkles, User, type LucideIcon } from "lucide-react";

export type Place = { path: string; label: string; icon: LucideIcon; keys?: string };

/** Pressing G and then one of these keys jumps to the workspace or the inbox. */
export const JUMPS: Record<string, string> = { x: "/x", j: "/jobs", i: "/inbox" };

export const X_TABS: Place[] = [
  { path: "/x", label: "X Manager: Stream", icon: AtSign, keys: "G X" },
  { path: "/x/queue", label: "X Manager: Queue", icon: Inbox },
  { path: "/x/replies", label: "X Manager: Replies", icon: Reply },
  { path: "/x/performance", label: "X Manager: Performance", icon: BarChart3 },
  { path: "/x/learned", label: "X Manager: Learned", icon: BookOpen },
];

export const JOB_TABS: Place[] = [
  { path: "/jobs", label: "Job Manager: Stream", icon: Briefcase, keys: "G J" },
  { path: "/jobs/queue", label: "Job Manager: Queue", icon: Inbox },
  { path: "/jobs/jobs", label: "Job Manager: Jobs", icon: ListChecks },
  { path: "/jobs/tracker", label: "Job Manager: Tracker", icon: ClipboardList },
  { path: "/jobs/runs", label: "Job Manager: Runs", icon: Play },
  { path: "/jobs/profile", label: "Job Manager: Profile", icon: User },
  { path: "/jobs/learned", label: "Job Manager: Learned", icon: Sparkles },
];

/** Every screen the command palette can jump to. */
export const PLACES: Place[] = [
  { path: "/", label: "New chat", icon: MessageSquarePlus },
  { path: "/inbox", label: "Needs you", icon: Inbox, keys: "G I" },
  { path: "/skills", label: "Skills", icon: Library },
  { path: "/projects", label: "Projects", icon: FolderGit2 },
  ...X_TABS,
  ...JOB_TABS,
  { path: "/settings", label: "Settings", icon: Settings },
];
