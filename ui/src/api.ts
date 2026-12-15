// Types mirror the Rust structs serialised by crates/server/src/routes.rs.

export type ToolSource = { title: string; url: string };

type ToolCall = { id: string; name: string; arguments: string };

/** How a reply went, stored on the message that ends it, so its footer survives a reload. */
export type ReplyMeta = {
  /** The route step that finished it ("provider:model"). */
  model: string;
  tools: boolean;
  seconds: number;
  /** The pages Gemini grounded its answer on, for the Search slip. */
  sources?: ToolSource[];
  /** The models' own time, without tools or his answers to questions; absent on older replies. */
  model_seconds?: number | null;
  tokens_per_second?: number | null;
  /** Cut off at the output limit with its continues used up: Continue picks it up. */
  truncated?: boolean;
  /** The quiet lines under the reply: thinking not set, model downgraded, output shortened. */
  notes?: ReplyNote[];
  /** The build mode the server used: an artifact (complete files, nothing written) or files (the tools); absent when it was not a build ask. */
  build?: BuildMode;
  /** Pictures Gemini drew inside this answer, by id; their rows come from the chat's picture list. */
  images?: string[];
};

/** A quiet line under a reply, as the server's `note` event or a stored reply's meta carries it. */
export type ReplyNote = { code: string; text: string };

/** Build: Auto picks Artifact or Files per message; Artifact answers with complete files; Files works in the folder. */
export type BuildChoice = "auto" | "artifact" | "files";
export type BuildMode = "artifact" | "files";

/** What a typed failure asks him to do, from Relay's error body. */
/** `wait_or_switch`: Gemini stood still; try again or another model (named in `choices`). */
export type FailureAction = "sign_in" | "captcha" | "allow_site" | "start_comma" | "start_relay" | "pick_model" | "wait" | "wait_or_switch";

/** One file of a batch the permission card lists (Save to folder asks once for all of them). */
export type BatchFile = { path: string; exists: boolean; added: number; removed: number; diff: string; binary?: boolean; bytes?: number };

export type ImageStage = "queued" | "sending" | "drawing" | "fetching" | "saving";
/** One picture as the server announces it: its id, real size and a tiny blur-up data URL. */
export type ImageShotEvent = { image_id: string; width: number; height: number; tiny?: string | null };
/** A stored picture's row. */
export type ChatImage = {
  id: string;
  prompt: string;
  aspect: string;
  width: number;
  height: number;
  mime: string;
  bytes: number;
  parent_id: string | null;
  source: "tool" | "chip" | "answer";
  call_id: string | null;
  model: string | null;
  created_at: string;
};
/** What the Image chip and the card's actions ask for. */
/** `again`: Try again on a failed picture, which the server answers in place of its failed call instead of storing the ask twice. */
export type ImageAsk = { prompt: string; aspect?: string; count?: number; from_image?: string; reference_images?: string[]; version_of?: string; request_id?: string; again?: boolean };

/** Pictures Gemini drew inside one step of an answer, kept on that step's message so the card comes back where it was drawn. */
export type AnswerPictures = { ids: string[]; missing?: { code: string; message: string }[] };
/** `GET /api/neon/health`: what Comma found of Gemini's page. */
/** `GET /api/neon/status`: whether Gemini web is paused for a CAPTCHA he has to tick. */
export type NeonStatus = { paused: boolean; since?: string | null; message?: string | null };
export type NeonHealth = { ok: boolean; missing: string[]; drift: { note: string; count: number }[]; checked_at: string | null; error?: string | null };

export type Message =
  | { role: "system"; content: string }
  | { role: "user"; content: string; created_at?: string }
  // `superseded`: an earlier answer to the same question, kept as a version after Ask again.
  | { role: "assistant"; content: string; tool_calls: ToolCall[]; created_at?: string; reply?: ReplyMeta; pictures?: AnswerPictures; superseded?: boolean }
  // `reply` is on a tool result when the turn ended on that call.
  | { role: "tool"; tool_call_id: string; content: string; sources?: ToolSource[]; reply?: ReplyMeta; superseded?: boolean };

/** What he can answer a permission question with; the server lists the ones each question offers. */
export type PermissionChoice = "once" | "hour" | "two_hours" | "always" | "deny";

export type AgentEvent =
  /** Which route step is answering ("provider:model"), and whether it was given the tools; once per reply. */
  | { type: "served"; model: string; tools: boolean; build?: BuildMode }
  | { type: "text_delta"; text: string }
  /** Gemini web's final answer did not start with what was streamed: `replaced` (the end of the reply's text) becomes `text`. */
  | { type: "text_replace"; replaced: string; text: string }
  /** Where a Gemini web request is before its text: queued (with `ahead`), opening, typing, sent, answering. */
  /** `until`: for `cooldown`, when the server tries again by itself. */
  | { type: "progress"; stage: string; ahead?: number | null; until?: string | null }
  // Older servers send only the name; newer ones add the call id, arguments, output and sources.
  | { type: "tool_started"; name: string; id?: string; arguments?: string }
  /** `ms` is the tool's own time, without any wait for his answer to a permission question. */
  | { type: "tool_finished"; name?: string; id?: string; ok?: boolean; output?: string; sources?: ToolSource[]; ms?: number }
  /** The reply stopped at the output limit after its continues; sent just before `finished`. */
  | { type: "truncated" }
  /** He asked for files or commands and the chat has no working folder: offer Pick a folder. */
  | { type: "no_folder"; missing?: string }
  /** A tool asks him before it reads, edits or runs something; the summary and detail are the server's. */
  | { type: "permission_asked"; id: string; tool: string; summary: string; detail: string; choices: PermissionChoice[]; warning: string | null; files?: BatchFile[] | null }
  /** That question was answered or ran out of time; `label` is the line the card folds to. */
  | { type: "permission_settled"; id: string; choice: PermissionChoice; label: string }
  /** Output of the command the tool call `id` is running. */
  | { type: "command_output"; id: string; chunk: string }
  | { type: "finished"; tokens_per_second?: number | null }
  | { type: "error"; message: string; code?: string | null; action?: FailureAction | null; retry_at?: string | null; choices?: string[] | null }
  /** A quiet line under the answer: thinking not set, model downgraded, output shortened, the page changed. */
  | { type: "note"; code: string; text: string }
  /** A picture is being made: by the Image chip, the generate_image tool, or inside an answer. */
  | {
      type: "image_started";
      id: string;
      call_id?: string | null;
      prompt: string;
      aspect: string;
      count: number;
      started_at: string;
      typical_ms?: number | null;
      from_image?: string | null;
      version_of?: string | null;
      source?: "tool" | "chip" | "answer";
    }
  | { type: "image_stage"; id: string; stage: ImageStage; at: string; ahead?: number | null }
  | { type: "image_done"; id: string; images: ImageShotEvent[]; missing?: { code: string; message: string }[] | null }
  | {
      type: "image_failed";
      id: string;
      code: string;
      message: string;
      action?: FailureAction | null;
      retry_at?: string | null;
      chat_url?: string | null;
      detail?: string | null;
      sent?: boolean | null;
      /** The step asked to draw ("comma:aistudio:gemini-nano-banana-3"), so the card opens the right site. */
      model?: string | null;
    }
  /** First on a page that attaches to a run in flight; its events so far follow, then `caught_up`. */
  /** The pages Gemini grounded its own answer on (no web_search call was made). */
  | { type: "sources"; sources: ToolSource[] }
  /** First on the stream of a run this page started: how many stored messages came before it. */
  | { type: "started"; before: number }
  | ({ type: "attached" } & RunHead)
  | { type: "caught_up" };

