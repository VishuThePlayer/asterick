// Pictures in chat, as parts: built from the server's image events while a run streams, and from the stored
// generate_image call and its small result after a reload. Kept free of views so node's test runner can load it.
import type { FailureAction, ImageStage } from "../../api";
import type { Part } from "../turns";
import type { PartReducer } from "./index";

export const IMAGE_TOOL = "generate_image";
export const STAGES: readonly ImageStage[] = ["queued", "sending", "drawing", "fetching", "saving"];
export const ASPECTS = ["16:9", "1:1", "4:5", "3:2", "2:3"] as const;
export type Aspect = (typeof ASPECTS)[number];

export type ImageShot = { imageId: string; width: number; height: number; tiny: string | null };
export type ImageFailure = {
  code: string;
  message: string;
  action: FailureAction | null;
  retryAt: string | null;
  chatUrl: string | null;
  /** The step asked to draw, when the failure said ("comma:aistudio:gemini-nano-banana-3"). */
  model: string | null;
  /** Gemini's own words: the refusal's first sentence, or what it answered instead of drawing. */
  detail: string | null;
  /** Whether the prompt had reached Gemini (a cancel after it has used one request). */
  sent: boolean | null;
  /** When the failure came, in ms since the epoch; unknown for one rebuilt from the log. */
  at: number | null;
};

export type ImagePart = {
  kind: "image";
  /** The generate_image call's id: stable across the stream and the stored log. */
  id: string;
  /** The id the stream's image events carry. */
  eventId: string;
  prompt: string;
  aspect: string;
  count: number;
  status: "running" | "done" | "failed";
  stage: ImageStage;
  stageAt: string | null;
  /** Requests ahead of this one for a Gemini tab, when the server knows. */
  ahead: number | null;
  startedAt: string | null;
  /** The median of the last successful runs, shown as "usually about N s". */
  typicalMs: number | null;
  images: ImageShot[];
  /** Pictures asked for that did not come, with why. */
  missing: { code: string; message: string }[];
  failure: ImageFailure | null;
  /** The picture this one edits or varies. */
  fromImage: string | null;
  /** The earlier card (its call id) this one is a new version of: Regenerate. */
  versionOf: string | null;
  source: "tool" | "chip" | "answer";
};

const text = (value: unknown): string | null => (typeof value === "string" && value ? value : null);
const count = (value: unknown) => (typeof value === "number" && value >= 1 ? Math.min(Math.floor(value), 4) : 1);
const sourceOf = (value: unknown): ImagePart["source"] => (value === "tool" || value === "answer" ? value : "chip");

function failureOf(event: { code?: unknown; message?: unknown; action?: unknown; retry_at?: unknown; chat_url?: unknown; detail?: unknown; sent?: unknown; model?: unknown }, at: number | null): ImageFailure {
  return {
    code: text(event.code) ?? "failed",
    message: text(event.message) ?? "The picture could not be made.",
    action: (text(event.action) as FailureAction | null) ?? null,
    retryAt: text(event.retry_at),
    chatUrl: text(event.chat_url),
    model: text(event.model),
    detail: text(event.detail),
    sent: typeof event.sent === "boolean" ? event.sent : null,
    at,
  };
}

const shotOf = (raw: unknown): ImageShot | null => {
  if (!raw || typeof raw !== "object") return null;
  const record = raw as Record<string, unknown>;
  const imageId = text(record.image_id) ?? text(record.id);
  if (!imageId) return null;
  const size = (value: unknown) => (typeof value === "number" && value > 0 ? value : 0);
  return { imageId, width: size(record.width), height: size(record.height), tiny: text(record.tiny) };
};

