// Run with `node --test ui/tests/`. A real build, into a temporary folder: the page preloads the two fonts of the
// first screen and the Markdown chunk, and each link points at a file the build wrote.
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));

test("the built page preloads Geist and Source Serif roman, and the Markdown chunk", { timeout: 120_000 }, async () => {
  const { build } = await import("vite");
  const out = mkdtempSync(join(tmpdir(), "asterick-preload-"));
  try {
    await build({ root, logLevel: "silent", build: { outDir: out, emptyOutDir: true } });
    const html = readFileSync(join(out, "index.html"), "utf8");
    const links = [...html.matchAll(/<link\b[^>]*>/g)].map((match) => match[0]);
    const hrefOf = (link: string) => /href="([^"]+)"/.exec(link)?.[1] ?? "";
    const fonts = links.filter((link) => /rel="preload"/.test(link) && /as="font"/.test(link));
    assert.equal(fonts.length, 2);
    assert.ok(fonts.some((link) => /\/assets\/geist-latin-wght-normal-/.test(hrefOf(link))));
    assert.ok(fonts.some((link) => /\/assets\/source-serif-4-latin-wght-normal-/.test(hrefOf(link))));
    for (const link of fonts) assert.match(link, /crossorigin/);
    const markdown = links.filter((link) => /rel="modulepreload"/.test(link) && /\/Markdown-[\w-]+\.js"/.test(link));
    assert.equal(markdown.length, 1);
    for (const link of [...fonts, ...markdown]) assert.ok(existsSync(join(out, hrefOf(link))), hrefOf(link));
  } finally {
    rmSync(out, { recursive: true, force: true });
  }
});