/** What a page attaching to a run in flight learns first. */
export type RunHead = {
  /** The message the run answers; null when it carries on the last reply. */
  user: string | null;
  /** How many stored messages came before the run: the rest are drawn from its events. */
  before: number;
  started_at: string;
  /** When the run last said anything. */
  quiet_since: string;
};

/** Reply and quote target the draft's source post, so they need an X source. */
export type PublishMode = "post" | "reply" | "quote";

type DraftStatus = "proposed" | "approved" | "rejected" | "posted";

/** What the user sees of a draft: the decision, plus where its post is on X. `posting` is "Checking X…". */
export type DraftStage = "proposed" | "approved" | "posting" | "unseen" | "posted" | "rejected";

type PostRef = { id: string; text: string; url: string };

/** The post attempt behind an approved or posted draft. */
type PublishInfo = {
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

/** Of the reviewer's 0-to-10 scores the UI reads only `risk`, the one where higher is worse. */
type DraftScores = { risk: number };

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
  /** How the draft stood against known posts when the reviewer compared them; null until it has. */
  reviewer?: Standing | null;
  /** The post a quote answers, as its card. */
  target?: XPost | null;
  /** What the autopilot will do with it; absent for drafts that are not waiting. */
  auto?: DraftAuto | null;
  /** A story made from his own work: the ship log, the weekly post (a thread in older rows), the week plan, an encore or a remix. */
  made?: MadeView | null;
};

/** A file of his own a post can carry: a screenshot of his app, a Vider render. */
export type MediaFile = { project: string; path: string; kind: "screenshot" | "gif" | "image" | "video" | string; why: string };

export type MadeKind = "shiplog" | "thread" | "weekly" | "week" | "encore" | "remix";

export type MadeView = {
  kind: MadeKind;
  /** A post of it waits for this (the week plan's day, the thread's morning). */
  not_before: string | null;
  /** The files his drafts of it may carry; the one on a draft is its media_query when media_kind is "file". */
  media: MediaFile[];
  /** The post an encore rewrites or a remix borrows the format of. */
  source: XPost | null;
  /** A remix: what the model said the source's format is. */
  breakdown: { hook?: string; structure?: string; length?: string; images?: string; why?: string } | null;
};

export type Made = {
  kind: MadeKind;
  key: string;
  story_id: number | null;
  skipped: string | null;
  not_before: string | null;
  source_post_id: string | null;
  media: MediaFile[];
  created_at: string;
};

export type Timing = { hours: number[]; days: number[]; hours_learned: boolean; days_learned: boolean; detail: string };
export type Reach = { median_7d: number | null; n_7d: number; baseline: number | null; n_baseline: number; fell: boolean; detail: string };
export type ShipLog = { made: Made[]; timing: Timing; reach: Reach; feed: string };

export type FormatStat = {
  format: string;
  topic: string;
  posts: number;
  median_lift: number;
  outliers: number;
  /** [id, handle, text, lift] */
  examples: [string, string, string, number][];
  own_posts: number;
  own_median_pct: number | null;
};
export type FormatLibrary = {
  formats: FormatStat[];
  named: { post_id: string; handle: string; views: number; author_median: number; breakdown: NonNullable<MadeView["breakdown"]> }[];
};

/** Where the page loads one of his files from. */
export const mediaUrl = (path: string) => `/api/media?path=${encodeURIComponent(path)}`;

/** The reviewer's comparison of one draft with posts whose outcome is known. */
export type Standing = {
  /** The share of the known posts it beat, 0 to 1. */
  score: number;
  beat: number;
  of: number;
  /** The same per kind of post, in words: "beat 3 of 3 drafts you turned down". */
  lines: string[];
  judged_at: string;
};

export type XMedia = { kind: "image" | "video" | "gif"; /** The picture, or a video's first frame. */ url: string };
export type XAuthor = { handle: string; name: string | null; avatar_url: string | null; /** Null when the page did not say. */ verified: boolean | null };
export type XQuoted = { id: string | null; handle: string | null; text: string | null; media: XMedia[] };
export type XPost = XAuthor & {
  id: string;
  posted_at: string | null;
  text: string;
  media: XMedia[];
  quoted: XQuoted | null;
  counts: { replies: number | null; reposts: number | null; likes: number | null; views: number | null };
  /** When the counts were read. */
  captured_at: string | null;
};

export type ModelCall = {
  provider: "glm" | "gemini" | "groq" | "openrouter" | "relay";
  model: string;
  /** What Relay says answered. */
  served_by: string | null;
  /** The key's place in key_envs, when the provider has more than one. */
  key: number | null;
  outcome: "ok" | "rate_limited" | "server_error" | "timeout" | "down" | "error";
  ms: number;
  tokens_in: number;
  tokens_out: number;
};
export type StepKind = "read" | "vision" | "writer" | "checks" | "review" | "reader" | "action" | "pause" | "outcome";
export type StepState = "ok" | "failed" | "skipped" | "waiting";
export type Step = {
  id: string;
  /** One pass over the post; round numbers start again in each. */
  run: number;
  /** 1 to 3 inside a write round, null outside the rounds. */
  round: number | null;
  kind: StepKind;
  state: StepState;
  at: string | null;
  summary: string;
  /** The check that failed, by name: "adds_something". */
  fail: string | null;
  lines: { ok: boolean | null; label: string; text: string }[];
  /** Providers and keys that were tried or passed over before the one that answered. */
  fallbacks: string[];
  calls: ModelCall[];
};
export type AutomationItem = {
  row: AutopilotRow;
  /** The post answered or quoted. */
  target: XPost | null;
  /** His post once it is found on X; until then the page draws row.text as a draft. */
  sent: XPost | null;
  steps: Step[];
};

export type ReplyOption = { id: number; kind: string; text: string };
export type DraftAuto =
  | { state: "waiting"; looks_at: string }
  | { state: "held" }
  | { state: "skipped"; why: string }
  | { state: "scheduled"; at: string | null; log_id: number };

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
  /** For a reply: whom it answered and the views the parent had. */
  reply_to_handle: string | null;
  parent_views: number | null;
  /** The post as the card draws it. */
  card: XPost | null;
  /** What the learner measured: who wrote it, its views by 2 h and 24 h, how it stands among his own posts. */
  outcome: Outcome | null;
};

export type ImpressionKind = "original" | "reply_autopilot" | "reply_manual" | "quote";
/** His numbers for Your posts; views are X's impressions, the latest read of each post. */
export type Analytics = {
  impressions: { days: number; total: number; previous: number; by_kind: { kind: ImpressionKind; total: number; previous: number }[] }[];
  daily: { date: string; views: number; posts: number }[];
  kinds: {
    kind: "original" | "reply" | "quote";
    median_7d: number | null;
    n_7d: number;
    previous_7d: number | null;
    median_28d: number | null;
    n_28d: number;
    previous_28d: number | null;
  }[];
  engagement: { rate_7d: number | null; previous_7d: number | null; rate_28d: number | null; previous_28d: number | null };
  followers: { week_start: string; followers: number; /** Against the week before; null for the first. */ change: number | null }[];
  reply_share: { median: number; n: number } | null;
  /** Monday is day 0; null until 30 posts have settled views. */
  heatmap: { day: number; hour: number; posts: number; median_views: number }[] | null;
  top: { id: string; text: string; kind: ImpressionKind; views: number; posted_at: string }[];
  /** A sharp fall in his views pauses the posts autopilot. */
  reach: Reach;
  /** The autopilot's originals of the last 7 days by content-mix bucket, against the target. */
  mix: { bucket: "progress" | "tips" | "questions"; target_pct: number; count: number; pct: number }[];
  /** Followers gained in the hours after his latest posts, where the stored reads show it. */
  follows: { id: string; text: string; kind: ImpressionKind; posted_at: string; gained: number }[];
  follows_note: string;
};

