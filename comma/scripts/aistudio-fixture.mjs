// Saves the AI Studio tab Comma works in as a test fixture, personal parts blanked (the phase-0 probes):
//   node scripts/aistudio-fixture.mjs <name> [url] [open]   -> lib/fixtures/aistudio-<name>.html
// `url` is an aistudio.google.com page to open first; `open` one opener of the selector table (more-actions, thinking,
// model-picker, tools-menu, turn-menu, export-menu, system) pressed to show its menu, then Escape.
// Needs the jobs API (127.0.0.1:8787) and Comma connected. It reads the page only; nothing is typed, run or saved.
import { writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

const [name = '', url = '', open = ''] = process.argv.slice(2).map(arg => arg.trim());
if (!/^[a-z0-9-]{1,40}$/.test(name)) { console.error('usage: node scripts/aistudio-fixture.mjs <name> [url] [open] (name: lowercase letters, digits, dashes)'); process.exit(2); }
const args = { ...(url ? { url } : {}), ...(open ? { open } : {}) };
const response = await fetch('http://127.0.0.1:8787/v1/comma/call', { method: 'POST', headers: { 'content-type': 'application/json', 'x-asterick': '1' }, body: JSON.stringify({ tool: 'aistudio_snapshot', client: 'aistudio-probe', args }) });
const reply = await response.json();
if (!reply.ok) { console.error(`not saved: ${reply.error?.message ?? JSON.stringify(reply)}`); process.exit(1); }
const path = fileURLToPath(new URL(`../lib/fixtures/aistudio-${name}.html`, import.meta.url));
await writeFile(path, `${reply.result.html}\n`);
console.log(`saved ${path}${reply.result.paths?.length ? ` (${reply.result.paths.join(', ')})` : ''}`);
