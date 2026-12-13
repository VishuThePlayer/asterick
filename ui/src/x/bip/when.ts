import type { BipDraft, BipPosting, BipStory, BipVersion, DraftAuto } from "../../api";
import { ago, count } from "../../format";
import type { ChipTone } from "../../ui/Chip";
import { friendlyIds } from "../../modelNames";

export const KIND: Record<string, string> = { shiplog: "Ship log", weekly: "Weekly post", thread: "Weekly thread", week: "Week plan", encore: "Encore" };

const clockTime = (iso: string) => new Date(iso).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
export const slotTime = (iso: string) => new Date(iso).toLocaleString([], { weekday: "short", hour: "2-digit", minute: "2-digit" });

export const isPosted = (draft: BipDraft) => draft.status === "posted" || draft.autopilot === "posted";
const isOpen = (draft: BipDraft) => draft.status === "proposed" || draft.status === "approved";

/** The draft that will post, or did: the posted one, else the newest still waiting. */
export function liveDraft(story: BipStory): BipDraft | null {
  return story.drafts.find(isPosted) ?? [...story.drafts].reverse().find(isOpen) ?? null;
}

const placeOf = (version: BipVersion) => version.retry * 100 + version.round;

/** The newest write round's versions, and the rounds before it. */
export function rounds(story: BipStory): { latest: BipVersion[]; earlier: BipVersion[] } {
  const last = Math.max(0, ...story.versions.map(placeOf));
  return { latest: story.versions.filter((version) => placeOf(version) === last), earlier: story.versions.filter((version) => placeOf(version) !== last) };
}

/** The versions each retry wrote that are no longer the current ones, oldest first; retry 0 is the first writing. */
export function oldVersionsByRetry(earlier: BipVersion[]): { retry: number; versions: BipVersion[] }[] {
  const groups = new Map<number, BipVersion[]>();
  for (const version of earlier) groups.set(version.retry, [...(groups.get(version.retry) ?? []), version]);
  return [...groups.entries()].sort((a, b) => a[0] - b[0]).map(([retry, versions]) => ({ retry, versions }));
}

/** The chip a post's mode earns, when it is an introduction. */
export function modeChip(story: BipStory): { label: string; title: string } | null {
  if (story.plan?.mode === "account") return { label: "Intro post (suggest pinning)", title: "Nothing had been posted yet, so this introduces the account itself: who you are and what you build. Pin it once it is up." };
  if (story.plan?.mode === "project") return { label: "Project intro", title: "The first post about this project: what it is, why you built it, what it does now." };
  return null;
}

export function isToday(iso: string, now = new Date()): boolean {
  return new Date(iso).toDateString() === now.toDateString();
}

export type Standing = {
  /** A two-word state for the chip. */
  label: string;
  tone: ChipTone;
  /** The full sentence: what happens next and when. */
  line: string;
  attention?: boolean;
  /** He can still hold, release, schedule or reject. */
  open: boolean;
  held: boolean;
};

/** Where a story stands and when its post goes out, in plain words. */
export function standing(story: BipStory, draft: BipDraft | null, auto: DraftAuto | undefined, posting: BipPosting, now = Date.now()): Standing {
  const closed = { open: false, held: false };
  if (story.skipped) return { label: "Nothing to post", tone: "muted", line: `Skipped: ${story.skipped}`, ...closed };
  if (!draft) {
    const rejected = story.drafts.find((one) => one.status === "rejected" && one.closed_reason !== "replaced by another version");
    if (rejected) return { label: "Rejected by you", tone: "muted", line: "You rejected this story. Choosing a version brings it back.", ...closed };
    if (story.versions.length > 0 || story.verdicts.length > 0)
      return { label: "Nothing passed", tone: "muted", line: "No version passed the checks and the editor, so nothing will post on its own. You can still choose one yourself.", ...closed };
    return { label: "Not written", tone: "muted", line: story.engine_note ? `No draft: ${story.engine_note}` : "Not written yet.", ...closed };
  }
  if (isPosted(draft)) {
    const views = draft.views === null ? "views not read yet" : `${count(draft.views)} views`;
    return { label: "Posted", tone: "accent-soft", line: `Posted ${draft.posted_at ? ago(draft.posted_at, now) : ""} · ${views}`.replace("  ", " "), ...closed };
  }
  if (auto?.state === "scheduled" || draft.autopilot === "scheduled" || draft.autopilot === "sent" || draft.autopilot === "scheduling") {
    const at = auto?.state === "scheduled" ? auto.at : null;
    return { label: "Scheduled", tone: "info", line: at ? `Scheduled on X for ${slotTime(at)}. Cancel it on X to change it.` : "Scheduled on X. Cancel it there to change it.", ...closed };
  }
  const held = auto?.state === "held" || draft.held;
  if (draft.status === "approved") return { label: "Approved", tone: "info", line: "Approved by you. It goes out when you post or schedule it.", open: true, held };
  if (held) return { label: "Held", tone: "attention", line: "Held. Nothing posts until you release it or schedule it yourself.", open: true, held: true };
  if (auto?.state === "skipped") return { label: "Stopped", tone: "attention", line: `Autopilot did not post this: ${friendlyIds(auto.why)}. Schedule it yourself if you disagree.`, attention: true, open: true, held: false };
  if (!posting.running) return { label: "Waiting", tone: "outline", line: `Autopilot posts is ${posting.why ?? "off"}. Nothing goes out by itself.`, attention: true, open: true, held: false };
  const looksAt = auto?.state === "waiting" ? auto.looks_at : null;
  const resting = looksAt !== null && new Date(looksAt).getTime() > now;
  const earliest = posting.next_slot && looksAt && new Date(looksAt).getTime() > new Date(posting.next_slot).getTime() ? looksAt : posting.next_slot;
  if (!earliest) return { label: "Waiting", tone: "outline", line: `No free slot for a project post in the next day and a half (${posting.per_day} a day at most).`, open: true, held: false };
  const rest = resting && looksAt ? `Resting until ${clockTime(looksAt)} so you can step in. ` : "";
  return { label: "Will post", tone: "accent-soft", line: `${rest}Goes out ${slotTime(earliest)} if it clears the last checks, unless you hold it.`, open: true, held: false };
}