/** What one engine run did with a story; drafts land in the drafts list. */
export type EngineReport = {
  story_id: number;
  angle: string | null;
  skipped: string | null;
  drafts: number[];
  rejected: { text: string; reason: string; /** Which check dropped it: "copied", "house rules" or "fact check". */ check?: string }[];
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

/** What the judge said of an option: a claim the source does not back, whether it fits the post, whether it is noise. */
type ReplyVerdict = { unsupported: string | null; fits: boolean | null; noise: boolean | null; why: string };
type ReplySuggestion = { kind: "reaction" | "take" | "add" | "question" | string; text: string; intent_url: string; verdict?: ReplyVerdict };

export type ReplySuggestions = {
  post: { id: string; handle: string; text: string; views: number | null; replies: number | null };
  replies: ReplySuggestion[];
  rejected: { text: string; reason: string; /** Which check dropped it: "copied", "house rules", "fact check" or "numbers". */ check?: string }[];
  /** What the writer could not see ("has an image I can't see"); the options are then reactions or questions only. */
  notes: string[];
  /** The judge called the post one to stay away from; null when it did not say. */
  post_sensitive?: boolean | null;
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
  /** The post as the card draws it. */
  card: XPost | null;
  /** The newest options written for it that nobody sent yet. */
  options: ReplyOption[];
  /**
   * Why autopilot did not send a reply, when it looked and held back. A draft that waits for his Send has no failed
   * check: `fail` is null and `why` starts "waiting for your approval" (x/pilot.ts, `isReady`).
   */
  held: { fail: string | null; why: string } | null;
  /** Its account or the search that found it has the Auto flag: only then may Auto send under it. Absent on an older server. */
  auto_ok?: boolean;
  /** Its author follows him back: a reply between mutuals counts most on X, so these sort first. Absent on an older server. */
  follows_me?: boolean;
  /** The pictures the vision model reads (three of the post's, one of its quote's) and what it said. */
  pictures: { url: string; frame: boolean; description: string | null; by: string | null }[];
  /** The newest request to have its pictures read. */
  describe: Task | null;
};

export type ModelUsage = {
  provider: "glm" | "gemini" | "groq" | "relay";
  model: string;
  /** Free and unlimited, on this machine. */
  local: boolean;
  key_set: boolean;
  requests: number;
  errors: number;
  last_rate_limit: string | null;
  requests_minute: number;
  /** What Asterick holds itself to: requests a minute and a day; 0 is none. */
  limit: { rpm: number; rpd: number } | null;
};

/** One API key, named only by its environment variable. */
export type KeyUsage = {
  provider: string;
  key: string;
  requests: number;
  errors: number;
  /** Models this key is left alone for after a 429, and until when. */
  cooling: { model: string; until: string }[];
  /** Why the provider refused the key (401 or 403); it stays out until a restart. */
  refused: string | null;
};

export type ProviderUsage = {
  /** Midnight US Pacific, when the daily counters reset. */
  resets_at: string;
  models: ModelUsage[];
  /** Every key that is set; absent on servers from before more than one key per provider. */
  keys?: KeyUsage[];
  by_task: { task: string; provider: string; model: string; requests: number }[];
  routes: { task: string; public: boolean; steps: string[] }[];
};

type ReplyStage = "posting" | "possible" | "unseen";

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
  /** Autopilot may send a reply under this account's posts without him. Absent on a server without the safety layer. */
  auto_reply?: boolean;
  /** The account follows him back, as he set it in Setup. Absent on an older server. */
  follows_me?: boolean;
  /** The last read failed for a temporary reason (the bridge was down) and is being retried soon. Absent on an older server. */
  retrying?: boolean;
};

type SuggestedAuthor = { handle: string; reason: string };

export type ReplyLoop = {
  on: boolean;
  pause: { state: "running" } | { state: "until"; until: string } | { state: "until_resumed" };
  window: string;
  cadence_minutes: number;
  reads: { total: number; scheduled: number; in_tab: number; walls: number };
  read_limit: number;
  scheduled_limit: number;
  /** Posts young enough to reply to that the reading found, per hour over the last six. */
  fresh_per_hour: number;
  /** Fresh original posts per hour by where they were first seen, over the last six hours. */
  fresh_by_source: { watched: number; search: number; feed: number };
};

/** One saved X search: its schedule, how its last runs went, and what it has led to. */
export type SavedSearch = {
  id: number;
  query: string;
  every_minutes: number;
  paused: boolean;
  last_run_at: string | null;
  next_run_at: string | null;
  /** Minutes between runs now, after any back-off. */
  gap_minutes: number;
  last_error: string | null;
  runs: number;
  posts_found: number;
  candidates_made: number;
  /** Autopilot may send a reply under a post this search found. Absent on a server without the safety layer. */
  auto_reply?: boolean;
};

/** An author Asterick never replies to or quotes; `from_config` ones can only be removed in asterick.toml. */
export type SkippedAuthor = { handle: string; from_config: boolean };

export type SearchOverview = {
  searches: SavedSearch[];
  watch: { backend: "web" | "xai"; every_minutes: number; off_reason: string | null };
  xai: { key_env: string; key_set: boolean; model: string; posts_today: number; profiles_today: number; daily_post_cap: number };
};

export type Authors = { authors: Author[]; suggested: SuggestedAuthor[]; reply_loop: ReplyLoop };

export type AutopilotChannelName = "posts" | "replies";
type AutopilotCheck = { name: string; passed: boolean; detail: string };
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
  /** "you" when he pressed Send now or Schedule now. */
  actor: "autopilot" | "you";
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
  /* The safety layer's additions. An older server sends none of them; x/pilot.ts reads them. */
  /** What it does with a reply or post that passed: nothing, wait for him, or send. "off" when switched off. */
  mode?: AutopilotMode;
  /** Why the autopilot dropped it from Auto to Draft by itself, until he chooses a mode again. */
  fell_back?: string | null;
  /**
   * Why no model on the channel's own route can write now ("Relay is down", "All reply models are out of quota"),
   * and until when if that is known. Null while any step of the route can write: the local model being off is no
   * blocker then. An older server sends nothing, and the card falls back to the local model's state.
   */
  writer_down?: { why: string; until: string | null } | null;
  /** Replies, outside the sending hours: the hour they open again on his clock ("09:30"). Drafts wait meanwhile. */
  quiet?: { until: string; at: string } | null;
  /**
   * No judge strong enough could read what the channel wrote (a judge is never weaker than the writer), so it is
   * left for him: why, since when, how many, and when the channel tries again. Null while a judge answers.
   */
  no_judge?: { why: string; since: string; at: string; left: number; retry_at: string } | null;
  /** Drafts waiting for his Send. No more are written at five. */
  waiting?: number;
};
export type Autopilot = {
  posts: AutopilotChannel;
  replies: AutopilotChannel;
  settings: {
    posts: {
      /** What Comma presses for an original or quote that clears the gate. */
      press: "post" | "schedule";
      hold_minutes: number;
      interim_per_day: number;
      per_day: number;
      /** Posts a day about his own projects, counted apart from the other originals. */
      project_per_day: number;
      project_gap_minutes: number;
      min_gap_hours: number;
      window_start: string;
      window_end: string;
      lead_minutes: number;
    };
    replies: { per_hour: number; min_gap_minutes: number; max_gap_minutes?: number; window_start: string; window_end: string; max_age_minutes: number; min_views?: number; min_followers?: number; auto_reply_any?: boolean };
  };
  /** `interim`: pass/fail checks decide alone. `full`: the measured reviewer chooses the draft. */
  posts_gate: { mode: "interim" | "full"; detail: string };
  scheduled: AutopilotRow[];
  /** When the next automatic post can go out. */
  posts_next_slot: string | null;
  x_scheduled_url: string;
  /** Autopilot replies with under 5 views an hour in, out of those read at that age (last 14 days). */
  low_reach: { read: number; low: number };
  /* The safety layer's additions (crates/server/src/autopilot.rs). All optional: an older server sends none of them. */
  /** The limits in force, set in Setup and never looser than the ceilings. */
  limits?: AutopilotLimits;
  /** The loosest each limit may be, from asterick.toml. */
  ceilings?: AutopilotLimits;
  /** His day, in the configured zone: what went out against the day's limit. */
  today?: Partial<Record<AutopilotChannelName, AutopilotToday>>;
  /** Every press is skipped and logged as "would have". */
  dry_run?: boolean;
  /** When Auto drops to Draft by itself if he does not open X Manager first: last opened plus 18 h. Null before the first open. */
  auto_falls_back_at?: string | null;
};
export type AutopilotMode = "off" | "draft" | "auto";
/** Nested by channel, then by limit name; x/pilot.ts names the ones the UI shows. */
export type AutopilotLimits = { [key: string]: AutopilotLimits | number | string | boolean | string[] | null | undefined };
export type AutopilotToday = { sent: number; drafted: number; remaining: number; limit: number; waiting: number };