/** `image_started` adds a developing card; `image_stage`, `image_done` and `image_failed` move it along. */
export const imageReducer: PartReducer = (parts, event) => {
  if (event.type === "image_started") {
    const id = event.call_id || event.id;
    if (parts.some((part) => part.kind === "image" && part.eventId === event.id)) return parts;
    const card: ImagePart = {
      kind: "image",
      id,
      eventId: event.id,
      prompt: event.prompt,
      aspect: event.aspect || "1:1",
      count: count(event.count),
      status: "running",
      stage: "queued",
      stageAt: event.started_at,
      ahead: null,
      startedAt: event.started_at,
      typicalMs: event.typical_ms ?? null,
      images: [],
      missing: [],
      failure: null,
      fromImage: event.from_image ?? null,
      versionOf: event.version_of ?? null,
      source: sourceOf(event.source),
    };
    return [...parts, card];
  }
  if (event.type !== "image_stage" && event.type !== "image_done" && event.type !== "image_failed") return parts;
  return parts.map((part) => {
    if (part.kind !== "image" || part.eventId !== event.id || part.status !== "running") return part;
    if (event.type === "image_stage") {
      // Stages only move forward: a late "sending" after "drawing" is not a step back. "queued" after "sending" is
      // real: the request waits for a free Gemini tab, and the card must not say "Sending the prompt" meanwhile.
      const next = STAGES.indexOf(event.stage);
      const waits = event.stage === "queued" && part.stage === "sending";
      if (next < STAGES.indexOf(part.stage) && !waits) return { ...part, ahead: event.ahead ?? part.ahead };
      return { ...part, stage: event.stage, stageAt: event.at, ahead: event.ahead ?? null };
    }
    if (event.type === "image_done") {
      const images = event.images.map(shotOf).filter((shot): shot is ImageShot => shot !== null);
      if (!images.length) return { ...part, status: "failed", failure: failureOf({ code: "no_image", message: "Gemini made no picture." }, Date.now()) };
      return { ...part, status: "done", stage: "saving", images, missing: event.missing ?? [] };
    }
    return { ...part, status: "failed", failure: failureOf(event, Date.now()) };
  });
};

/** A picture card rebuilt from its stored call and result. A call with no result was cut off before it ended. */
export function imageFromStored(callId: string, args: string | null, result: string | undefined, at: string | null): ImagePart {
  let asked: Record<string, unknown> = {};
  try {
    asked = JSON.parse(args ?? "{}") as Record<string, unknown>;
  } catch {
    asked = {};
  }
  const part: ImagePart = {
    kind: "image",
    id: callId,
    eventId: callId,
    prompt: text(asked.prompt) ?? "",
    aspect: text(asked.aspect) ?? text(asked.aspect_ratio) ?? "1:1",
    count: count(asked.count),
    status: "failed",
    stage: "saving",
    stageAt: null,
    ahead: null,
    startedAt: at,
    typicalMs: null,
    images: [],
    missing: [],
    failure: null,
    fromImage: text(asked.from_image),
    versionOf: text(asked.version_of),
    source: sourceOf(asked.source),
  };
  if (result === undefined) return { ...part, failure: failureOf({ code: "failed", message: "This picture was interrupted before it finished." }, null) };
  let parsed: Record<string, unknown> = {};
  try {
    // A failed call's result is "error: " and then the error as JSON.
    parsed = JSON.parse(result.replace(/^error:\s*/, "")) as Record<string, unknown>;
  } catch {
    // A plain-text result is an error line ("error: ...").
    return { ...part, failure: failureOf({ code: "failed", message: result.replace(/^error:\s*/, "") }, null) };
  }
  const error = parsed.error;
  if (error && typeof error === "object") return { ...part, failure: failureOf(error as Record<string, unknown>, null) };
  const images = (Array.isArray(parsed.images) ? parsed.images : []).map(shotOf).filter((shot): shot is ImageShot => shot !== null);
  const missing = (Array.isArray(parsed.missing) ? parsed.missing : []).flatMap((raw) => {
    const record = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
    const code = text(record.code);
    return code ? [{ code, message: text(record.message) ?? "" }] : [];
  });
  if (!images.length) return { ...part, failure: failureOf({ code: "no_image", message: "Gemini made no picture." }, null) };
  return { ...part, status: "done", images, missing };
}

/**
 * Pictures Gemini drew inside a normal answer, rebuilt from their stored ids; their sizes and prompt come from the
 * picture list. The same card as a drawing: when none came, it fails with its own reason, like a drawing does.
 */
export function imagesFromAnswer(ids: string[], at: string | null, missing: { code: string; message: string }[] = [], key = ids[0] ?? "none"): ImagePart {
  const first = missing[0];
  return {
    kind: "image",
    id: `answer-${key}`,
    eventId: `answer-${key}`,
    prompt: "",
    aspect: "1:1",
    count: ids.length,
    status: "done",
    stage: "saving",
    stageAt: null,
    ahead: null,
    startedAt: at,
    typicalMs: null,
    images: ids.map((imageId) => ({ imageId, width: 0, height: 0, tiny: null })),
    missing: ids.length ? missing : [],
    failure: ids.length ? null : failureOf({ code: first?.code ?? "image_unreadable", message: first?.message ?? "The picture in the answer could not be fetched.", sent: true }, null),
    fromImage: null,
    versionOf: null,
    source: "answer",
    ...(ids.length ? {} : { status: "failed" as const }),
  };
}

