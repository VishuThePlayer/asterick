// The preview's page, built in the parent as strings only: no artifact code runs here. Loaded lazily by the card.
// HTML is sent as it is with its other files inlined; SVG and Markdown are wrapped; React, JSX and TSX files become
// ES modules (sucrase: JSX and TypeScript only), each a data: URL in an import map, with React from the copies under
// /artifact-runtime/. Nothing reaches the network unless he allows it for this preview.
import { transform } from "sucrase";

import { entryOf, kindOf, type ArtifactFile, type ArtifactKind } from "./artifact.ts";

/** The hosts the frame may reach once he allows the network for one preview; the server's ?net=1 policy names the same. */
export const NET_HOSTS = ["https://esm.sh", "https://cdn.tailwindcss.com"] as const;

/** The specifiers the vendored runtime answers, and the file each is in under /artifact-runtime/. */
export const RUNTIME_FILES: Record<string, string> = {
  "@asterick/runtime": "runtime.js",
  react: "react.js",
  "react-dom": "react-dom.js",
  "react-dom/client": "react-dom-client.js",
  "react/jsx-runtime": "react-jsx-runtime.js",
  "react/jsx-dev-runtime": "react-jsx-dev-runtime.js",
};

/** Module sources by specifier (the vendored React), as fetched by the card. */
export type Runtime = Record<string, string>;

export type BuildOptions = {
  /** He allowed the network for this preview: bare imports go to esm.sh, Tailwind's CDN may load. */
  net: boolean;
  runtime: Runtime;
  /** Markdown to static HTML, by the app's own renderer; without it the text is shown as it is. */
  markdown?: (text: string) => string;
};

export type BuildError = { message: string; file: string | null; line: number | null };
export type Built =
  | {
      ok: true;
      html: string;
      kind: ArtifactKind;
      /** Bare imports other than React: they need the network. */
      bare: string[];
      /** Outside addresses the page names (scripts, styles): blocked until the network is allowed. */
      external: string[];
    }
  | { ok: false; error: BuildError };

const STYLE = /\.css$/i;
const JSON_FILE = /\.json$/i;
const PREFIX = "@artifact/";

/** A data: URL for a module's source. */
export const moduleUrl = (source: string) => `data:text/javascript;charset=utf-8,${encodeURIComponent(source)}`;

/** The module a bare import resolves to with the network off: it throws, saying what to do. */
export function needsNetworkStub(name: string): string {
  return `throw new Error(${JSON.stringify(`'${name}' needs the network; allow it for this preview`)});\n`;
}

/** An import that names no file of the artifact. */
const missingStub = (name: string, from: string) =>
  `throw new Error(${JSON.stringify(`${from} imports '${name}', which is not one of this artifact's files`)});\n`;

/** `path` as a normal relative path: forward slashes, no `.` or `..` parts (a `..` past the top is dropped). */
export function normal(path: string): string {
  const out: string[] = [];
  for (const part of path.replaceAll("\\", "/").split("/")) {
    if (!part || part === ".") continue;
    if (part === "..") out.pop();
    else out.push(part);
  }
  return out.join("/");
}

const dirOf = (path: string) => (path.includes("/") ? path.slice(0, path.lastIndexOf("/") + 1) : "");

/** The artifact file a relative import from `from` names, trying the usual extensions and index files. */
export function resolveFile(files: ArtifactFile[], from: string, spec: string): ArtifactFile | null {
  const base = normal(spec.startsWith("/") ? spec : dirOf(normal(from)) + spec);
  const known = new Map(files.map((file) => [normal(file.path), file]));
  for (const ending of ["", ".tsx", ".ts", ".jsx", ".js", ".mjs", ".json", ".css", "/index.tsx", "/index.ts", "/index.jsx", "/index.js"]) {
    const found = known.get(base + ending);
    if (found) return found;
  }
  return null;
}

