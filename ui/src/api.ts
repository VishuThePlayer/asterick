// Types mirror the Rust structs serialised by crates/server/src/routes.rs.

export type ToolSource = { title: string; url: string };

export type ToolCall = { id: string; name: string; arguments: string };

/** `created_at` is optional: it lets the X Manager stream place messages among feed items. */
export type Message =
  | { role: "system"; content: string }
  | { role: "user"; content: string; created_at?: string }
  | { role: "assistant"; content: string; tool_calls: ToolCall[]; created_at?: string }
  | { role: "tool"; tool_call_id: string; content: string; sources?: ToolSource[] };

export type AgentEvent =
  | { type: "text_delta"; text: string }
  // Older servers send only the name; newer ones add the call id, arguments, output and sources.
  | { type: "tool_started"; name: string; id?: string; arguments?: string }
  | { type: "tool_finished"; name?: string; id?: string; ok?: boolean; output?: string; sources?: ToolSource[] }
  | { type: "finished"; tokens_per_second?: number | null }
  | { type: "error"; message: string };

/** Reply and quote target the draft's source post, so they need an X source. */
export type PublishMode = "post" | "reply" | "quote";

export type DraftStatus = "proposed" | "approved" | "rejected" | "posted";

/** What the user sees of a draft: the decision, plus where its post is on X. `posting` is "Checking X…". */
export type DraftStage = "proposed" | "approved" | "posting" | "unseen" | "posted" | "rejected";

export type PostRef = { id: string; text: string; url: string };

/** The post attempt behind an approved or posted draft. */
export type PublishInfo = {
  mode: PublishMode;
  started_at: string;
  checks: number;
  next_check_at: string | null;
  last_error: "signed_out" | "bridge_down" | "no_fast_path" | "busy" | null;
  /** A post that looks like the draft but is not certain enough to act on. */
  candidate: PostRef | null;
  post_url: string | null;
  /** Other versions of the story archived when this one was posted. */
  archived: number;
};

/** What the reviewer scored a draft on, 0 to 10. `risk` is the one where higher is worse; it is not in the total. */
export type DraftScores = {
  hook: number;
  specificity: number;
  context: number;
  voice: number;
  shareability: number;
  replyability: number;
  risk: number;
  grounding: number;
};

export type Draft = {
  id: number;
  text: string;
  hook_type: string | null;
  status: DraftStatus;
  stage: DraftStage;
  created_at: string;
  /** When a proposed draft is dropped as stale. */
  expires_at: string | null;
  publish: PublishInfo | null;
  score?: number | null;
  /** Absent on drafts written before the reviewer's scores were kept. */
  scores?: DraftScores | null;
  review_note?: string | null;
  media_kind?: string | null;
  media_query?: string | null;
  story_title?: string | null;
  story_url?: string | null;
};

export type Story = {
  id: number;
  title: string;
  first_seen_at: string;
  coverage: number;
  top_points: number | null;
  url: string;
  processed_at: string | null;
  engine_note: string | null;
};

/** Counts and medians of the user's posts, nothing fitted. `with_views` is the n behind each median. */
export type XReport = {
  days: number;
  followers_now: number | null;
  followers_then: number | null;
  kinds: { kind: string; posts: number; with_views: number; median_views_24h: number | null }[];
  /** Raw pairs: a posted draft's score and what its post got. */
  posted_drafts: { draft_id: number; text: string; score: number; views_2h: number | null; views_24h: number | null }[];
  reads: { total: number; scheduled: number; in_tab: number; walls: number };
  read_limit: number;
};

export type Post = {
  id: string;
  created_at: string | null;
  text: string;
  media_type: string | null;
  is_reply: boolean;
  views: number | null;
  likes: number | null;
  replies: number | null;
  reposts: number | null;
  followers: number | null;
  captured_at: string | null;
  snapshots: number;
};

/** What one engine run did with a story; drafts land in the drafts list. */
export type EngineReport = {
  story_id: number;
  angle: string | null;
  skipped: string | null;
  drafts: number[];
  rejected: { text: string; reason: string }[];
};