/** `x_manager` is the X workspace's own conversation, which the chat lists leave out. */
export type SessionSummary = { id: number; created_at: string; title: string | null; kind?: "chat" | "x_manager" };

/** `DELETE /api/sessions/{id}`: the chat is in the trash until `purge_at`. */
export type TrashInfo = { deleted_at: string; purge_at: string };
/** A chat in the trash, for the Trash page. `deleted_by` is local, show or phone. */
export type TrashedChat = { id: number; title: string | null; created_at: string; deleted_at: string; deleted_by: string; purge_at: string };

/** "medium" is AI Studio's alone; each model row lists the levels it takes. */
export type Thinking = "off" | "low" | "medium" | "high";
/** What a chat was set to in the picker. `model` is "auto" or a route step such as "relay:gemini-web:Neon". */
/** How much a chat does on its own; only his click on the mode switch sets it. */
export type ChatMode = "ask" | "plan" | "auto_edits";
export type ChatChoice = { model: string; thinking: Thinking; private: boolean; mode?: ChatMode; build?: BuildChoice };
/** A cap on a model's calls and what it has used of it. */
export type CapLine = { used: number; limit: number; window: "day" | "hour" };
/** One row of the model picker. */
export type ChatModel = {
  id: string;
  label: string;
  group: string;
  thinking: Thinking[];
  tools: "native" | "text" | "none";
  cap: CapLine | null;
  available: boolean;
  why_not: string | null;
  hint: string | null;
};
export type ChatCap = { step: string; per_day: number | null; per_hour: number | null };

export type RuleFile = "style" | "lessons" | "house";
export type RuleStatus = "candidate" | "active" | "archived";

export type Rule = {
  id: number;
  file: RuleFile;
  text: string;
  status: RuleStatus;
  origin: "user" | "edit" | "own_posts" | "stats";
  evidence: number;
  /** A scoped rule is shown only to drafts of this kind, format and topic. */
  scope_kind: string | null;
  scope_format: string | null;
  scope_topic: string | null;
  /** House rules: what the check does to a draft that breaks it. */
  mode: "off" | "warn" | "block" | null;
  /** The newest decision behind the rule. */
  because: { kind: string; draft: string; final: string | null; reason: string | null } | null;
};

/** One change to what the writer is taught, or one refused with its reason. `actor` is user, reflect, study, outcomes, derive, curator or reviewer. */
export type LedgerRow = {
  id: number;
  at: string;
  actor: string;
  op: string;
  outcome: "applied" | "refused";
  reason: string | null;
  rule_id: number | null;
  before: string | null;
  after: string | null;
  /** The change in one plain sentence, written by the server. */
  summary: string;
};

/** One post on his account and what it earned. */
export type Outcome = {
  post_id: string;
  writer: "him" | "edited" | "asterick";
  /** It went out with no click of his. */
  autopilot: boolean;
  kind: "original" | "quote" | "reply";
  topic: string;
  text: string;
  posted_at: string | null;
  views_2h: number | null;
  views_24h: number | null;
  /** The highest reading so far. */
  views: number | null;
  parent_handle: string | null;
  parent_text: string | null;
  parent_views: number | null;
  /** Its views for every 1,000 views of the post it answered. */
  reach: number | null;
  /** Where its views stand among his own posts of the kind, 0 to 100; null before it is a day old. */
  pct: number | null;
  reach_pct: number | null;
  /** The two together: how well it did by his own standards. */
  standing: number | null;
};
export type GroupMedian = { who: "him" | "asterick" | "autopilot"; kind: string; posts: number; median_views: number | null; median_standing: number | null };
export type Outcomes = { medians: GroupMedian[]; posts: Outcome[] };

/** One measurement of the reviewer on comparisons whose answer it was not shown. */
export type ReviewerRun = {
  id: number;
  at: string;
  judge: string;
  pairs: number;
  correct: number;
  accuracy: number | null;
  bar: number;
  trusted: boolean;
  /** The numbers per kind of comparison. */
  detail: { sets?: { name: string; pairs: number; correct: number; /** Pairs where its answer changed when the two texts were swapped. */ unsure?: number }[] };
};
export type Reviewer = {
  /** Whether it may choose which draft goes out. */
  ready: boolean;
  /** Why, in plain words. */
  detail: string;
  bar: number;
  min_pairs: number;
  runs: ReviewerRun[];
};
export type VoiceProfile = { id: number; text: string; built_from: number; built_at: string };
export type LearningOverview = { voice: VoiceProfile | null; medians: GroupMedian[]; sync: SyncStatus };

/** `chat`: whether any chat step can answer (the local model, or a cloud step with a key). Older servers leave it out. */
export type ServiceStatus = { model: boolean; bridge: boolean; chat?: boolean };

export type FeedKind = "news" | "draft" | "performance" | "learned";

/** A news item of the feed; the feed's other kinds are no longer shown. */
export type FeedItem = { id: number; created_at: string; story?: Story };

export type GateEntry = { id: number; label: string; lane: "background" | "user" | "interactive"; since: string };

/** Who holds the model, who waits and when the GPU's pause ends. */
export type Gate = { running: GateEntry | null; cooling_until: string | null; waiting: GateEntry[] };

type SyncState = "idle" | "running";
type SyncOutcome = "learned" | "no_changes" | "waiting" | "failed";

export type SyncRun = {
  trigger: "auto" | "manual";
  started_at: string;
  finished_at: string;
  /** `waiting` only in runs from before learner v3. */
  outcome: SyncOutcome;
  /** Pairs of posts the study step compared. */
  reviewed: number;
  rules_added: number;
  rules_promoted: number;
  rules_retired: number;
  /** What the run did, in a sentence or two; null for runs from before learner v3. */
  summary: string | null;
  error: string | null;
};

export type SyncStatus = {
  auto: boolean;
  every_minutes: number;
  /** Outcomes and decisions that are new since posts were last compared. */
  pending: number;
  state: SyncState;
  run: { trigger: "auto" | "manual"; started_at: string; step: string } | null;
  last: SyncRun | null;
  last_learned_at: string | null;
  next_run_at: string | null;
  already_running: boolean;
};

