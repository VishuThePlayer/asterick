// Typed clients for the job engine. Asterick proxies /api/jobs/<path> to the engine's /v1/<path>.
// Types mirror jobs/packages/shared/src (jobs.ts, posting.ts) and jobs/apps/api/src/runs.ts.
import { ApiError, request } from "../api";

const BASE = "/api/jobs";

export type JobStatus = "NEW" | "SAVED" | "APPLYING" | "APPLIED" | "SKIPPED" | "REJECTED" | "INTERVIEW" | "OFFER";
export type Verdict = "apply" | "stretch" | "skip";

type Fit = {
  score: number;
  verdict: Verdict;
  reasons: string[];
  minYearsRequired: number | null;
  scoredBy: "rules" | "llm";
};

export type Job = {
  id: string;
  title: string;
  companyName: string;
  location: string;
  postedAt: string | null;
  firstSeenAt: string;
  canonicalUrl: string;
  applyUrl?: string | null;
  source: string;
  status: JobStatus;
  fit: Fit | null;
  notes: string;
  description: string;
  employmentType: string | null;
  salaryMin: number | null;
  salaryMax: number | null;
  workMode?: string | null;
  experienceLevel?: string | null;
  applicantCount?: string | null;
  easyApply?: boolean;
};

type InteractionKind = "approval" | "question" | "secret" | "human";

/** A prompt the agent is waiting on. It is a description only: answers never come back in events. */
export type Interaction = {
  id: string;
  kind: InteractionKind;
  prompt: string;
  secretKind?: "username" | "password" | "otp";
  createdAt: string;
};

export type RunStatus = "queued" | "running" | "waiting" | "done" | "failed" | "stopped";

export type Run = {
  id: string;
  kind: "browser_agent" | "discovery";
  title: string;
  status: RunStatus;
  createdAt: string;
  result: string;
  pending: Interaction[];
  /** A run started for a tracked job carries its id as `jobId`. */
  meta: Record<string, string>;
};

/** The events a run emits that the UI reads; `seq` and `at` come on all of them. */
export type RunEvent = { seq: number; at: string } & (
  | { type: "text_delta"; messageId: string; delta: string }
  | { type: "text_reset"; messageId: string }
  | { type: "text"; text: string }
  | { type: "tool_call_start"; id: string; name: string }
  | { type: "tool_call"; id: string; name: string; args: unknown }
  | { type: "tool_result"; id: string; name: string; ok: boolean; text: string }
  | { type: "status"; status: RunStatus }
  | { type: "usage"; promptTokens: number; completionTokens: number }
  | { type: "error"; message: string }
  | { type: "log"; message: string }
  | { type: "interaction"; interaction: Interaction }
  | { type: "interaction_resolved"; id: string }
  | { type: "approval_request"; id: string; action: string; detail: string }
);

export type Profile = {
  fullName: string;
  email: string;
  phone: string;
  location: string;
  headline: string;
  summary: string;
  yearsExperience: number;
  skills: string[];
  links: string[];
  targetRoles: string[];
  answers: Record<string, string>;
  experience: { company: string; title: string; start: string; end: string; bullets: string[] }[];
  education: { school: string; degree: string; end: string }[];
};

export type ProfileResponse = { profile: Profile; resume: { fileName: string; uploadedAt: string } | null };

/** Company job boards the engine scans directly. */
export const BOARD_SOURCES = ["greenhouse", "lever", "ashby", "workday", "smartrecruiters", "recruitee", "amazon", "keka"] as const;
/** Searches that run through the user's browser (Comma) or the web, on top of the boards. */
export type LiveSource = "web_search" | "linkedin";

export type DiscoverQuery = { query: string; location: string; since: string; maxExperienceYears?: number; sources: string[] };

export type DiscoverResult = {
  stats: { boardsScanned: number; postingsSeen: number; afterFilters: number };
  errors: unknown[];
  companiesAdded: number;
  /** Per live search: postings found, or why it failed. */
  extra: Partial<Record<"web" | "linkedin" | "extra", number | string>>;
};

export type AgentView = { image: string; at: number };

const send = <T>(path: string, method: string, body?: unknown) =>
  request<T>(`${BASE}${path}`, { method, body: body === undefined ? undefined : JSON.stringify(body) });

/** The job engine's view of its model providers; `localInfo` is set while a local model answers. */
export type LlmStatus = {
  groq: string;
  local: string;
  localInfo?: { model: string; nCtx: number; vision: boolean; ok: boolean };
};

export type LocalPreset = { id: string; label: string; detail: string; vision: boolean; needGb: number };