export type TaskState = "queued" | "running" | "done" | "failed" | "cancelled";

/** A long action the server runs for the user; it outlives the page that asked for it. */
export type Task<Result = unknown> = {
  id: number;
  kind: string;
  title: string;
  /** How a screen finds its work again: `candidate:<post id>`, `story:<id>`, `url:<status id>`, `draft:<id>`. */
  owner: string | null;
  lane: "user" | "background";
  pool: "user" | "background" | "io";
  state: TaskState;
  /** One short line set at stage boundaries, such as "Trying again at 14:02". */
  progress: string | null;
  /** What the request that started the task used to answer with, once it is done. */
  result: Result | null;
  error: string | null;
  attempts: number;
  max_attempts: number;
  run_after: string;
  created_at: string;
  started_at: string | null;
  finished_at: string | null;
};

/** One change to a task as announced on the event stream; the result is fetched, not pushed. */
export type TaskNotice = Pick<Task, "id" | "kind" | "title" | "owner" | "state" | "progress">;

/** What a route that starts a task answers; `deduped` means the same work was already open. */
export type Queued<Result = unknown> = { task: Task<Result>; deduped: boolean };

export type ReplySuggestion = { kind: string; text: string; intent_url: string };

export type ReplySuggestions = {
  post: { id: string; handle: string; text: string; views: number | null; replies: number | null };
  replies: ReplySuggestion[];
  rejected: { text: string; reason: string }[];
  /** What the writer could not see ("has an image I can't see"); the options are then reactions or questions only. */
  notes: string[];
};

/** A post by a watched account that is still young enough for a reply to be seen. */
export type FreshPost = {
  id: string;
  handle: string;
  text: string;
  posted_at: string;
  /** When the post turns 2 hours old. */
  expires_at: string;
  views: number | null;
  replies: number | null;
  followers: number | null;
  suggested: boolean;
  /** The user's own replies to this author. */
  replies_sent: number;
  median_views: number | null;
  max_views: number | null;
  /** The newest request for reply options; its result holds them when it is done. */
  suggest: Task<ReplySuggestions> | null;
  /** The newest request for quote drafts. */
  quote: Task<EngineReport | null> | null;
  /** The reply sent from here that Asterick is looking for on X. */
  reply: ReplyAttempt | null;
  /** How many pictures the post has. */
  images: number;
  /** The post it quotes; `quoted_text` is empty when the page did not show it. */
  quoted_id: string | null;
  quoted_handle: string | null;
  quoted_text: string | null;
};

export type ModelUsage = {
  provider: "glm" | "gemini" | "groq" | "relay";
  model: string;
  /** Free and unlimited, on this machine. */
  local: boolean;
  key_set: boolean;
  requests: number;
  tokens_in: number;
  tokens_out: number;
  errors: number;
  last_rate_limit: string | null;
  avg_latency_ms: number | null;
  requests_minute: number;
  /** What Asterick holds itself to: requests a minute, tokens a minute, requests a day; 0 is none. */
  limit: { rpm: number; tpm: number; rpd: number } | null;
};

export type ProviderUsage = {
  day_started: string;
  /** Midnight US Pacific, when the daily counters reset. */
  resets_at: string;
  models: ModelUsage[];
  by_task: { task: string; provider: string; model: string; requests: number }[];
  routes: { task: string; public: boolean; steps: string[] }[];
};

export type ReplyStage = "posting" | "possible" | "unseen";

/** What a candidate row shows about a reply the user is sending or sent. */
export type ReplyAttempt = {
  id: number;
  stage: ReplyStage;
  started_at: string;
  checks: number;
  next_check_at: string | null;
  last_error: PublishInfo["last_error"];
  /** A reply to the post with other words; the user says whether it is theirs. */
  candidate: PostRef | null;
};

export type AuthorStatus = "active" | "candidate" | "suggested" | "out_of_band" | "unreadable";

