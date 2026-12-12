import { Activity, AtSign, BarChart3, Briefcase, ClipboardList, FolderGit2, Library, ListChecks, MessageSquarePlus, Play, Settings, SlidersHorizontal, User, type LucideIcon } from "lucide-react";

export type Place = { path: string; label: string; icon: LucideIcon; keys?: string };

/** Pressing G and then one of these keys jumps to the workspace, or to what needs you in the Job Manager. */
export const JUMPS: Record<string, string> = { x: "/x", j: "/jobs", i: "/jobs" };

const X_TABS: Place[] = [
  { path: "/x", label: "X Manager: Suggestions", icon: AtSign, keys: "G X" },
  { path: "/x/automation", label: "X Manager: Automation", icon: Activity },
  { path: "/x/posts", label: "X Manager: Your posts", icon: BarChart3 },
  { path: "/x/setup", label: "X Manager: Setup", icon: SlidersHorizontal },
];

const JOB_TABS: Place[] = [
  { path: "/jobs", label: "Job Manager: Queue", icon: Briefcase, keys: "G J" },
  { path: "/jobs/jobs", label: "Job Manager: Jobs", icon: ListChecks },
  { path: "/jobs/tracker", label: "Job Manager: Tracker", icon: ClipboardList },
  { path: "/jobs/runs", label: "Job Manager: Runs", icon: Play },
  { path: "/jobs/profile", label: "Job Manager: Profile", icon: User },
];

/** Every screen the command palette can jump to. */
export const PLACES: Place[] = [
  { path: "/", label: "New chat", icon: MessageSquarePlus },
  { path: "/skills", label: "Skills", icon: Library },
  { path: "/projects", label: "Projects", icon: FolderGit2 },
  ...X_TABS,
  ...JOB_TABS,
  { path: "/settings", label: "Settings", icon: Settings },
];
