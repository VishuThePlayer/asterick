// Run with `node --test ui/tests/` (Node strips the types).
import assert from "node:assert/strict";
import { test } from "node:test";

import { artifactHistory, artifactSig, artifactsIn, chatIdOf, splitArtifacts } from "../src/chat/parts/artifact.ts";

const named = (path: string, body: string) => "```tsx title=\"" + path + "\"\n" + body + "\n```";
const long = (word: string) => Array.from({ length: 16 }, (_, n) => `// ${word} ${n}`).join("\n");

test("a later artifact with the same entry path is the next version, in place", () => {
  const texts = [named("src/App.tsx", long("one")), "no code here", named("src/App.tsx", long("two")), named("src/Other.tsx", long("x")), named("src/App.tsx", long("three"))];
  const list = artifactsIn(texts);
  assert.equal(list.length, 4);
  const history = artifactHistory(list);
  const first = history.get(artifactSig(list[0]!));
  const last = history.get(artifactSig(list[3]!));
  assert.equal(first?.versions.length, 3);
  assert.equal(first?.index, 0);
  assert.equal(last?.index, 2);
  assert.equal(last?.versions, first?.versions);
  assert.equal(history.get(artifactSig(list[2]!))?.versions.length, 1);
  // The same answer drawn twice is the same version, not a new one.
  assert.equal(artifactHistory([list[0]!, list[0]!]).get(artifactSig(list[0]!))?.versions.length, 1);
});

test("a Canvas note with a kept chat link gives Open in Gemini; one without gives none", () => {
  const block = ['> Made in Gemini Canvas ("Hello") <https://gemini.google.com/u/1/app/abc123>: shown here, nothing was saved to your PC.', "", '```jsx file="Hello.jsx"', "export default () => <p>hi</p>;", "```"].join("\n");
  const card = splitArtifacts(block).find((segment) => segment.kind === "artifact");
  assert.ok(card?.kind === "artifact");
  assert.equal(card.artifact.openUrl, "https://gemini.google.com/u/1/app/abc123");
  assert.equal(card.artifact.title, "Hello");
  assert.equal(chatIdOf(card.artifact.openUrl ?? ""), "abc123");
  const unread = splitArtifacts('> Made in Gemini Canvas ("Hello") <https://gemini.google.com/u/1/app/abc123>, but its content could not be read from the page.');
  const empty = unread.find((segment) => segment.kind === "artifact");
  assert.ok(empty?.kind === "artifact" && empty.artifact.unreadable && empty.artifact.openUrl !== null);
  const old = splitArtifacts('> Made in Gemini Canvas ("Hello"): shown here.\n\n```jsx file="a.jsx"\nx\n```').find((segment) => segment.kind === "artifact");
  assert.ok(old?.kind === "artifact" && old.artifact.openUrl === null && !old.artifact.unreadable);
});