export type Author = {
  handle: string;
  status: AuthorStatus;
  pinned: boolean;
  followers: number | null;
  /** Why the account is out of band or unreadable. */
  note: string | null;
  last_read_at: string | null;
  last_error: string | null;
  replies_sent: number;
  median_views: number | null;
  max_views: number | null;
};

export type SuggestedAuthor = { handle: string; reason: string };

export type ReplyLoop = {
  on: boolean;
  pause: { state: "running" } | { state: "until"; until: string } | { state: "until_resumed" };
  window: string;
  cadence_minutes: number;
  reads: { total: number; scheduled: number; in_tab: number; walls: number };
  read_limit: number;
  scheduled_limit: number;
};

export type Authors = { authors: Author[]; suggested: SuggestedAuthor[]; reply_loop: ReplyLoop };

export type AutopilotChannelName = "posts" | "replies";
export type AutopilotCheck = { name: string; passed: boolean; detail: string };
export type AutopilotStatus = "scheduling" | "scheduled" | "sending" | "sent" | "posted" | "missing" | "unverified" | "failed" | "skipped";
export type AutopilotRow = {
  id: number;
  channel: AutopilotChannelName;
  draft_id: number | null;
  parent_id: string | null;
  parent_handle: string | null;
  text: string;
  mode: "post" | "quote" | "reply";
  score: number | null;
  checks: AutopilotCheck[];
  status: AutopilotStatus;
  detail: string | null;
  scheduled_for: string | null;
  acted_at: string;
  post_id: string | null;
  views_2h: number | null;
  views_24h: number | null;
  finished_at: string | null;
};
export type AutopilotChannel = {
  channel: AutopilotChannelName;
  /** `enabled` in asterick.toml. */
  configured: boolean;
  /** The user's switch. */
  off: boolean;
  /** Why it paused itself; the user resumes it. */
  paused: string | null;
  running: boolean;
};
export type Autopilot = {
  posts: AutopilotChannel;
  replies: AutopilotChannel;
  settings: {
    posts: { min_score: number; per_day: number; min_gap_hours: number; window_start: string; window_end: string; lead_minutes: number };
    replies: { per_hour: number; min_gap_minutes: number; window_start: string; window_end: string; max_age_minutes: number };
  };
  scheduled: AutopilotRow[];
  log: AutopilotRow[];
  x_scheduled_url: string;
};

export type SessionKind = "chat" | "x_manager";

export type SessionSummary = { id: number; created_at: string; title: string | null; kind?: SessionKind };

export type RuleFile = "style" | "lessons" | "house";
export type RuleStatus = "candidate" | "active" | "archived";

export type Rule = {
  id: number;
  file: RuleFile;
  text: string;
  status: RuleStatus;
  origin: "user" | "edit" | "own_posts" | "stats";
  evidence: number;
  updated_at: string;
  /** What the rule is about: voice, opener, ending, length, format, context, topic or media. */
  about: string | null;
  /** A scoped rule is shown only to drafts of this kind, format and topic. */
  scope_kind: string | null;
  scope_format: string | null;
  scope_topic: string | null;
  /** House rules: the check and what it does to a draft that breaks it. */
  check_key: string | null;
  mode: "off" | "warn" | "block" | null;
  pinned: boolean;
  helpful: number;
  harmful: number;
  /** The newest decision behind the rule. */
  because: { kind: string; draft: string; final: string | null; reason: string | null } | null;
};

export type Voice = { id: number; text: string; built_from: number; built_at: string; status: string; eval_run: number | null };

export type EvalRun = {
  id: number;
  started_at: string;
  finished_at: string | null;
  verdict: "pass" | "fail" | "waiting" | "error" | null;
  generator: string;
  judge: string;
  wins_a: number;
  wins_b: number;
  ties: number;
  results: { summary?: { reasons: string[]; p_value: number } } | null;
};

export type Learner = {
  posts: number;
  settled: number;
  live: Voice | null;
  candidate: Voice | null;
  house: Rule[];
  last_run: EvalRun | null;
  running: boolean;
  waiting: boolean;
};