type Source = { ok: boolean; reason: string | null };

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

type ProjectStatus = "active" | "paused" | "done";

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
  /** `owner/name` when the project came from GitHub. */
  github_repo: string | null;
  is_private: boolean;
  pushed_at: string | null;
  language: string | null;
  synced_at: string | null;
};

export type NewProject = { name: string; summary: string; link?: string; repo_path?: string };

export type Commit = { hash: string; committed_at: string; subject: string; areas: string[]; added: number; removed: number };

export type NeverTerm = { id: number; term: string; note: string };

/** A story made from a project's work, with everything Claude thought about it. */
export type BipDraft = {
  id: number;
  text: string;
  status: "proposed" | "approved" | "rejected" | "posted";
  /** What the autopilot did with it: scheduled, sent, posted, failed. */
  autopilot: string | null;
  score: number | null;
  created_at: string;
  posted_at: string | null;
  closed_reason: string | null;
  reviewer_note: string | null;
  media_kind: string | null;
  media_query: string | null;
  post_id: string | null;
  views: number | null;
  /** The writer: why this story, the angle, what it cut. */
  reasoning: string;
  /** The strict editor: why this one won. */
  editor_reasoning: string;
  /** The edits the editor asked for. */
  editor_critique: string;
  /** He held it or changed its words: the autopilot leaves it alone. */
  held: boolean;
};

/** What was decided before any version was written. */
export type BipPlan = {
  changed: string;
  why_care: string;
  number: string;
  picture: string;
  /** What the project is in plain words, when the post had to introduce it. */
  intro: string;
  /** account: the account's own intro. project: the project's first post. normal: every later one. */
  mode: "account" | "project" | "normal" | "";
};

/** The scheduled post X still holds for a story. */
export type BipScheduledOnX = { log_id: number; scheduled_for: string | null };

/** One time he asked for a story again, and why. */
export type BipRetry = {
  id: number;
  story_id: number;
  /** 1 for the first retry. */
  round: number;
  reason: string;
  created_at: string;
  /** Empty while it is still being written. */
  finished_at: string | null;
  plan: BipPlan | null;
  note: string;
  /** The old post still scheduled on X, when the story already was. */
  held_for_x: BipScheduledOnX | null;
};

/** One version written for a story, with its marks and the reason behind its verdict. */
export type BipVersion = {
  id: number;
  story_id: number;
  round: number;
  slot: number;
  /** How this version tells the story. */
  angle: string;
  format: string;
  text: string;
  /** As first written, before the editor's edits or his own. */
  written: string;
  /** The writer's note on what this version bets on. */
  why: string;
  score: number | null;
  scores: Record<string, number> | null;
  /** picked: the strict editor's choice. cleared: passed everything, not chosen. failed: out. */
  verdict: "picked" | "cleared" | "failed";
  reason: string;
  /** Set on the one version the story's draft carries. */
  chosen_by: "editor" | "you" | null;
  edited: boolean;
  /** The plan's call: a picture only when the content has to be seen, and why. */
  needs_picture: boolean;
  picture_why: string;
  /** The file found for it, when it needs one. */
  picture: string | null;
  /** Which retry wrote it; 0 is the first writing. */
  retry: number;
  created_at: string;
  updated_at: string;
};

/** When a waiting project post goes out, and what decides it. */
export type BipPosting = {
  running: boolean;
  why: string | null;
  next_slot: string | null;
  hold_minutes: number;
  per_day: number;
  can_post_now: boolean;
};

export type BipVerdict = { outcome: "picked" | "rejected"; reasoning: string; detail: string; created_at: string };

export type BipStory = {
  story_id: number | null;
  kind: string;
  key: string;
  project: string | null;
  title: string;
  created_at: string;
  skipped: string | null;
  /** Why this story was picked and what it left out. */
  thinking: string;
  facts: string[];
  media: MediaFile[];
  engine_note: string | null;
  verdicts: BipVerdict[];
  drafts: BipDraft[];
  plan: BipPlan | null;
  /** Every version written, oldest round first. */
  versions: BipVersion[];
  retries: BipRetry[];
  /** The post X still holds scheduled for this story, which a retry leaves alone. */
  scheduled_on_x: BipScheduledOnX | null;
  /** Why it cannot be retried, when it cannot. */
  retry_blocked: string | null;
};

export type BipCandidate = {
  project: string;
  real_changes: number;
  changes: string[];
  numbers: string[];
  media: MediaFile[];
  score: number | null;
  verdict: "picked" | "cut" | "nothing";
  note: string;
};

export type BipProject = Project & { posts: number; views: number; last_posted_at: string | null };

export type BuildInPublicData = {
  projects: BipProject[];
  candidates: BipCandidate[];
  stories: BipStory[];
  /** What the autopilot will do with each waiting draft, by draft id. */
  auto: Record<string, DraftAuto>;
  posting: BipPosting;
};

export type GithubSynced = { repos: number; added: number; commits: number };

/** Fired when the server says this browser is not signed in (a phone without a valid pairing). */
export const LOCKED_EVENT = "asterick:locked";

/** A kind of work the router routes, as the server names it. */
export type Job = "chat" | "private_chat" | "post" | "shiplog" | "learn" | "study" | "reply" | "quote" | "vision" | "check" | "judge" | "image" | "other";

/** Whether a route step can take work now; mirrors `StepState` in providers/router/status.rs. */
export type RouteStepState =
  | { kind: "ready" }
  | { kind: "no_key" }
  | { kind: "key_refused" }
  | { kind: "cooling"; until: string }
  | { kind: "capped"; window: "day" | "hour"; resets_at: string | null }
  | { kind: "quota_out"; resets_at: string }
  | { kind: "down"; why: string }
  | { kind: "off" }
  | { kind: "paced" };

export type ModelScore = { value: number; kind: string; measured_on: string; drafts: number | null; source: string };

export type RouteStep = {
  step: string;
  state: RouteStepState;
  quota: { used: number; limit: number; window: "day" | "hour"; resets_at: string | null } | null;
  last_ok: string | null;
  last_error: { at: string; words: string } | null;
  calls_24h: number;
  failures_24h: number;
  latency_ms: number | null;
  dry_days: number;
  skipped: { count: number; last_reason: string; last_at: string } | null;
  /** Measured only; null is unmeasured. */
  score: ModelScore | null;
};

export type JobRoute = {
  job: Job;
  source: "code_default" | "file" | "override";
  locked: string | null;
  may_leave: boolean;
  steps: RouteStep[];
  file_steps: string[];
  serving: number | null;
  needs_local: boolean;
  addable: { step: string; allowed: boolean; why_not: string | null }[];
};

export type RoutingState = {
  revision: number;
  local_off: boolean;
  local_up: boolean;
  jobs: JobRoute[];
  models: { step: string; cost: "free" | "paced" | "plan" | "local" }[];
  boot_notes: string[];
};

export type RouteViolation = { rule: string; job: Job; step: string | null; message: string };
export type RuleReport = { violations: RouteViolation[]; warnings: RouteViolation[] };
export type RouteChanges = Partial<Record<Job, string[]>>;
export type RoutingSnapshot = { overrides: RouteChanges; local_off: boolean };
export type RouteRevision = { id: number; at: string; source: string; note: string | null; before: RoutingSnapshot; after: RoutingSnapshot };
export type StepTest = { step: string; outcome: "answered" | "failed" | "not_called"; ms: number | null; words: string };
export type TestRun = { job: Job; results: StepTest[] };
export type PresetId = "no_local" | "free_first" | "best_quality" | "claude_saver";
export type RoutePreset = { id: PresetId; title: string; line: string };
export type PresetPreview = { changes: RouteChanges; unchanged: { job: Job; why: string }[]; violations: RouteViolation[]; local_off: boolean; stops: Job[] };
export type RouteSuggestion = { id: string; job: Job; kind: string; title: string; evidence: { label: string; value: string }[]; changes: RouteChanges };

