// Artifacts: the files of one answer, read from its text, kept free of views so node's test runner can load it.
// Any model's named fences make one ("```tsx title=\"src/App.tsx\""), and so does a Gemini Canvas Comma returned
// as `> Made in Gemini Canvas ("title"): ...` followed by `lang file="path"` fences.

export type ArtifactFile = { path: string; language: string; code: string };
export type Artifact = {
  title: string;
  files: ArtifactFile[];
  source: "canvas" | "fenced";
  /** Only part of the code could be read (a Canvas editor that drew the lines in view). */
  partial: boolean;
  /** A Canvas Comma found but could not read: the card says so instead of showing files. */
  unreadable: boolean;
};
export type Segment = { kind: "text"; text: string } | { kind: "artifact"; artifact: Artifact };

/** A single fence with a name is an artifact from this many lines; a shorter one stays a code block. */
const MIN_LINES = 15;
const CANVAS_NOTE = /^> Made in Gemini Canvas(?: \("([^"]*)"\))?(:|,)/;

type Fence = { start: number; end: number; language: string; path: string; code: string; label: number | null };

/** The name a fence's info string gives it: `title="..."`, `file="..."`, `path="..."`, or `lang:path`. */
function nameIn(info: string): string {
  const quoted = /\b(?:title|file|filename|path)="([^"]+)"/.exec(info)?.[1];
  if (quoted) return quoted;
  return /^[\w+#-]+:([\w./\\-]+\.\w+)$/.exec(info.trim())?.[1] ?? "";
}

/** A line that only names the file below it: `**src/App.tsx**`, `` `index.html` ``, `File: a.css`, `### main.py`. */
function nameLine(line: string): string {
  return /^\s*(?:#{1,6}\s+)?(?:\*\*|`)?(?:File:\s*)?([\w./\\-]+\.[A-Za-z0-9]+)(?:\*\*|`)?:?\s*$/.exec(line)?.[1] ?? "";
}

function fences(lines: string[]): Fence[] {
  const found: Fence[] = [];
  for (let at = 0; at < lines.length; at += 1) {
    const open = /^\s*(`{3,}|~{3,})(.*)$/.exec(lines[at] ?? "");
    if (!open) continue;
    const [, fence = "```", info = ""] = open;
    let end = at + 1;
    while (end < lines.length && !new RegExp(`^\\s*${fence[0] === "`" ? "`" : "~"}{${fence.length},}\\s*$`).test(lines[end] ?? "")) end += 1;
    const language = (info.trim().split(/\s|:/)[0] ?? "").toLowerCase();
    let path = nameIn(info);
    let label: number | null = null;
    if (!path) {
      let before = at - 1;
      while (before >= 0 && !(lines[before] ?? "").trim()) before -= 1;
      const named = before >= 0 ? nameLine(lines[before] ?? "") : "";
      if (named) { path = named; label = before; }
    }
    found.push({ start: at, end: Math.min(end, lines.length - 1), language, path, code: lines.slice(at + 1, end).join("\n"), label });
    at = end;
  }
  return found;
}

/** A whole document in one unnamed fence: an HTML page, an SVG, or a component with a default export. */
function wholeDocument(fence: Fence): string {
  const lines = fence.code.split("\n").length;
  if (/<!doctype html|<html[\s>]/i.test(fence.code)) return "index.html";
  if (/^\s*<svg[\s>]/i.test(fence.code)) return "image.svg";
  if (lines >= MIN_LINES && /export\s+default\b/.test(fence.code) && /<[A-Za-z]/.test(fence.code)) return fence.language === "tsx" ? "App.tsx" : "App.jsx";
  return "";
}

/** The text cut into prose and artifacts, in order. A text with no artifact is one text segment. */
export function splitArtifacts(text: string): Segment[] {
  const lines = text.split("\n");
  const noteAt = lines.findIndex((line) => CANVAS_NOTE.test(line));
  const all = fences(lines).filter((fence) => fence.language !== "tool");
  const canvas = noteAt >= 0;
  let picked: Fence[];
  if (canvas) picked = all.filter((fence) => fence.start > noteAt && fence.path);
  else {
    const named = all.filter((fence) => fence.path);
    if (named.length >= 2) picked = named;
    else if (named.length === 1 && (named[0]?.code.split("\n").length ?? 0) >= MIN_LINES) picked = named;
    else {
      const whole = all.map((fence) => ({ fence, path: wholeDocument(fence) })).filter((item) => item.path);
      picked = whole.length === 1 && whole[0] ? [{ ...whole[0].fence, path: whole[0].path }] : [];
    }
  }
  if (!picked.length && !canvas) return [{ kind: "text", text }];
  const note = canvas ? CANVAS_NOTE.exec(lines[noteAt] ?? "") : null;
  const artifact: Artifact = {
    title: note?.[1] || picked[0]?.path || "Files",
    files: picked.map((fence) => ({ path: fence.path.replaceAll("\\", "/"), language: fence.language, code: fence.code })),
    source: canvas ? "canvas" : "fenced",
    partial: canvas && /Only the part of the code in view could be read/.test(lines[noteAt] ?? ""),
    unreadable: canvas && note?.[2] === ",",
  };
  // The lines the card takes over: each picked fence, the line naming it, and the Canvas note.
  const taken = new Set<number>();
  for (const fence of picked) {
    for (let at = fence.start; at <= fence.end; at += 1) taken.add(at);
    if (fence.label !== null) taken.add(fence.label);
  }
  if (canvas) taken.add(noteAt);
  const place = canvas ? noteAt : (picked[0]?.label ?? picked[0]?.start ?? 0);
  const segments: Segment[] = [];
  let buffer: string[] = [];
  const flush = () => {
    const chunk = buffer.join("\n").trim();
    if (chunk) segments.push({ kind: "text", text: chunk });
    buffer = [];
  };
  lines.forEach((line, at) => {
    if (at === place) { flush(); segments.push({ kind: "artifact", artifact }); }
    if (!taken.has(at)) buffer.push(line);
  });
  flush();
  return segments;
}

/** The file to show first: an HTML page, then the first component, then the first file. */
export function entryOf(files: ArtifactFile[]): number {
  const html = files.findIndex((file) => /\.html?$/i.test(file.path));
  if (html >= 0) return html;
  const jsx = files.findIndex((file) => /\.(jsx|tsx)$/i.test(file.path));
  return jsx >= 0 ? jsx : 0;
}

// ---- a .zip of the files, stored (no compression): small, and any unzip opens it ----

const CRC_TABLE = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});