export type LedgerRow = {
  id: number;
  at: string;
  actor: string;
  model: string | null;
  op: string;
  outcome: "applied" | "refused";
  reason: string | null;
  rule_id: number | null;
  before: string | null;
  after: string | null;
};

export type ServiceStatus = { model: boolean; bridge: boolean };

export type FeedKind = "news" | "draft" | "performance" | "learned";

export type FeedItem = {
  id: string | number;
  kind: FeedKind;
  created_at: string;
  story?: Story;
  draft?: Draft;
  post?: Post;
  rule?: Rule;
};

export type GateEntry = { id: number; label: string; lane: "background" | "user" | "interactive"; since: string };

/** Who holds the model, who waits and when the GPU's pause ends. */
export type Gate = { running: GateEntry | null; cooling_until: string | null; waiting: GateEntry[] };

export type SyncState = "idle" | "stats" | "queued" | "cooling" | "reviewing";
export type SyncOutcome = "learned" | "no_changes" | "waiting" | "failed";

export type SyncRun = {
  trigger: "auto" | "manual";
  started_at: string;
  finished_at: string;
  outcome: SyncOutcome;
  reviewed: number;
  pending: number;
  rules_added: number;
  rules_promoted: number;
  rules_retired: number;
  stats_active: number;
  error: string | null;
};

export type SyncStatus = {
  auto: boolean;
  every_minutes: number;
  min_events: number;
  pending: number;
  state: SyncState;
  behind: string | null;
  run: { trigger: "auto" | "manual"; started_at: string; reviewing: number | null } | null;
  last: SyncRun | null;
  last_learned_at: string | null;
  next_run_at: string | null;
  already_running: boolean;
};

export type Source = { ok: boolean; reason: string | null };

export type AppRow = {
  key: string;
  name: string;
  pinned: boolean;
  processes: number;
  cpu_percent: number | null;
  ram_mb: number;
  gpu_percent: number | null;
  vram_mb: number | null;
};

export type SystemSnapshot = {
  at: string;
  sources: { processes: Source; gpu_per_app: Source; gpu_totals: Source; model: Source };
  cpu: { percent: number | null; cores: number } | null;
  ram: { used_mb: number; total_mb: number } | null;
  gpu: {
    name: string | null;
    percent: number | null;
    vram_used_mb: number | null;
    vram_total_mb: number | null;
    vram_from_counters: boolean;
    temp_c: number | null;
    temp_warn_c: number;
    temp_limit_c: number;
    power_w: number | null;
  };
  model: {
    state: "generating" | "reading" | "idle" | "stopped";
    label: string | null;
    tok_s: number | null;
    prompt_tok_s: number | null;
    last_tok_s: number | null;
    other_clients_waiting: number | null;
  };
  gate: Gate;
  apps: AppRow[] | null;
  rest: AppRow | null;
};

export type SkillMeta = {
  name: string;
  description: string;
  when_to_use: string;
  ability: "core" | "x" | "jobs";
  version: number;
  /** Reference files, read on demand. */
  files: string[];
  warnings: string[];
  /** What the body costs in context. */
  tokens: number;
};

export type SkillList = { skills: SkillMeta[]; index_lines: number; index_limit: number; index_tokens: number };

export type ProjectStatus = "active" | "paused" | "done";

export type Project = {
  id: number;
  name: string;
  summary: string;
  link: string | null;
  status: ProjectStatus;
  repo_path: string | null;
  /** Asterick may read the commit subjects as context. */
  read_repo: boolean;
  /** A post may be drafted from the commits. */
  may_post: boolean;
  last_read_at: string | null;
  last_commit_at: string | null;
  /** Commits left out because their subject held a never-mention term. */
  dropped: number;
};

export type NewProject = { name: string; summary: string; link?: string; repo_path?: string };

export type Commit = { hash: string; committed_at: string; subject: string; areas: string[]; added: number; removed: number };

export type NeverTerm = { id: number; term: string; note: string };

export type EpisodeState = "waiting" | "drafted" | "posted" | "stuck";

export type Episode = { seq: number; title: string; facts: string[]; angle: string; media_hint: string; state: EpisodeState; drafts: number };

