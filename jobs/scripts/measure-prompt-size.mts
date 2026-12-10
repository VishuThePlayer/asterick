/**
 * Prints how many characters (and estimated tokens) the agent prompts and tool schemas cost per request.
 * Builds them exactly like the app: browserAgentSystemPrompt + browserTools, chatSystemPrompt + coreChatTools + Services.chatTools.
 * Uses a dummy profile, empty memory and the real skills folder. Makes no network calls.
 *
 * Usage: tsx scripts/measure-prompt-size.mts
 */
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { MemoryStore, SkillLibrary, browserAgentSystemPrompt, browserTools, chatSystemPrompt, coreChatTools, selectBrowserTools, toFunctionTools } from '../packages/ai/src/index.ts';
import { Services } from '../apps/api/src/services.ts';

const CHARS_PER_TOKEN = 3.6;
const profile = {
  fullName: 'Ada Example', email: 'ada@example.com', phone: '+91 9000000000', location: 'Bengaluru', headline: 'Backend engineer',
  summary: '', yearsExperience: 4, skills: ['TypeScript', 'Node.js', 'PostgreSQL', 'AWS', 'React', 'Docker'], links: ['https://linkedin.com/in/ada'],
  experience: [{ company: 'Acme', title: 'Engineer', start: '2021', end: 'now', bullets: [] }],
  education: [{ school: 'IIT', degree: 'B.Tech', end: '2020' }],
  answers: { notice_period: '30 days', work_authorization: 'Yes', expected_ctc: 'Negotiable' }, targetRoles: [],
};
const skills = new SkillLibrary(join(import.meta.dirname, '..', 'skills'));
const memory = new MemoryStore(await mkdtemp(join(tmpdir(), 'applyer-measure-')));
const bridge = async () => ({ text: '' });

const sampleGoal = 'Apply to https://jobs.lever.co/acme/123 using my profile.';
const browserSystem = await browserAgentSystemPrompt({ profile, memory: '', mode: 'SUPERVISED', skills, goal: sampleGoal });
const allBrowserTools = browserTools({ bridge, skills, mode: 'SUPERVISED', profile });
const activeBrowserTools = selectBrowserTools([{ role: 'user', content: sampleGoal }], allBrowserTools);
const browserSchemas = JSON.stringify(toFunctionTools(activeBrowserTools));
const chatSystem = await chatSystemPrompt({ chatId: 'measure', memory, skills, profile });
// Services only needs real collaborators when a tool runs; building the schemas touches none of them.
const services = new Services({} as never, {} as never, {} as never, {} as never, {} as never, () => undefined);
const chatTools = [...coreChatTools({ chatId: 'measure', memory, skills }), ...(services as unknown as { chatTools(run: unknown): never[] }).chatTools({})];
const chatSchemas = JSON.stringify(toFunctionTools(chatTools));

const rows: Array<[string, string]> = [
  ['browser-agent system prompt', browserSystem], [`browser-agent tool schemas (${activeBrowserTools.length}/${allBrowserTools.length})`, browserSchemas],
  ['chat system prompt', chatSystem], [`chat tool schemas (${chatTools.length} tools)`, chatSchemas],
];
const tokens = (chars: number) => Math.round(chars / CHARS_PER_TOKEN);
for (const [name, text] of rows) console.log(`${name.padEnd(36)} ${String(text.length).padStart(6)} chars  ~${String(tokens(text.length)).padStart(5)} tokens`);
const browserTotal = browserSystem.length + browserSchemas.length;
const chatTotal = chatSystem.length + chatSchemas.length;
console.log(`${'browser agent total'.padEnd(36)} ${String(browserTotal).padStart(6)} chars  ~${String(tokens(browserTotal)).padStart(5)} tokens`);
console.log(`${'chat total'.padEnd(36)} ${String(chatTotal).padStart(6)} chars  ~${String(tokens(chatTotal)).padStart(5)} tokens`);