export class ApiError extends Error {
  /** The HTTP status, when the server answered. */
  status?: number;
  /** The server's code, when its body named one ("no_workdir: ..." or `{ "code": ... }`). */
  code?: string;
  /** The parsed body of a failed answer, for errors that carry more than words (a 410's dates). */
  body?: Record<string, unknown>;
  constructor(message: string, status?: number, code?: string, body?: Record<string, unknown>) {
    super(message);
    this.status = status;
    this.code = code;
    this.body = body;
  }
}

function parsedBody(body: string): Record<string, unknown> | undefined {
  try {
    const parsed: unknown = JSON.parse(body);
    return parsed && typeof parsed === "object" ? (parsed as Record<string, unknown>) : undefined;
  } catch {
    return undefined;
  }
}

/** The code a failed body names: `{ "code": "x" }`, `{ "error": { "code": "x" } }`, or an error that starts "x: ". */
export function errorCode(body: string): string | undefined {
  try {
    const parsed = JSON.parse(body) as { code?: unknown; error?: unknown };
    if (typeof parsed.code === "string") return parsed.code;
    if (parsed.error && typeof parsed.error === "object" && typeof (parsed.error as { code?: unknown }).code === "string") return (parsed.error as { code: string }).code;
    if (typeof parsed.error === "string") return /^([a-z_]+):\s/.exec(parsed.error)?.[1];
  } catch {
    return /^([a-z_]+):\s/.exec(body.trim())?.[1];
  }
  return undefined;
}

/** True when the server has no such route: an older binary that lacks a newer control. */
export const isMissingRoute = (error: unknown) => error instanceof ApiError && (error.status === 404 || error.status === 405);

