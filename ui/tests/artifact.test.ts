// Run with `node --test ui/tests/` (Node strips the types).
import assert from "node:assert/strict";
import { test } from "node:test";

import { crc32, entryOf, splitArtifacts, zipFiles } from "../src/chat/parts/artifact.ts";

const fence = (info: string, body: string) => "```" + info + "\n" + body + "\n```";

test("two named fences are one artifact in place of the fences", () => {
  const text = ["Here is the page.", "", "**index.html**", fence("html", "<p>hi</p>"), "", fence('css title="styles.css"', "p { color: red }"), "", "Open index.html."].join("\n");
  const segments = splitArtifacts(text);
  assert.deepEqual(segments.map((segment) => segment.kind), ["text", "artifact", "text"]);
  const card = segments[1];
  assert.ok(card?.kind === "artifact");
  assert.deepEqual(card.artifact.files.map((file) => [file.path, file.language]), [["index.html", "html"], ["styles.css", "css"]]);
  assert.equal(card.artifact.source, "fenced");
  assert.ok(segments[0]?.kind === "text" && !segments[0].text.includes("**index.html**"));
});

test("ordinary snippets stay code blocks; a whole page or a long named file is an artifact", () => {
  assert.equal(splitArtifacts(`Run this:\n${fence("bash", "npm install")}`).length, 1);
  assert.equal(splitArtifacts(fence('js title="a.js"', "const a = 1;")).length, 1);
  const page = splitArtifacts(fence("html", "<!doctype html>\n<html><body>x</body></html>"));
  assert.ok(page[0]?.kind === "artifact" && page[0].artifact.files[0]?.path === "index.html");
  const long = Array.from({ length: 20 }, (_, n) => `line ${n}`).join("\n");
  assert.equal(splitArtifacts(fence("py:main.py", long))[0]?.kind, "artifact");
  // A tool fence is never an artifact.
  assert.equal(splitArtifacts(`${fence("tool", '{"name":"a"}')}\n${fence('js file="b.js"', "x")}`).length, 1);
});

test("a Gemini Canvas from Comma is an artifact with its title, partial or unreadable", () => {
  const text = 'I made it.\n\n> Made in Gemini Canvas ("Hello"): shown here, nothing was saved to your PC. Only the part of the code in view could be read.\n\n' + fence('jsx file="HelloAnimated.jsx"', "export default 1;");
  const [, card] = splitArtifacts(text);
  assert.ok(card?.kind === "artifact");
  assert.equal(card.artifact.title, "Hello");
  assert.equal(card.artifact.source, "canvas");
  assert.equal(card.artifact.partial, true);
  assert.equal(card.artifact.files[0]?.path, "HelloAnimated.jsx");
  const lost = splitArtifacts('> Made in Gemini Canvas ("T"), but its content could not be read from the page. Nothing was saved to your PC.');
  assert.ok(lost[0]?.kind === "artifact" && lost[0].artifact.unreadable && lost[0].artifact.files.length === 0);
});

test("the entry is the page, then a component", () => {
  assert.equal(entryOf([{ path: "a.css", language: "css", code: "" }, { path: "App.tsx", language: "tsx", code: "" }]), 1);
  assert.equal(entryOf([{ path: "App.tsx", language: "tsx", code: "" }, { path: "index.html", language: "html", code: "" }]), 1);
});

test("the zip holds each file with its CRC", () => {
  assert.equal(crc32(new TextEncoder().encode("123456789")), 0xcbf43926);
  const zip = zipFiles([{ path: "a.txt", language: "", code: "hi" }, { path: "src/b.js", language: "js", code: "x" }]);
  const view = new DataView(zip.buffer);
  assert.equal(view.getUint32(0, true), 0x04034b50);
  assert.equal(view.getUint32(zip.length - 22, true), 0x06054b50);
  assert.equal(view.getUint16(zip.length - 22 + 10, true), 2);
});

test("an open fence that names its file is one writing artifact that grows; closing it keeps the same artifact", async () => {
  const head = "Here is the card:\n\n```jsx title=\"PricingCard.jsx\"\nexport default function PricingCard() {\n";
  const early = splitArtifacts(head, { open: true });
  const card = early.find((segment) => segment.kind === "artifact");
  assert.ok(card?.kind === "artifact" && card.artifact.writing === true);
  assert.equal(card.artifact.files[0]?.path, "PricingCard.jsx");
  const later = splitArtifacts(`${head}  return <div />;\n`, { open: true }).find((segment) => segment.kind === "artifact");
  assert.ok(later?.kind === "artifact" && later.artifact.files[0]!.code.length > card.artifact.files[0]!.code.length);
  // Not streaming, a short open fence stays a code block, as before.
  assert.equal(splitArtifacts(head).some((segment) => segment.kind === "artifact"), false);
  const body = Array.from({ length: 16 }, (_, index) => `  const line${index} = ${index};`).join("\n");
  const open = splitArtifacts(`${head}${body}\n`, { open: true }).find((segment) => segment.kind === "artifact");
  const closed = splitArtifacts(`${head}${body}\n}\n\`\`\`\n\nDone.`, { open: true }).find((segment) => segment.kind === "artifact");
  assert.ok(open?.kind === "artifact" && closed?.kind === "artifact");
  assert.equal(closed.artifact.writing, undefined);
  // The same card in the same place: its title and file, and the code it had so far.
  assert.equal(closed.artifact.title, open.artifact.title);
  assert.equal(closed.artifact.files[0]?.path, open.artifact.files[0]?.path);
  assert.ok(closed.artifact.files[0]!.code.startsWith(open.artifact.files[0]!.code.trimEnd()));
});