/** The build-in-public series: episodes drafted a few a day, in order, into the Queue. */
export type Backlog = {
  on: boolean;
  per_day: number | null;
  gap_minutes: number | null;
  started_today: number;
  /** The episode the next slot drafts; null once the series has caught up. */
  next: number | null;
  episodes: Episode[];
};

/** Fired when the server says this browser is not signed in (a phone without a valid pairing). */
export const LOCKED_EVENT = "asterick:locked";

export class ApiError extends Error {}

export async function request<T>(path: string, init: RequestInit = {}): Promise<T> {
  // A file upload sets its own content type, with the form's boundary.
  const headers = init.body instanceof FormData ? init.headers : { "content-type": "application/json", ...init.headers };
  const response = await fetch(path, { ...init, headers });
  const body = await response.text();
  // A phone whose pairing was revoked: the phone app asks for the code again.
  if (response.status === 401) window.dispatchEvent(new Event(LOCKED_EVENT));
  if (!response.ok) throw new ApiError(errorMessage(body) ?? `${response.status} ${response.statusText}`);
  if (!body) return null as T;
  try {
    return JSON.parse(body) as T;
  } catch {
    // A server without this endpoint falls back to index.html.
    throw new ApiError(`${path} is not available`);
  }
}

function errorMessage(body: string): string | undefined {
  try {
    // Asterick reports `error`; the job engine reports `message`.
    const parsed = JSON.parse(body) as { error?: string; message?: string };
    return parsed.error ?? parsed.message;
  } catch {
    return undefined;
  }
}

/** For endpoints a server may not have yet: any failure reads as "nothing yet". */
async function optional<T>(load: Promise<T>, fallback: T): Promise<T> {
  try {
    return await load;
  } catch {
    return fallback;
  }
}

const post = <T>(path: string, body?: unknown) =>
  request<T>(path, { method: "POST", body: body === undefined ? undefined : JSON.stringify(body) });

/** Comma opened the composer itself, or the user has to open X's compose link. */
export type ComposeResult = { kind: "awaiting_user"; intent_url: string } | { kind: "opened_on_x"; gif_attached: boolean; note: string };

export type Publication = { attempt: PublishInfo | null } & ComposeResult;

export type ReplyOpened = { attempt: ReplyAttempt | null } & ComposeResult;

export type AuthSession = { remote: boolean; authed: boolean };

