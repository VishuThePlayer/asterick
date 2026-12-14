// Builds the React the artifact preview sends into its sandbox, from this app's own node_modules:
// one bundle (runtime.js) holding React, ReactDOM and the JSX runtime, and a small module per
// specifier ("react", "react-dom/client", ...) that re-exports its part by name. The preview turns
// each into a data: URL in the frame's import map, so a preview never needs the network for React.
// Run with `node scripts/build-artifact-runtime.mjs` from ui/; the output is committed.
import { createRequire } from "node:module";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { rolldown } from "rolldown";

const here = dirname(fileURLToPath(import.meta.url));
const out = join(here, "..", "public", "artifact-runtime");
const require = createRequire(import.meta.url);
process.env.NODE_ENV = "production";

/** Each specifier the preview maps, the namespace in the bundle, and the package it comes from. */
const PARTS = [
  ["react", "React", "react"],
  ["react-dom", "ReactDOM", "react-dom"],
  ["react-dom/client", "Client", "react-dom/client"],
  ["react/jsx-runtime", "JSX", "react/jsx-runtime"],
  ["react/jsx-dev-runtime", "JSXDev", "react/jsx-dev-runtime"],
];

const ENTRY = "\0artifact-runtime";
const source = [
  ...PARTS.map(([, name, from]) => `import * as ${name} from ${JSON.stringify(from)};`),
  `export { ${PARTS.map(([, name]) => name).join(", ")} };`,
].join("\n");

const bundle = await rolldown({
  input: ENTRY,
  platform: "browser",
  transform: { define: { "process.env.NODE_ENV": JSON.stringify("production") } },
  plugins: [{ name: "entry", resolveId: (id) => (id === ENTRY ? id : null), load: (id) => (id === ENTRY ? source : null) }],
});
const { output } = await bundle.generate({ format: "esm", minify: true });
await bundle.close();
mkdirSync(out, { recursive: true });
writeFileSync(join(out, "runtime.js"), output[0].code);

const IDENT = /^[A-Za-z_$][\w$]*$/;
const files = { "runtime.js": "@asterick/runtime" };
for (const [specifier, name, from] of PARTS) {
  const keys = Object.keys(require(from)).filter((key) => IDENT.test(key) && key !== "default");
  const file = `${specifier.replaceAll("/", "-")}.js`;
  const lines = [
    `import { ${name} as part } from "@asterick/runtime";`,
    "const all = part.default ?? part;",
    "export default all;",
    ...(keys.length ? [`export const { ${keys.join(", ")} } = all;`] : []),
  ];
  writeFileSync(join(out, file), lines.join("\n") + "\n");
  files[file] = specifier;
}
writeFileSync(join(out, "manifest.json"), JSON.stringify(files, null, 2) + "\n");
console.log(`artifact runtime: ${Object.keys(files).length} files in ${out}`);
