// Run with `node --test ui/tests/` (Node strips the types).
import assert from "node:assert/strict";
import { test } from "node:test";

import { kindOf, previewable } from "../src/chat/parts/artifact.ts";
import { buildPreview, NET_HOSTS, needsNetworkStub, resolveFile } from "../src/chat/parts/artifactBuild.ts";
import { frameMessage, frameSrc, stalled } from "../src/chat/parts/previewProtocol.ts";

const RUNTIME = { "@asterick/runtime": "export const React = {};", react: 'import { React } from "@asterick/runtime"; export default React;', "react-dom/client": "export const createRoot = () => ({ render() {} });", "react/jsx-runtime": "export const jsx = () => null;" };
const decode = (url: string) => decodeURIComponent(url.slice(url.indexOf(",") + 1));
const mapOf = (html: string) => (JSON.parse(/<script type="importmap">(.*?)<\/script>/.exec(html)?.[1] ?? "{}") as { imports: Record<string, string> }).imports;

const twoTsx = [
  { path: "src/App.tsx", language: "tsx", code: 'import { useState } from "react";\nimport Counter from "./Counter";\nexport default function App() {\n  const [n, setN] = useState<number>(0);\n  return <Counter value={n} onAdd={() => setN(n + 1)} />;\n}' },
  { path: "src/Counter.tsx", language: "tsx", code: "type Props = { value: number; onAdd: () => void };\nexport default function Counter({ value, onAdd }: Props) {\n  return <button onClick={onAdd}>{value}</button>;\n}" },
];

test("two TSX files become an import map of data: modules with no network host in it", () => {
  const built = buildPreview(twoTsx, { net: false, runtime: RUNTIME });
  assert.ok(built.ok);
  assert.equal(built.kind, "react");
  const imports = mapOf(built.html);
  assert.ok(imports["@artifact/src/App.tsx"]?.startsWith("data:text/javascript"));
  assert.ok(imports["@artifact/src/Counter.tsx"]?.startsWith("data:text/javascript"));
  for (const url of Object.values(imports)) assert.ok(url.startsWith("data:"), url.slice(0, 40));
  for (const host of NET_HOSTS) assert.ok(!built.html.includes(host), host);
  const app = decode(imports["@artifact/src/App.tsx"] ?? "");
  assert.match(app, /from "@artifact\/src\/Counter\.tsx"/);
  assert.match(app, /react\/jsx-runtime/);
  assert.doesNotMatch(app, /<number>/, "types are stripped");
  assert.match(built.html, /createRoot\(document\.getElementById\("root"\)\)/);
});

test("a bare import resolves to the needs-the-network stub, or to esm.sh once allowed", () => {
  const files = [{ path: "App.jsx", language: "jsx", code: 'import confetti from "canvas-confetti";\nexport default function App() { confetti(); return <p>hi</p>; }' }];
  const off = buildPreview(files, { net: false, runtime: RUNTIME });
  assert.ok(off.ok);
  assert.deepEqual(off.bare, ["canvas-confetti"]);
  assert.equal(decode(mapOf(off.html)["canvas-confetti"] ?? ""), needsNetworkStub("canvas-confetti"));
  assert.match(needsNetworkStub("x"), /'x' needs the network; allow it for this preview/);
  const on = buildPreview(files, { net: true, runtime: RUNTIME });
  assert.ok(on.ok);
  assert.equal(mapOf(on.html)["canvas-confetti"], "https://esm.sh/canvas-confetti?external=react,react-dom");
  assert.ok(on.html.includes("https://cdn.tailwindcss.com"));
});

test("a syntax error is reported with its file and line, not thrown", () => {
  const built = buildPreview([{ path: "App.jsx", language: "jsx", code: "export default function App() {\n  return <div>;\n}" }], { net: false, runtime: RUNTIME });
  assert.equal(built.ok, false);
  assert.ok(!built.ok && built.error.file === "App.jsx" && built.error.line !== null);
});

test("an HTML page gets its other files inlined; a missing import names itself", () => {
  const files = [
    { path: "index.html", language: "html", code: '<!doctype html><html><head><link rel="stylesheet" href="styles.css"></head><body><script src="app.js"></script></body></html>' },
    { path: "styles.css", language: "css", code: "body { color: red }" },
    { path: "app.js", language: "js", code: "document.body.append('</script>');" },
  ];
  const built = buildPreview(files, { net: false, runtime: RUNTIME });
  assert.ok(built.ok && built.kind === "html");
  assert.match(built.html, /<style>body \{ color: red \}<\/style>/);
  assert.match(built.html, /<script>document\.body\.append\('<\\\/script>'\);<\/script>/);
  const missing = buildPreview([{ path: "App.jsx", language: "jsx", code: 'import x from "./nope";\nexport default () => <p>{x}</p>;' }], { net: false, runtime: RUNTIME });
  assert.ok(missing.ok);
  assert.match(decode(mapOf(missing.html)["@artifact/missing/nope"] ?? ""), /not one of this artifact's files/);
  assert.equal(resolveFile(twoTsx, "src/App.tsx", "./Counter")?.path, "src/Counter.tsx");
});

test("only pages, components, pictures and documents have a preview", () => {
  assert.equal(kindOf([{ path: "main.py", language: "python", code: "print(1)" }]), "code");
  assert.equal(previewable("code"), false);
  assert.equal(kindOf([{ path: "logo.svg", language: "svg", code: "<svg></svg>" }]), "svg");
  assert.equal(kindOf([{ path: "README.md", language: "md", code: "# hi" }]), "markdown");
  assert.equal(kindOf(twoTsx), "react");
});

test("a message from a window that is not the frame is ignored; fields are clipped text", () => {
  const frame = {};
  assert.equal(frameMessage({ source: {}, data: { type: "ready" } }, frame), null);
  assert.equal(frameMessage({ source: frame, data: { type: "render", html: "<b>" } }, frame), null);
  assert.equal(frameMessage({ source: frame, data: "ready" }, frame), null);
  assert.deepEqual(frameMessage({ source: frame, data: { type: "error", message: { toString: () => "<img onerror>" }, line: 3 } }, frame), { type: "error", message: "<img onerror>", line: 3 });
  const long = frameMessage({ source: frame, data: { type: "console", level: "evil", text: "x".repeat(5000) } }, frame);
  assert.ok(long?.type === "console" && long.level === "log" && long.text.length <= 2001);
  assert.equal(frameSrc(false), "/artifact-frame");
  assert.equal(frameSrc(true), "/artifact-frame?net=1");
  assert.equal(stalled(0, 9_999), false);
  assert.equal(stalled(0, 10_000), true);
});