/** Phone access: the tunnel, its link and the pairing code. The code is empty while it is off. */
export type ShowLogEntry = { at: number; event: string; ip?: string; session?: string; action?: string };
/** Show mode: the whole desktop app over the tunnel until `endsAt` (Unix ms). Absent on an older job engine. */
export type ShowStatus = { code: string; endsAt: number; devices: number; log: ShowLogEntry[] };
export type RemoteStatus = { installed: boolean; running: boolean; url: string | null; code: string; devices: number; show?: ShowStatus | null };

export type Watchdog = {
  now: { pressure: "ok" | "warn" | "danger"; reason: string };
  events: { at: string; action: string; reason: string }[];
};

export const jobsApi = {
  /** The queue is the lightest read the proxy can reach (the engine's /health sits outside /v1). */
  /** The engine's resource watchdog: current pressure and the times it stopped the model. */
  watchdog: () => request<Watchdog>(`${BASE}/system/resources`),
  health: () => request<{ active: Run[] }>(`${BASE}/queue`),
  jobs: async () => (await request<{ jobs: Job[] }>(`${BASE}/jobs`)).jobs,
  job: async (id: string) => (await request<{ job: Job }>(`${BASE}/jobs/${id}`)).job,
  /** Fetches the full posting text for one job. */
  enrich: async (id: string) => (await send<{ job: Job }>(`/jobs/${id}/enrich`, "POST", {})).job,
  updateJob: (id: string, change: { status?: JobStatus; notes?: string }) => send<{ job: Job }>(`/jobs/${id}`, "PATCH", change),
  deleteJob: (id: string) => send<{ ok: boolean }>(`/jobs/${id}`, "DELETE"),
  /** Starts one supervised application run per job; each still asks before submitting. */
  queueApplications: (jobIds: string[]) => send<{ runs: Run[] }>("/queue", "POST", { jobIds }),
  discover: (query: DiscoverQuery) => send<DiscoverResult>("/discover", "POST", { ...query, maxResults: 200 }),
  runs: async () => (await request<{ runs: Run[] }>(`${BASE}/runs`)).runs,
  run: (id: string, from: number) => request<{ run: Run; events: RunEvent[] }>(`${BASE}/runs/${id}?from=${from}`),
  stopRun: (id: string) => send<{ stopped: boolean }>(`/runs/${id}/stop`, "POST", {}),
  /** The picture of the run's browser tab; the engine answers 409 when no tab is open. */
  agentView: (runId: string) => request<AgentView>(`${BASE}/agent/view?runId=${encodeURIComponent(runId)}`),
  profile: () => request<ProfileResponse>(`${BASE}/profile`),
  saveProfile: (profile: Profile) => send<{ profile: Profile }>("/profile", "PUT", profile),
  /** The engine reads the file, extracts the profile from it and keeps the file for applications. */
  uploadResume: (file: File) => {
    const form = new FormData();
    form.append("resume", file);
    return request<{ profile: Profile }>(`${BASE}/profile/resume`, { method: "POST", body: form });
  },
  llmStatus: () => request<LlmStatus>(`${BASE}/llm/status?refresh=1`),
  localPresets: () => request<{ available: boolean; presets: LocalPreset[] }>(`${BASE}/local/presets`),
  startLocal: (preset: string) => send<{ started: string }>("/local/start", "POST", { preset }),
  stopLocal: () => send<{ ok: boolean }>("/local/stop", "POST", {}),
  remoteStatus: () => request<RemoteStatus>(`${BASE}/remote/status`),
  startRemote: () => send<RemoteStatus>("/remote/start", "POST", {}),
  stopRemote: () => send<RemoteStatus>("/remote/stop", "POST", {}),
  revokeRemote: () => send<RemoteStatus>("/remote/revoke", "POST", {}),
  startShow: (hours: number) => send<RemoteStatus>("/remote/show/start", "POST", { hours }),
  endShow: () => send<RemoteStatus>("/remote/show/stop", "POST", {}),
  globalMemory: async () => (await request<{ content: string }>(`${BASE}/memory/global`)).content,
  resumeFileUrl: `${BASE}/profile/resume/file`,
  eventsUrl: (runId: string, from: number) => `${BASE}/runs/${runId}/events?from=${from}`,
};

/**
 * Answers a prompt, going straight to the engine. This is deliberately not a query or a mutation:
 * a secret must not be kept in any cache, so nothing here outlives the call.
 */
export async function answerInteraction(runId: string, interactionId: string, ok: boolean, value: string): Promise<void> {
  const reply = await request<{ resolved: boolean }>(`${BASE}/runs/${runId}/interactions/${interactionId}`, {
    method: "POST",
    body: JSON.stringify({ ok, value }),
  });
  if (!reply.resolved) throw new ApiError("The agent is no longer waiting for this.");
}