const isRelative = (spec: string) => spec.startsWith("./") || spec.startsWith("../") || spec.startsWith("/");
const isUrl = (spec: string) => /^(https?:|data:|blob:)/i.test(spec);
/** The package a bare import is from: "lodash/debounce" is lodash, "@scope/pkg/x" is @scope/pkg. */
export const packageOf = (spec: string) => spec.split("/").slice(0, spec.startsWith("@") ? 2 : 1).join("/");

/** Every import and export-from specifier in a module, and dynamic imports with a literal name. */
const IMPORTS = /(\bimport\s*(?:[\w$*{}\s,]+?\s*from\s*)?|\bexport\s*(?:[\w$*{}\s,]+?\s*)from\s*|\bimport\s*\(\s*)(["'])([^"'\n]+)\2/g;

/** The specifiers a module names, in order. */
export function importsOf(code: string): string[] {
  return [...code.matchAll(IMPORTS)].map((match) => match[3] ?? "");
}

function rewriteImports(code: string, rename: (spec: string) => string): string {
  return code.replace(IMPORTS, (_whole, head: string, quote: string, spec: string) => `${head}${quote}${rename(spec)}${quote}`);
}

/** Sucrase's "Unexpected token (3:5)" as a line number. */
const lineOf = (message: string) => {
  const found = /\((\d+):\d+\)/.exec(message);
  return found ? Number(found[1]) : null;
};

/** Text safe inside a <script> or <style> element. */
const inScript = (code: string) => code.replace(/<\/(script)/gi, "<\\/$1").replace(/<!--/g, "<\\!--");
const inStyle = (code: string) => code.replace(/<\/(style)/gi, "<\\/$1");
const escapeHtml = (text: string) => text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

type Graph = {
  imports: Record<string, string>;
  css: string[];
  bare: Set<string>;
  error: BuildError | null;
};

/** Builds every module reachable from `roots`: each transformed, its imports renamed into the import map. */
function buildModules(files: ArtifactFile[], roots: ArtifactFile[], options: BuildOptions): Graph {
  const graph: Graph = { imports: {}, css: [], bare: new Set(), error: null };
  const done = new Set<string>();
  const stylesSeen = new Set<string>();
  const keyOf = (file: ArtifactFile) => PREFIX + normal(file.path);
  const addRuntime = () => {
    for (const [spec, source] of Object.entries(options.runtime)) graph.imports[spec] ??= moduleUrl(source);
  };
  addRuntime();
  const visit = (file: ArtifactFile) => {
    const key = keyOf(file);
    if (done.has(key) || graph.error) return;
    done.add(key);
    if (JSON_FILE.test(file.path)) {
      try {
        graph.imports[key] = moduleUrl(`export default ${JSON.stringify(JSON.parse(file.code))};\n`);
      } catch (error) {
        graph.error = { message: `${file.path} is not valid JSON: ${error instanceof Error ? error.message : String(error)}`, file: file.path, line: null };
      }
      return;
    }
    if (STYLE.test(file.path)) {
      if (!stylesSeen.has(key)) {
        stylesSeen.add(key);
        graph.css.push(file.code);
      }
      // A CSS module's class names read back as their own names, so className={styles.card} still works.
      graph.imports[key] = moduleUrl("export default new Proxy({}, { get: (_, name) => String(name) });\n");
      return;
    }
    let code: string;
    try {
      const typed = /\.tsx?$/i.test(file.path) || file.language === "ts" || file.language === "tsx" || file.language === "typescript";
      code = transform(file.code, {
        transforms: typed ? ["jsx", "typescript"] : ["jsx"],
        jsxRuntime: "automatic",
        production: true,
        filePath: file.path,
      }).code;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      graph.error = { message: `${file.path}: ${message}`, file: file.path, line: lineOf(message) };
      return;
    }
    const later: ArtifactFile[] = [];
    code = rewriteImports(code, (spec) => {
      if (isUrl(spec)) return spec;
      if (isRelative(spec)) {
        const target = resolveFile(files, file.path, spec);
        if (!target) {
          const missing = `${PREFIX}missing/${normal(spec)}`;
          graph.imports[missing] = moduleUrl(missingStub(spec, file.path));
          return missing;
        }
        // A style file's rules go in the page; its module only answers class names.
        later.push(target);
        return keyOf(target);
      }
      if (spec in options.runtime) return spec;
      if (STYLE.test(spec)) {
        graph.bare.add(spec);
        if (options.net) graph.css.push(`@import url("https://esm.sh/${spec}");`);
        const key = `${PREFIX}bare-style/${spec}`;
        graph.imports[key] = moduleUrl("export default {};\n");
        return key;
      }
      graph.bare.add(packageOf(spec));
      if (!graph.imports[spec]) graph.imports[spec] = options.net ? `https://esm.sh/${spec}?external=react,react-dom` : moduleUrl(needsNetworkStub(packageOf(spec)));
      return spec;
    });
    graph.imports[key] = moduleUrl(code);
    for (const next of later) visit(next);
  };
  for (const root of roots) visit(root);
  return graph;
}

/** The import map as an inline script, with "<" escaped so no text in it can close the element. */
const importMap = (imports: Record<string, string>) =>
  `<script type="importmap">${JSON.stringify({ imports }).replace(/</g, "\\u003c")}</script>`;

const BASE_STYLE = "html,body{margin:0}body{font-family:system-ui,-apple-system,'Segoe UI',sans-serif;line-height:1.5;color-scheme:light dark}";

/** A whole page around a body, with the network host for Tailwind only when he allowed it. */
function page(head: string, body: string, net: boolean): string {
  const tailwind = net ? `<script src="${NET_HOSTS[1]}"></script>` : "";
  return `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><style>${BASE_STYLE}</style>${tailwind}${head}</head><body>${body}</body></html>`;
}

/** The outside addresses a page's markup names: scripts, styles and images it would load. */
export function externalIn(html: string): string[] {
  const found = new Set<string>();
  for (const match of html.matchAll(/\b(?:src|href)\s*=\s*["'](https?:\/\/[^"']+)["']/gi)) {
    try {
      found.add(new URL(match[1] ?? "").origin);
    } catch {
      // Not an address.
    }
  }
  return [...found];
}

/** A React entry that mounts itself, rather than exporting a component to mount. */
const mountsItself = (code: string) => /\bcreateRoot\s*\(|\bReactDOM\.render\s*\(|\bhydrateRoot\s*\(/.test(code);

function buildReact(files: ArtifactFile[], entry: ArtifactFile, options: BuildOptions): Built {
  const graph = buildModules(files, [entry], options);
  if (graph.error) return { ok: false, error: graph.error };
  const entryKey = PREFIX + normal(entry.path);
  const mount = mountsItself(entry.code)
    ? `import ${JSON.stringify(entryKey)};`
    : [
        `import * as entry from ${JSON.stringify(entryKey)};`,
        `import { createElement } from "react";`,
        `import { createRoot } from "react-dom/client";`,
        `const App = entry.default ?? Object.values(entry).find((value) => typeof value === "function");`,
        `if (!App) throw new Error(${JSON.stringify(`${entry.path} has no default export to show`)});`,
        `createRoot(document.getElementById("root")).render(createElement(App));`,
      ].join("\n");
  const styles = graph.css.map((css) => `<style>${inStyle(css)}</style>`).join("");
  const html = page(`${styles}${importMap(graph.imports)}`, `<div id="root"></div><script type="module">${inScript(mount)}</script>`, options.net);
  return { ok: true, html, kind: "react", bare: [...graph.bare], external: [] };
}

/**
 * An HTML page with the artifact's other files put inside it: a `<link rel="stylesheet">` or `<script src>` naming one
 * of them is replaced by its text; a module script (or one naming a JSX/TSX file) is built with an import map.
 */
function buildHtml(files: ArtifactFile[], entry: ArtifactFile, options: BuildOptions): Built {
  let html = entry.code;
  const moduleRoots: ArtifactFile[] = [];
  html = html.replace(/<link\b([^>]*?)\bhref\s*=\s*["']([^"']+)["']([^>]*)>/gi, (whole, before: string, href: string, after: string) => {
    if (!/rel\s*=\s*["']?stylesheet/i.test(before + after) || isUrl(href)) return whole;
    const file = resolveFile(files, entry.path, href);
    return file ? `<style>${inStyle(file.code)}</style>` : whole;
  });
  html = html.replace(/<script\b([^>]*?)\bsrc\s*=\s*["']([^"']+)["']([^>]*)>\s*<\/script>/gi, (whole, before: string, src: string, after: string) => {
    if (isUrl(src)) return whole;
    const file = resolveFile(files, entry.path, src);
    if (!file) return whole;
    const isModule = /type\s*=\s*["']?module/i.test(before + after) || /\.(jsx|tsx|ts)$/i.test(file.path) || /^\s*(import|export)\s/m.test(file.code);
    if (!isModule) return `<script>${inScript(file.code)}</script>`;
    moduleRoots.push(file);
    return `<script type="module">import ${JSON.stringify(PREFIX + normal(file.path))};</script>`;
  });
  // Inline module scripts may import the artifact's files too.
  const inline: { spec: string; file: ArtifactFile }[] = [];
  html = html.replace(/<script\b([^>]*\btype\s*=\s*["']?module["']?[^>]*)>([\s\S]*?)<\/script>/gi, (whole, attrs: string, code: string) => {
    if (/\bsrc\s*=/.test(attrs) || !importsOf(code).some(isRelative)) return whole;
    const renamed = rewriteImports(code, (spec) => {
      if (!isRelative(spec)) return spec;
      const file = resolveFile(files, entry.path, spec);
      if (!file) return spec;
      inline.push({ spec, file });
      return PREFIX + normal(file.path);
    });
    return `<script type="module"${attrs.replace(/\btype\s*=\s*["']?module["']?/i, "")}>${renamed}</script>`;
  });
  moduleRoots.push(...inline.map((item) => item.file));
  let bare: string[] = [];
  if (moduleRoots.length) {
    const graph = buildModules(files, moduleRoots, options);
    if (graph.error) return { ok: false, error: graph.error };
    bare = [...graph.bare];
    const head = `${graph.css.map((css) => `<style>${inStyle(css)}</style>`).join("")}${importMap(graph.imports)}`;
    // The import map must come before any module script: put it at the top of the head (or of the page).
    if (/<head[^>]*>/i.test(html)) html = html.replace(/<head[^>]*>/i, (open) => `${open}${head}`);
    else if (/<html[^>]*>/i.test(html)) html = html.replace(/<html[^>]*>/i, (open) => `${open}<head>${head}</head>`);
    else html = head + html;
  }
  if (!/<html[\s>]/i.test(html) && !/<!doctype/i.test(html)) html = page("", html, false);
  return { ok: true, html, kind: "html", bare, external: externalIn(html) };
}

/** The page to send the frame for an artifact, or why it cannot be built. Plain code has no preview. */
export function buildPreview(files: ArtifactFile[], options: BuildOptions): Built {
  const kind = kindOf(files);
  const entry = files[entryOf(files)];
  if (!entry || kind === "code") return { ok: false, error: { message: "This artifact is code only; it has nothing to preview.", file: null, line: null } };
  if (kind === "html") return buildHtml(files, entry, options);
  if (kind === "react") return buildReact(files, entry, options);
  if (kind === "svg") {
    const body = `<div style="min-height:100vh;display:grid;place-items:center">${entry.code}</div>`;
    return { ok: true, html: page("", body, false), kind, bare: [], external: externalIn(entry.code) };
  }
  const body = options.markdown ? options.markdown(entry.code) : `<pre style="white-space:pre-wrap">${escapeHtml(entry.code)}</pre>`;
  const style = "<style>body{max-width:72ch;margin:0 auto;padding:24px;font-family:Georgia,'Source Serif 4',serif}pre{overflow:auto}img{max-width:100%}</style>";
  return { ok: true, html: page(style, body, false), kind, bare: [], external: externalIn(body) };
}
