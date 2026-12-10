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
  | { type: "finished" }
  | { type: "error"; message: string };

/** Reply and quote target the draft's source post, so they need an X source. */
export type PublishMode = "post" | "reply" | "quote";

export type DraftStatus = "proposed" | "approved" | "rejected" | "posted";

export type Draft = {
  id: number;
  text: string;
  hook_type: string | null;
  status: DraftStatus;
  created_at: string;
  score?: number | null;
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

export type ReplySuggestion = { kind: string; text: string; intent_url: string };

export type ReplySuggestions = {
  post: { id: string; handle: string; text: string; views: number | null; replies: number | null };
  replies: ReplySuggestion[];
  rejected: { text: string; reason: string }[];
};

export type SessionKind = "chat" | "x_manager";

export type SessionSummary = { id: number; created_at: string; title: string | null; kind?: SessionKind };

export type RuleFile = "style" | "lessons";
export type RuleStatus = "candidate" | "active" | "retired";

export type Rule = {
  id: number;
  file: RuleFile;
  text: string;
  status: RuleStatus;
  origin: "user" | "review" | "stats";
  evidence: number;
  updated_at: string;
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

export class ApiError extends Error {}

async function request<T>(path: string, init: RequestInit = {}): Promise<T> {
  const response = await fetch(path, {
    ...init,
    headers: { "content-type": "application/json", ...init.headers },
  });
  const body = await response.text();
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
    return (JSON.parse(body) as { error?: string }).error;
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
    post<{ kind: "awaiting_user"; intent_url: string }>(`/api/drafts/${id}/publish`, { mode }),
  stories: () => request<Story[]>("/api/stories"),
  myPosts: () => request<Post[]>("/api/me/posts"),
  refreshMyPosts: () => post<{ seen: number; new: number }>("/api/me/refresh"),
  draftNext: () => post<EngineReport | null>("/api/engine/next"),
  rules: () => optional(request<Rule[]>("/api/learning/rules"), []),
  addRule: (file: RuleFile, text: string) => post<number>("/api/learning/rules", { file, text }),
  updateRule: (id: number, change: { text?: string; status?: RuleStatus }) =>
    request<null>(`/api/learning/rules/${id}`, { method: "PATCH", body: JSON.stringify(change) }),
  draftStory: (storyId: number) => post<EngineReport>(`/api/engine/stories/${storyId}`),
  suggestReplies: (url: string) => post<ReplySuggestions>("/api/replies/suggest", { url }),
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