export async function request<T>(path: string, init: RequestInit = {}): Promise<T> {
  // Only a JSON body gets the JSON content type: a body-less POST that claims JSON fails to parse on
  // the server. A file upload sets its own content type, with the form's boundary.
  const headers = typeof init.body === "string" ? { "content-type": "application/json", ...init.headers } : init.headers;
  const response = await fetch(path, { ...init, headers });
  const body = await response.text();
  // A phone whose pairing was revoked: the phone app asks for the code again.
  if (response.status === 401) window.dispatchEvent(new Event(LOCKED_EVENT));
  if (!response.ok) throw new ApiError(errorMessage(body) ?? `${response.status} ${response.statusText}`, response.status, errorCode(body), parsedBody(body));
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
    // axum's own rejections (400, 415, 422) are plain text.
    return body.trim().slice(0, 200) || undefined;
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
type ComposeResult = { kind: "awaiting_user"; intent_url: string } | { kind: "opened_on_x"; gif_attached: boolean; note: string };

export type Publication = { attempt: PublishInfo | null } & ComposeResult;

export type ReplyOpened = { attempt: ReplyAttempt | null } & ComposeResult;

/** `kind` is "show" for a show-mode session, which gets the whole desktop app until `ends_at` (Unix ms). */
export type AuthSession = { remote: boolean; authed: boolean; kind?: "laptop" | "phone" | "show"; ends_at?: number | null };

export type VoiceSourceName = "x_post" | "x_reply" | "x_dm" | "linkedin" | "whatsapp";
export type VoiceSource = {
  source: VoiceSourceName;
  tone: string;
  enabled: boolean;
  lines: number;
  /** How many of its lines the writers are shown. Absent on an older server. */
  in_use?: number;
  last_run_at: string | null;
  last_added: number | null;
  note: string | null;
  own_name: string | null;
  sample: { id: number; text: string; context: string | null; added_at: string }[];
};
export type ToneProfile = { tone: string; lines: number; summary: string };
export type VoicePanel = {
  sources: VoiceSource[];
  profiles: ToneProfile[];
  check: { at: string; tone: string; pairs: number; correct: number; note: string | null } | null;
  folder: string;
};
export type ImportScan = { files: number; added: number; waiting: string[] };
export type VoiceCheckResult = { pairs: number; correct: number; accuracy: number; near_chance: boolean; note: string };

export const api = {
  voice: () => request<VoicePanel>("/api/voice"),
  setVoiceSource: (source: VoiceSourceName, on: boolean) => request<null>(`/api/voice/sources/${source}/on`, { method: "PUT", body: JSON.stringify({ on }) }),
  deleteVoiceSource: (source: VoiceSourceName) => request<number>(`/api/voice/sources/${source}`, { method: "DELETE" }),
  deleteVoiceLine: (id: number) => request<null>(`/api/voice/lines/${id}`, { method: "DELETE" }),
  setVoiceName: (source: VoiceSourceName, name: string) =>
    request<ImportScan>(`/api/voice/sources/${source}/name`, { method: "PUT", body: JSON.stringify({ name }) }),
  scanVoiceFolder: () => post<ImportScan>("/api/voice/scan"),
  uploadVoiceFile: (file: File) => request<ImportScan>(`/api/voice/upload?name=${encodeURIComponent(file.name)}`, { method: "POST", body: file }),
  sessions: () => request<SessionSummary[]>("/api/sessions"),
  /** A retried create with the same `key` returns the chat the first one made. */
  /** With `setup`, the chat's choice and working folder are set in the same call (an older server ignores the body). */
  createSession: (key?: string, setup?: { choice?: Partial<ChatChoice>; workdir?: string | null }) =>
    request<number>("/api/sessions", { method: "POST", ...(key ? { headers: { "idempotency-key": key } } : {}), ...(setup ? { body: JSON.stringify(setup) } : {}) }),
  /** Moves the chat to the trash; 409 `busy` while it answers or draws. */
  deleteSession: (id: number) => request<TrashInfo>(`/api/sessions/${id}`, { method: "DELETE" }),
  restoreSession: (id: number) => post<{ restored: boolean }>(`/api/sessions/${id}/restore`),
  trash: () => request<TrashedChat[]>("/api/sessions/trash"),
  /** Laptop only: the server refuses these through the tunnel. */
  purgeChat: (id: number) => request<{ purged: boolean }>(`/api/trash/${id}`, { method: "DELETE" }),
  emptyTrash: () => request<{ purged: number; skipped: number[] }>("/api/trash", { method: "DELETE" }),
  /** A server without /api/status reads as both services being down. */
  status: () => optional(request<ServiceStatus>("/api/status"), { model: false, bridge: false }),
  messages: (session: number) => request<Message[]>(`/api/sessions/${session}/messages`),
  /** Stops the session's run, wherever it was started; false when none was running. */
  stopRun: (session: number) => post<{ stopped: boolean }>(`/api/sessions/${session}/stop`),
  chatImages: (session: number) => request<ChatImage[]>(`/api/sessions/${session}/images`),
  deleteImage: (session: number, image: string) => request<null>(`/api/sessions/${session}/images/${encodeURIComponent(image)}`, { method: "DELETE" }),
  neonHealth: () => request<NeonHealth>("/api/neon/health"),
  neonStatus: () => request<NeonStatus>("/api/neon/status"),
  /** Takes a chat Gemini kept for "Open in Gemini" off the kept list (and out of Gemini). */
  forgetKept: (chat: string) => request<null>(`/api/neon/kept/${encodeURIComponent(chat)}`, { method: "DELETE" }),
  chatModels: () => request<ChatModel[]>("/api/chat/models"),
  chatCaps: () => request<ChatCap[]>("/api/chat/caps"),
  /** Sets a model's cap on chat calls; with neither limit it is removed. */
  setChatCap: (cap: ChatCap) => request<ChatCap[]>("/api/chat/caps", { method: "PUT", body: JSON.stringify(cap) }),
  chatChoice: (session: number) => request<ChatChoice>(`/api/sessions/${session}/choice`),
  setChatChoice: (session: number, change: Partial<ChatChoice>) =>
    request<ChatChoice>(`/api/sessions/${session}/choice`, { method: "PUT", body: JSON.stringify(change) }),
  /** Sets the folder a chat's file tools read; the server checks it is under the clone root. */
  /** Makes one new folder directly under the clone root: `name` is lower case, digits and dashes; `-2` is added when taken. */
  createFolder: (name: string) => post<{ name: string; path: string }>("/api/chat/folders", { name }),
  setChatWorkdir: (session: number, workdir: string | null) =>
    request<unknown>(`/api/sessions/${session}/workdir`, { method: "PUT", body: JSON.stringify({ workdir }) }),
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
  myAnalytics: () => request<Analytics>("/api/me/analytics"),
  refreshMyPosts: () => post<Queued>("/api/me/refresh"),
  rules: () => optional(request<Rule[]>("/api/learning/rules"), []),
  addRule: (file: RuleFile, text: string) => post<number>("/api/learning/rules", { file, text }),
  updateRule: (id: number, change: { text?: string; status?: RuleStatus }) =>
    request<null>(`/api/learning/rules/${id}`, { method: "PATCH", body: JSON.stringify(change) }),
  deleteRule: (id: number) => request<null>(`/api/learning/rules/${id}`, { method: "DELETE" }),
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
  dismissFresh: (id: string, reason?: string) => post<null>(`/api/replies/candidates/${id}/dismiss`, reason ? { reason } : undefined),
  sendReply: (id: string, text: string, suggestionId?: number) =>
    post<AutopilotRow | Queued>(`/api/replies/candidates/${id}/send`, { text, suggestion_id: suggestionId ?? null }),
  scheduleDraft: (id: number, text?: string) => post<AutopilotRow | Queued>(`/api/drafts/${id}/schedule`, text === undefined ? undefined : { text }),
  postDraft: (id: number, text?: string) => post<AutopilotRow | Queued>(`/api/drafts/${id}/post`, text === undefined ? undefined : { text }),
  holdDraft: (id: number, held: boolean) => post<null>(`/api/drafts/${id}/hold`, { held }),
  /** Swaps the file a draft carries for another its story offers, or takes it off with null. */
  setDraftMedia: (id: number, path: string | null) => post<null>(`/api/drafts/${id}/media`, { path }),
  shipLog: () => request<ShipLog>("/api/shiplog"),
  runShipLog: () => post<Queued>("/api/shiplog/run"),
  autopilotFeed: () => request<AutomationItem[]>("/api/autopilot/feed?limit=40"),
  xTrace: (trace: string) => request<Step[]>(`/api/x/trace/${encodeURIComponent(trace)}`),
  xMe: () => request<XAuthor>("/api/x/me"),
  /** Opens X's composer with the reply written in it, and starts looking for the reply on X. The user presses Post there. */
  composeReply: (postId: string, text: string) => post<ReplyOpened>("/api/replies/compose", { post_id: postId, text }),
  /** "Check again" for a reply that may already be on X, including one sent before Asterick was watching. */
  checkReply: (postId: string) => post<ReplyAttempt | null>(`/api/replies/candidates/${postId}/check`),
  verifyReply: (attempt: number) => post<null>(`/api/replies/attempts/${attempt}/verify`),
  replyPosted: (attempt: number, link?: string) => post<null>(`/api/replies/attempts/${attempt}/posted`, link ? { url: link } : undefined),
  /** "I didn't post it", or with `declined` a no to one possible match. */
  replyNotPosted: (attempt: number, declined?: string) => post<null>(`/api/replies/attempts/${attempt}/not-posted`, declined ? { declined } : undefined),
  activeTasks: () => request<Task[]>("/api/tasks?state=active"),
  /** Removes a finished pasted-link card (`reply.suggest_url`) for good. */
  dismissLinkTask: (id: number) => request<null>(`/api/tasks/${id}`, { method: "DELETE" }),
  task: (id: number) => request<Task>(`/api/tasks/${id}`),
  cancelTask: (id: number) => post<Task>(`/api/tasks/${id}/cancel`),
  authors: () => request<Authors>("/api/authors"),
  addAuthor: (handle: string) => post<string>("/api/authors", { handle }),
  skippedAuthors: () => request<SkippedAuthor[]>("/api/skipped-authors"),
  skipAuthor: (handle: string) => post<string>("/api/skipped-authors", { handle }),
  unskipAuthor: (handle: string) => request<null>(`/api/skipped-authors/${encodeURIComponent(handle)}`, { method: "DELETE" }),
  searches: () => request<SearchOverview>("/api/searches"),
  addSearch: (query: string) => post<SavedSearch>("/api/searches", { query }),
  removeSearch: (id: number) => request<null>(`/api/searches/${id}`, { method: "DELETE" }),
  pauseSearch: (id: number, paused: boolean) => request<null>(`/api/searches/${id}/pause`, { method: "PUT", body: JSON.stringify({ paused }) }),
  removeAuthor: (handle: string) => request<null>(`/api/authors/${encodeURIComponent(handle)}`, { method: "DELETE" }),
  pinAuthor: (handle: string, pinned: boolean) =>
    request<null>(`/api/authors/${encodeURIComponent(handle)}/pin`, { method: "PUT", body: JSON.stringify({ pinned }) }),
  switchReplyLoop: (on: boolean) => request<null>("/api/replies/loop", { method: "PUT", body: JSON.stringify({ on }) }),
  resumeReplyLoop: () => post<null>("/api/replies/loop/resume"),
  autopilot: () => request<Autopilot>("/api/autopilot"),
  switchAutopilot: (channel: AutopilotChannelName, on: boolean) =>
    request<null>(`/api/autopilot/${channel}/switch`, { method: "PUT", body: JSON.stringify({ on }) }),
  resumeAutopilot: (channel: AutopilotChannelName) => post<null>(`/api/autopilot/${channel}/resume`),
  setAutopilotMode: (channel: AutopilotChannelName, mode: AutopilotMode) =>
    request<unknown>(`/api/autopilot/${channel}/mode`, { method: "PUT", body: JSON.stringify({ mode }) }),
  /** A partial body. Answers 422 with the reason when a value is looser than its ceiling, and stores nothing. */
  setAutopilotLimits: (limits: AutopilotLimits) => request<AutopilotLimits>("/api/autopilot/limits", { method: "PUT", body: JSON.stringify(limits) }),
  /** Both channels Off and reading off, in one press. */
  stopAutopilot: () => post<unknown>("/api/autopilot/stop"),
  /** Tells the server he opened X Manager, so Auto does not fall back to Draft for want of him. */
  autopilotSeen: () => post<unknown>("/api/autopilot/seen"),
  setAuthorAuto: (handle: string, on: boolean) =>
    request<unknown>(`/api/authors/${encodeURIComponent(handle)}/auto`, { method: "PUT", body: JSON.stringify({ on }) }),
  setAuthorFollows: (handle: string, on: boolean) =>
    request<unknown>(`/api/authors/${encodeURIComponent(handle)}/follows`, { method: "PUT", body: JSON.stringify({ on }) }),
  setSearchAuto: (id: number, on: boolean) => request<unknown>(`/api/searches/${id}/auto`, { method: "PUT", body: JSON.stringify({ on }) }),
  /** "I deleted it on X": noted at once as a cancellation, which the learner reads as a strong no. */
  autopilotCancelled: (id: number) => post<null>(`/api/autopilot/log/${id}/cancelled`),
  learningSync: () => request<SyncStatus>("/api/learning/sync"),
  learningOverview: () => request<LearningOverview>("/api/learning/overview"),
  outcomes: () => request<Outcomes>("/api/learning/outcomes"),
  learnNow: () => post<SyncStatus>("/api/learning/sync"),
  /** Whether this browser is the laptop or a phone on the tunnel, and if a phone, whether it is paired. */
  authSession: () => request<AuthSession>("/api/auth/session"),
  login: (code: string) => post<{ ok: boolean }>("/api/auth/login", { code }),
  system: () => request<SystemSnapshot>("/api/system"),
  providerUsage: () => request<ProviderUsage>("/api/providers/usage"),
  /** Which models do which job, changed from the app (Settings, Routing). */
  routing: {
    state: () => request<RoutingState>("/api/routing"),
    check: (changes: RouteChanges) => post<RuleReport>("/api/routing/check", { changes }),
    apply: (base: number, changes: RouteChanges, source = "manual") =>
      request<RoutingState>("/api/routing", { method: "PUT", body: JSON.stringify({ base_revision: base, changes, source }) }),
    reset: (job: Job, base: number) => request<RoutingState>(`/api/routing/${job}`, { method: "DELETE", body: JSON.stringify({ base_revision: base }) }),
    setLocal: (off: boolean, base: number) => request<RoutingState>("/api/routing/local", { method: "PUT", body: JSON.stringify({ off, base_revision: base }) }),
    test: (job: Job, steps: string[] | null, includePaced: boolean) =>
      post<TestRun>(`/api/routing/${job}/test`, { steps: steps ?? undefined, include_paced: includePaced }),
    history: (limit = 50) => request<RouteRevision[]>(`/api/routing/history?limit=${limit}`),
    undo: (revision: number, base: number) => post<RoutingState>("/api/routing/undo", { revision, base_revision: base }),
    presets: () => request<RoutePreset[]>("/api/routing/presets"),
    preview: (id: PresetId, jobs: Job[] | "all") => post<PresetPreview>(`/api/routing/presets/${id}/preview`, { jobs }),
    suggestions: () => request<RouteSuggestion[]>("/api/routing/suggestions"),
  },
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
  buildInPublic: () => request<BuildInPublicData>("/api/build-in-public"),
  syncGithub: () => post<GithubSynced>("/api/github/sync"),
  /** Makes this version the story's draft. One that did not clear the bar is held. */
  chooseVersion: (id: number) => post<{ draft: number; held: boolean }>(`/api/build-in-public/versions/${id}/choose`),
  editVersion: (id: number, text: string) => request<null>(`/api/build-in-public/versions/${id}`, { method: "PUT", body: JSON.stringify({ text }) }),
  /** Writes one version again; answers with the new version, or the task when the writer is slow. */
  rewriteVersion: (id: number) => post<BipVersion | Queued<BipVersion>>(`/api/build-in-public/versions/${id}/rewrite`),
  retryStory: (storyId: number, reason: string) => post<unknown>(`/api/build-in-public/stories/${storyId}/retry`, { reason }),
  rejectStory: (storyId: number, reason?: string) => post<null>(`/api/build-in-public/stories/${storyId}/reject`, reason ? { reason } : undefined),
};

/** Sends a message and yields the agent's events as they stream in. */
export async function* sendMessage(
  session: number,
  text: string,
  signal: AbortSignal,
  choice?: Pick<ChatChoice, "model" | "thinking">,
  attachments?: string[],
): AsyncGenerator<AgentEvent> {
  yield* agentEvents(`/api/sessions/${session}/messages`, { text, ...choice, ...(attachments?.length ? { attachments } : {}) }, signal);
}

/** Try again on a failed reply: the server goes on from the log as it stands and stores no new message. 409 once it has a final answer. */
export async function* retryReply(session: number, signal: AbortSignal): AsyncGenerator<AgentEvent> {
  yield* agentEvents(`/api/sessions/${session}/messages`, { retry: true }, signal);
}

/** Asks the newest question again: the answer it had is kept as an earlier version. Streams like a message. */
export async function* askAgain(session: number, signal: AbortSignal, choice?: Pick<ChatChoice, "model" | "thinking">): AsyncGenerator<AgentEvent> {
  yield* agentEvents(`/api/sessions/${session}/again`, { ...choice }, signal);
}

/** The Image chip and the picture card's actions: a picture made with no chat-model step, streamed like a reply. */
export async function* generateImage(session: number, ask: ImageAsk, signal: AbortSignal): AsyncGenerator<AgentEvent> {
  yield* agentEvents(`/api/sessions/${session}/images`, ask, signal);
}

/** Save to folder for a picture: `images/<name>.<ext>` in the working folder, after his approval. */
export async function* saveImage(session: number, image: string, name: string | undefined, signal: AbortSignal): AsyncGenerator<AgentEvent> {
  yield* agentEvents(`/api/sessions/${session}/images/${encodeURIComponent(image)}/save`, name ? { name } : {}, signal);
}

/** Where a stored picture is served: the original, the 640 px preview, or the tiny blur-up. */
export const imageUrl = (session: number, image: string, size?: "preview" | "tiny") =>
  `/api/sessions/${session}/images/${encodeURIComponent(image)}${size ? `?size=${size}` : ""}`;

/** Carries on the session's last reply where the output limit cut it off, yielding its events. */
/** Save to folder: an artifact's files written through write_file, streamed like a reply (its permission questions show). */
export async function* saveArtifact(session: number, files: { path: string; content: string }[], signal: AbortSignal, incomplete = false): AsyncGenerator<AgentEvent> {
  // An artifact read only in part says so on the permission card.
  yield* agentEvents(`/api/sessions/${session}/artifacts/save`, { files, ...(incomplete ? { incomplete } : {}) }, signal);
}

export async function* continueReply(session: number, signal: AbortSignal): AsyncGenerator<AgentEvent> {
  yield* agentEvents(`/api/sessions/${session}/continue`, {}, signal);
}

/**
 * The run in flight on a session, from its start, for a page opened or reloaded mid-turn. Yields
 * nothing when none is running. A watcher the server let go of mid-run attaches again.
 */
export async function* watchRun(session: number, signal: AbortSignal): AsyncGenerator<AgentEvent> {
  for (;;) {
    const response = await fetch(`/api/sessions/${session}/live`, { signal });
    // A server without the route answers with the app's page, which is not a stream.
    if (response.status === 204 || !response.ok || !response.headers.get("content-type")?.startsWith("text/event-stream")) return;
    let attached = false;
    let ended = false;
    for await (const event of readEvents(response)) {
      attached ||= event.type === "attached";
      ended ||= event.type === "finished" || event.type === "error";
      yield event;
    }
    if (!attached || ended) return;
  }
}

async function* agentEvents(url: string, body: object, signal: AbortSignal): AsyncGenerator<AgentEvent> {
  const response = await fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
    signal,
  });
  if (!response.ok || !response.body) {
    const body = await response.text();
    throw new ApiError(errorMessage(body) ?? response.statusText, response.status, errorCode(body), parsedBody(body));
  }
  yield* readEvents(response);
}

/** A server-sent event stream's data lines, as agent events. */
async function* readEvents(response: Response): AsyncGenerator<AgentEvent> {
  if (!response.body) return;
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
