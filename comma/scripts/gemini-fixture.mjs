// Saves the Gemini tab Comma works in as a test fixture, personal parts blanked:
//   node scripts/gemini-fixture.mjs <name>     -> lib/fixtures/gemini-<name>.html
// Needs the jobs API (127.0.0.1:8787) and Comma connected. It reads the page only; nothing is typed or sent.
// Then: add a failing test that loads the fixture, and extend the candidate list in lib/gemini-selectors.ts.
import { writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

const name = (process.argv[2] ?? '').trim();
if (!/^[a-z0-9-]{1,40}$/.test(name)) { console.error('usage: node scripts/gemini-fixture.mjs <name> (lowercase letters, digits, dashes)'); process.exit(2); }
const response = await fetch('http://127.0.0.1:8787/v1/comma/call', { method: 'POST', headers: { 'content-type': 'application/json', 'x-asterick': '1' }, body: JSON.stringify({ tool: 'gemini_snapshot', client: 'asterick', args: {} }) });
const reply = await response.json();
if (!reply.ok) { console.error(`not saved: ${reply.error?.message ?? JSON.stringify(reply)}`); process.exit(1); }
const path = fileURLToPath(new URL(`../lib/fixtures/gemini-${name}.html`, import.meta.url));
await writeFile(path, `${reply.result.html}\n`);
console.log(`saved ${path}`);