export const api = {
  sessions: () => request<SessionSummary[]>("/api/sessions"),
  createSession: () => post<number>("/api/sessions"),
  deleteSession: (id: number) => request<null>(`/api/sessions/${id}`, { method: "DELETE" }),
  /** A server without /api/status reads as both services being down. */
  status: () => optional(request<ServiceStatus>("/api/status"), { model: false, bridge: false }),
  xSession: () => optional(request<number>("/api/x/session"), null),
  xFeed: (before?: string) =>
    optional(request<FeedItem[]>(`/api/x/feed?limit=50${before ? `&before=${encodeURIComponent(before)}` : ""}`), []),
  messages: (session: number) => request<Message[]>(`/api/sessions/${session}/messages`),
  drafts: () => request<Draft[]>("/api/drafts"),
  approve: (id: number, text: string) => post<null>(`/api/drafts/${id}/approve`, { text }),
  reject: (id: number, reason?: string) => post<null>(`/api/drafts/${id}/reject`, reason ? { reason } : undefined),
  publish: (id: number, mode: PublishMode = "post") =>
    post<Publication>(`/api/drafts/${id}/publish`, { mode }),
  /** Asks the server to look for the post now. */
  verify: (id: number) => post<Draft>(`/api/drafts/${id}/verify`),
  /** The post's link or status id is optional; without one the draft is closed but has no metrics. */
  markPosted: (id: number, link?: string) => post<Draft>(`/api/drafts/${id}/posted`, link ? { url: link } : undefined),
  /** "I didn't post it", or with `declined` a no to one possible match. */
  notPosted: (id: number, declined?: string) => post<Draft>(`/api/drafts/${id}/not-posted`, declined ? { declined } : undefined),
  restoreSiblings: (id: number) => post<{ restored: number }>(`/api/drafts/${id}/restore-siblings`),
  myPosts: () => request<Post[]>("/api/me/posts"),
  refreshMyPosts: () => post<Queued>("/api/me/refresh"),
  draftNext: () => post<Queued>("/api/engine/next"),
  rules: () => optional(request<Rule[]>("/api/learning/rules"), []),
  learner: () => request<Learner>("/api/learning/learner"),
  ledger: () => optional(request<LedgerRow[]>("/api/learning/ledger"), []),
  /** Tests the waiting voice profile now instead of tonight. */
  runEval: () => post<Queued>("/api/learning/eval"),
  addRule: (file: RuleFile, text: string) => post<number>("/api/learning/rules", { file, text }),
  updateRule: (id: number, change: { text?: string; status?: RuleStatus }) =>
    request<null>(`/api/learning/rules/${id}`, { method: "PATCH", body: JSON.stringify(change) }),
  draftStory: (storyId: number) => post<Queued>(`/api/engine/stories/${storyId}`),
  /** For a story that is an X post: drafts to send with Quote. */
  draftQuote: (storyId: number) => post<Queued>(`/api/engine/stories/${storyId}/quote`),
  xReport: () => request<XReport>("/api/x/report"),
  suggestReplies: (url: string) => post<Queued<ReplySuggestions>>("/api/replies/suggest", { url }),
  /** The last few pasted links with their options, so a link pasted before lunch still shows them. */
  suggestedLinks: () => request<Task<ReplySuggestions>[]>("/api/tasks?kind=reply.suggest_url&limit=5"),
  freshPosts: () => request<FreshPost[]>("/api/replies/candidates"),
  suggestForFresh: (id: string) => post<Queued<ReplySuggestions>>(`/api/replies/candidates/${id}/suggest`),
  /** Drafts quotes of a fresh post into the Queue. */
  quoteFresh: (id: string) => post<Queued>(`/api/replies/candidates/${id}/quote`),
  dismissFresh: (id: string) => post<null>(`/api/replies/candidates/${id}/dismiss`),
  /** Opens X's composer with the reply written in it, and starts looking for the reply on X. The user presses Post there. */
  composeReply: (postId: string, text: string) => post<ReplyOpened>("/api/replies/compose", { post_id: postId, text }),
  /** "Check again" for a reply that may already be on X, including one sent before Asterick was watching. */
  checkReply: (postId: string) => post<ReplyAttempt | null>(`/api/replies/candidates/${postId}/check`),
  verifyReply: (attempt: number) => post<null>(`/api/replies/attempts/${attempt}/verify`),
  replyPosted: (attempt: number, link?: string) => post<null>(`/api/replies/attempts/${attempt}/posted`, link ? { url: link } : undefined),
  /** "I didn't post it", or with `declined` a no to one possible match. */
  replyNotPosted: (attempt: number, declined?: string) => post<null>(`/api/replies/attempts/${attempt}/not-posted`, declined ? { declined } : undefined),
  activeTasks: () => request<Task[]>("/api/tasks?state=active"),
  task: (id: number) => request<Task>(`/api/tasks/${id}`),
  cancelTask: (id: number) => post<Task>(`/api/tasks/${id}/cancel`),
  authors: () => request<Authors>("/api/authors"),
  addAuthor: (handle: string) => post<string>("/api/authors", { handle }),
  removeAuthor: (handle: string) => request<null>(`/api/authors/${encodeURIComponent(handle)}`, { method: "DELETE" }),
  pinAuthor: (handle: string, pinned: boolean) =>
    request<null>(`/api/authors/${encodeURIComponent(handle)}/pin`, { method: "PUT", body: JSON.stringify({ pinned }) }),
  switchReplyLoop: (on: boolean) => request<null>("/api/replies/loop", { method: "PUT", body: JSON.stringify({ on }) }),
  resumeReplyLoop: () => post<null>("/api/replies/loop/resume"),
  autopilot: () => request<Autopilot>("/api/autopilot"),
  switchAutopilot: (channel: AutopilotChannelName, on: boolean) =>
    request<null>(`/api/autopilot/${channel}/switch`, { method: "PUT", body: JSON.stringify({ on }) }),
  resumeAutopilot: (channel: AutopilotChannelName) => post<null>(`/api/autopilot/${channel}/resume`),
  /** "I deleted it on X": noted at once as a cancellation, which the learner reads as a strong no. */
  autopilotCancelled: (id: number) => post<null>(`/api/autopilot/log/${id}/cancelled`),
  learningSync: () => request<SyncStatus>("/api/learning/sync"),
  learnNow: () => post<SyncStatus>("/api/learning/sync"),
  setLearningSchedule: (schedule: { auto: boolean; every_minutes: number }) =>
    request<SyncStatus>("/api/learning/sync/settings", { method: "PUT", body: JSON.stringify(schedule) }),
  /** Whether this browser is the laptop or a phone on the tunnel, and if a phone, whether it is paired. */
  authSession: () => request<AuthSession>("/api/auth/session"),
  login: (code: string) => post<{ ok: boolean }>("/api/auth/login", { code }),
  system: () => request<SystemSnapshot>("/api/system"),
  providerUsage: () => request<ProviderUsage>("/api/providers/usage"),
  skills: () => request<SkillList>("/api/skills"),
  skill: (name: string, file?: string) =>
    request<{ text: string }>(`/api/skills/${encodeURIComponent(name)}${file ? `?file=${encodeURIComponent(file)}` : ""}`),
  projects: () => request<Project[]>("/api/projects"),
  addProject: (project: NewProject) => post<{ project: Project; read: { new: number; dropped: number } | null }>("/api/projects", project),
  updateProject: (id: number, change: Partial<Pick<Project, "name" | "summary" | "link" | "status" | "read_repo" | "may_post">>) =>
    request<Project>(`/api/projects/${id}`, { method: "PATCH", body: JSON.stringify(change) }),
  deleteProject: (id: number) => request<null>(`/api/projects/${id}`, { method: "DELETE" }),
  refreshProject: (id: number) => post<{ new: number; dropped: number }>(`/api/projects/${id}/refresh`),
  projectActivity: (id: number) => request<Commit[]>(`/api/projects/${id}/activity`),
  nowBuilding: () => request<{ text: string }>("/api/now-building"),
  setNowBuilding: (text: string) => request<null>("/api/now-building", { method: "PUT", body: JSON.stringify({ text }) }),
  neverMention: () => request<NeverTerm[]>("/api/never-mention"),
  addNeverTerm: (term: string, note = "") => post<null>("/api/never-mention", { term, note }),
  deleteNeverTerm: (id: number) => request<null>(`/api/never-mention/${id}`, { method: "DELETE" }),
  backlog: () => request<Backlog>("/api/backlog"),
  markEpisodePosted: (seq: number) => post<null>(`/api/backlog/${seq}/posted`),
};

/** Sends a message and yields the agent's events as they stream in. */
export async function* sendMessage(session: number, text: string, signal: AbortSignal): AsyncGenerator<AgentEvent> {
  const response = await fetch(`/api/sessions/${session}/messages`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ text }),
    signal,
  });
  if (!response.ok || !response.body) {
    const body = await response.text();
    throw new ApiError(errorMessage(body) ?? response.statusText);
  }
  const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
  let buffer = "";
  for (;;) {
    const { value, done } = await reader.read();
    if (done) return;
    buffer += value;
    let boundary: number;
    while ((boundary = buffer.indexOf("\n\n")) !== -1) {
      const block = buffer.slice(0, boundary);
      buffer = buffer.slice(boundary + 2);
      const data = block
        .split("\n")
        .filter((line) => line.startsWith("data:"))
        .map((line) => line.slice(5).trimStart())
        .join("\n");
      if (data) yield JSON.parse(data) as AgentEvent;
    }
  }
}
