// Writes Comma's argument lists (KNOWN and COMMON in lib/message-box.ts) as JSON, for callers in other languages:
//   node scripts/known-args.mjs [relay-dir]   -> comma/known-args.json and <relay-dir>/src/comma_known_args.json
// relay-dir defaults to the Relay checkout beside this repo (C:\coding\relay). Relay's contract test reads its copy;
// comma's tests fail while either copy is stale, so run this after changing the lists.
import { existsSync, readFileSync } from 'node:fs';
import { writeFile } from 'node:fs/promises';
import { registerHooks } from 'node:module';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

// The lib imports its neighbours without an extension, as the bundler allows, and uses TypeScript that needs a
// transform (parameter properties), not only stripping.
registerHooks({
  resolve(specifier, context, next) {
    try { return next(specifier, context); } catch (error) {
      if (/^\.\.?\//.test(specifier) && !/\.\w+$/.test(specifier)) return next(`${specifier}.ts`, context);
      throw error;
    }
  },
  load(url, context, next) {
    if (!url.endsWith('.ts')) return next(url, context);
    const options = { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022, verbatimModuleSyntax: false };
    const source = ts.transpileModule(readFileSync(fileURLToPath(url), 'utf8'), { compilerOptions: options }).outputText;
    return { format: 'module', source, shortCircuit: true };
  },
});
const { knownArgsJson } = await import('../lib/message-box.ts');
const text = knownArgsJson();
const own = fileURLToPath(new URL('../known-args.json', import.meta.url));
await writeFile(own, text);
console.log(`wrote ${own}`);
const relay = process.argv[2] ?? fileURLToPath(new URL('../../../relay', import.meta.url));
if (existsSync(`${relay}/src`)) {
  await writeFile(`${relay}/src/comma_known_args.json`, text);
  console.log(`wrote ${relay}/src/comma_known_args.json`);
} else console.log(`no Relay checkout at ${relay}: only comma/known-args.json was written`);