export function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (const byte of bytes) crc = (CRC_TABLE[(crc ^ byte) & 0xff] ?? 0) ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

/** A zip archive holding `files` under their paths. */
export function zipFiles(files: ArtifactFile[]): Uint8Array {
  const encoder = new TextEncoder();
  const parts: Uint8Array[] = [];
  const central: Uint8Array[] = [];
  let offset = 0;
  for (const file of files) {
    const name = encoder.encode(file.path);
    const data = encoder.encode(file.code);
    const crc = crc32(data);
    const local = new DataView(new ArrayBuffer(30));
    [[0, 0x04034b50, 4], [4, 20, 2], [6, 0x0800, 2], [8, 0, 2], [10, 0, 2], [12, 0x21, 2], [14, crc, 4], [18, data.length, 4], [22, data.length, 4], [26, name.length, 2], [28, 0, 2]].forEach(([at, value, size]) => (size === 4 ? local.setUint32(at ?? 0, value ?? 0, true) : local.setUint16(at ?? 0, value ?? 0, true)));
    const entry = new DataView(new ArrayBuffer(46));
    [[0, 0x02014b50, 4], [4, 20, 2], [6, 20, 2], [8, 0x0800, 2], [10, 0, 2], [12, 0, 2], [14, 0x21, 2], [16, crc, 4], [20, data.length, 4], [24, data.length, 4], [28, name.length, 2], [30, 0, 2], [32, 0, 2], [34, 0, 2], [36, 0, 2], [38, 0, 4], [42, offset, 4]].forEach(([at, value, size]) => (size === 4 ? entry.setUint32(at ?? 0, value ?? 0, true) : entry.setUint16(at ?? 0, value ?? 0, true)));
    parts.push(new Uint8Array(local.buffer), name, data);
    central.push(new Uint8Array(entry.buffer), name);
    offset += 30 + name.length + data.length;
  }
  const size = central.reduce((sum, part) => sum + part.length, 0);
  const end = new DataView(new ArrayBuffer(22));
  [[0, 0x06054b50, 4], [4, 0, 2], [6, 0, 2], [8, files.length, 2], [10, files.length, 2], [12, size, 4], [16, offset, 4], [20, 0, 2]].forEach(([at, value, sizeOf]) => (sizeOf === 4 ? end.setUint32(at ?? 0, value ?? 0, true) : end.setUint16(at ?? 0, value ?? 0, true)));
  const all = [...parts, ...central, new Uint8Array(end.buffer)];
  const out = new Uint8Array(all.reduce((sum, part) => sum + part.length, 0));
  let at = 0;
  for (const part of all) { out.set(part, at); at += part.length; }
  return out;
}
