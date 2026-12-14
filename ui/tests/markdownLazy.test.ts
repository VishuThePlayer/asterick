// Run with `node --test ui/tests/`. A stored reply's text is on the page before the Markdown chunk is in, and after.
// The app's .tsx files are compiled here with sucrase, and its style sheets read as nothing.
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { test } from "node:test";
import { transform } from "sucrase";

registerHooks({
  resolve(specifier, context, next) {
    if (!specifier.startsWith(".") || /\.(tsx?|css)$/.test(specifier)) return next(specifier, context);
    for (const ext of [".tsx", ".ts"]) {
      try {
        return next(specifier + ext, context);
      } catch {
        // The next extension.
      }
    }
    return next(specifier, context);
  },
  load(url, context, next) {
    if (url.endsWith(".css")) return { format: "module", source: "export default new Proxy({}, { get: (_, key) => String(key) });", shortCircuit: true };
    if (!url.endsWith(".tsx")) return next(url, context);
    const loaded = next(url, { ...context, format: "module" });
    const code = transform(String(loaded.source), { transforms: ["typescript", "jsx"], jsxRuntime: "automatic", production: true, filePath: url }).code;
    return { format: "module", source: code, shortCircuit: true };
  },
});

const words = "First line of a stored reply.\n\nA **second** paragraph.";

test("a stored reply shows its text before the Markdown chunk is in, and the same text after", async () => {
  const { createElement } = await import("react");
  const { renderToString } = await import("react-dom/server");
  const { Markdown } = await import("../src/components/MarkdownLazy.tsx");
  const text = (html: string) => html.replace(/<!--.*?-->/g, "").replace(/<[^>]+>/g, "").replace(/\s+/g, " ").trim();

  const before = renderToString(createElement(Markdown, null, words));
  // The plain lines, as stored, in the reading font: no spinner and no empty box.
  assert.match(before, /class="prose" style="white-space:pre-wrap"/);
  assert.equal(text(before), "First line of a stored reply. A **second** paragraph.");

  await import("../src/components/Markdown.tsx");
  await new Promise((resolve) => setTimeout(resolve, 0));
  const after = renderToString(createElement(Markdown, null, words));
  assert.doesNotMatch(after, /white-space:pre-wrap/);
  assert.match(after, /<strong>second<\/strong>/);
  assert.equal(text(after), "First line of a stored reply. A second paragraph.");
});