/** A picture still developing when its stream ended: Stop, or the connection closed. */
export function endRunning(parts: Part[], stopped: boolean, now: number): Part[] {
  return parts.map((part) => {
    if (part.kind !== "image" || part.status !== "running") return part;
    const took = part.startedAt ? ` after ${clock(now - new Date(part.startedAt).getTime())}` : "";
    const failure = stopped
      ? failureOf({ code: "cancelled", message: `Cancelled${took}.`, sent: STAGES.indexOf(part.stage) >= STAGES.indexOf("drawing") }, now)
      : failureOf({ code: "failed", message: "The connection closed before the picture arrived." }, now);
    return { ...part, status: "failed", failure };
  });
}

/** Every finished picture in the parts, in order: the lightbox walks them with Left and Right. */
export function shotsIn(parts: Part[]): { shot: ImageShot; part: ImagePart }[] {
  return parts.flatMap((part) => (part.kind === "image" ? part.images.map((shot) => ({ shot, part })) : []));
}

/** The ratio "16:9" as numbers; a ratio that cannot be read is square. */
export function ratioOf(aspect: string): [number, number] {
  const [w, h] = aspect.split(":").map(Number);
  return w && h && w > 0 && h > 0 ? [w, h] : [1, 1];
}

/** Elapsed time as "0:42" or "12:05". */
export function clock(ms: number): string {
  const seconds = Math.max(0, Math.floor(ms / 1000));
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
}

/** How long it has run, from when it started (so a card opened mid-run shows the true time). */
export const elapsedMs = (startedAt: string | null, now: number) => (startedAt ? Math.max(0, now - new Date(startedAt).getTime()) : 0);

/** The stage line's words. */
export function stageText(stage: ImageStage, ahead: number | null): string {
  switch (stage) {
    case "queued":
      return ahead && ahead > 0 ? `Queued, ${ahead} ahead` : "Waiting for a free Gemini tab";
    case "sending":
      return "Sending the prompt";
    case "drawing":
      return "Gemini is drawing";
    case "fetching":
      return "Fetching the picture";
    case "saving":
      return "Saving";
  }
}

/** A draw is usually about this long when there are no runs to tell. */
const USUAL_MS = 40_000;

/**
 * Past one and a half times the usual time a card says so, so "no news yet" never looks like "stuck": "Taking longer
 * than usual (usually about 40 s)". Nothing before that, or while it waits its turn.
 */
export function slowText(elapsedMs: number, typicalMs: number | null, stage: ImageStage): string | null {
  if (stage === "queued") return null;
  const usual = typicalMs && typicalMs > 0 ? typicalMs : USUAL_MS;
  return elapsedMs > usual * 1.5 ? `Taking longer than usual (${typicalText(usual)})` : null;
}

/** "usually about 40 s", from the median of the last runs; nothing without one. */
export function typicalText(ms: number | null): string | null {
  if (!ms || ms <= 0) return null;
  const seconds = Math.round(ms / 1000);
  return seconds < 90 ? `usually about ${seconds} s` : `usually about ${Math.round(seconds / 60)} min`;
}

/** A file name from the prompt's first words and the picture's id: "a-fox-in-snow-img_12.png". */
export function downloadName(prompt: string, imageId: string, mime = "image/png"): string {
  const words = prompt
    .toLowerCase()
    .replace(/[^a-z0-9\s-]+/g, " ")
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 6)
    .join("-")
    .slice(0, 48);
  const ext = mime.includes("jpeg") ? "jpg" : mime.includes("webp") ? "webp" : "png";
  return `${words ? `${words}-` : ""}${imageId}.${ext}`;
}

/** The prompt a variation asks for. */
export const variationPrompt = (prompt: string) => `A variation of the attached image, same subject and style. ${prompt}`.trim();

/** One card's versions (Regenerate): the first picture and every later one made as a new version of it, in order. */
export type ImageVersions = { versions: ImagePart[]; index: number };

/** Groups the chat's picture cards by the card they regenerate, following `versionOf` back to the first. */
export function imageVersions(all: ImagePart[]): Map<string, ImageVersions> {
  // One card drawn twice (stored and live at once) is one version, not two: the newer copy wins.
  const parts = [...new Map(all.map((part) => [part.id, part])).values()];
  const byId = new Map(parts.map((part) => [part.id, part]));
  const rootOf = (part: ImagePart) => {
    let at = part;
    const seen = new Set<string>();
    while (at.versionOf && byId.has(at.versionOf) && !seen.has(at.id)) {
      seen.add(at.id);
      at = byId.get(at.versionOf) ?? at;
    }
    return at.id;
  };
  const groups = new Map<string, ImagePart[]>();
  for (const part of parts) {
    const root = rootOf(part);
    groups.set(root, [...(groups.get(root) ?? []), part]);
  }
  const out = new Map<string, ImageVersions>();
  for (const versions of groups.values()) versions.forEach((part, index) => out.set(part.id, { versions, index }));
  return out;
}
