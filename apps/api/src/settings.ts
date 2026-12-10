import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { LlmSettingsSchema, settingsFromEnv, type LlmSettings } from '@applyer/ai';
import { z } from 'zod';

export const AppSettingsSchema = z.object({
  llm: LlmSettingsSchema.default(LlmSettingsSchema.parse({})),
  search: z.object({
    searxngUrl: z.string().default(''),
    braveApiKey: z.string().default(''),
    /** Allow Groq's paid browser_search as a last resort when free engines find nothing. */
    allowGroqBrowserSearch: z.boolean().default(false),
  }).default({ searxngUrl: '', braveApiKey: '', allowGroqBrowserSearch: false }),
  /** Job-alert mailbox (LinkedIn/Naukri/Indeed alerts). The password lives in the vault, not here. */
  email: z.object({
    enabled: z.boolean().default(false),
    host: z.string().default('imap.gmail.com'),
    port: z.number().int().default(993),
    user: z.string().default(''),
    sinceDays: z.number().int().min(1).max(30).default(3),
  }).default({ enabled: false, host: 'imap.gmail.com', port: 993, user: '', sinceDays: 3 }),
  agent: z.object({
    mode: z.enum(['ASSISTED', 'SUPERVISED', 'AUTONOMOUS']).default('SUPERVISED'),
    maxSteps: z.number().int().min(5).max(80).default(40),
    /** How many browser-agent runs may work at the same time, each in its own tab. */
    parallelRuns: z.number().int().min(1).max(4).default(2),
  }).default({ mode: 'SUPERVISED', maxSteps: 40, parallelRuns: 2 }),
});
export type AppSettings = z.infer<typeof AppSettingsSchema>;

const mask = (value: string) => value ? `${value.slice(0, 4)}…${value.slice(-4)}` : '';

export class SettingsStore {
  private cache: AppSettings | null = null;
  constructor(private readonly dir: string, private readonly env: Record<string, string | undefined>) {}
  private file() { return join(this.dir, 'settings.json'); }

  async get(): Promise<AppSettings> {
    if (this.cache) return this.cache;
    try { this.cache = AppSettingsSchema.parse(JSON.parse(await readFile(this.file(), 'utf8'))); }
    catch {
      this.cache = AppSettingsSchema.parse({
        llm: settingsFromEnv(this.env),
        search: { searxngUrl: this.env.SEARXNG_URL ?? '', braveApiKey: this.env.BRAVE_API_KEY ?? '' },
      });
    }
    // .env key wins if the settings file has none (keeps the key out of settings.json by default).
    if (!this.cache.llm.groq.apiKey && this.env.GROQ_API_KEY) this.cache.llm.groq.apiKey = this.env.GROQ_API_KEY;
    return this.cache;
  }

  /** Masked copy for the UI — keys never leave the server in full. */
  async publicView(): Promise<AppSettings & { secretsMasked: true }> {
    const settings = structuredClone(await this.get());
    settings.llm.groq.apiKey = mask(settings.llm.groq.apiKey);
    settings.llm.local.apiKey = mask(settings.llm.local.apiKey);
    settings.search.braveApiKey = mask(settings.search.braveApiKey);
    return { ...settings, secretsMasked: true };
  }

  async update(patch: unknown): Promise<AppSettings> {
    const current = await this.get();
    const next = structuredClone(current) as AppSettings;
    const p = (patch ?? {}) as Partial<AppSettings> & { llm?: Partial<AppSettings['llm']>; search?: Partial<AppSettings['search']>; agent?: Partial<AppSettings['agent']> };
    if (p.llm?.mode) next.llm.mode = p.llm.mode;
    if (p.llm?.groq) Object.assign(next.llm.groq, p.llm.groq);
    if (p.llm?.local) Object.assign(next.llm.local, p.llm.local);
    if (p.llm?.routing) next.llm.routing = { ...next.llm.routing, ...p.llm.routing };
    if (p.search) Object.assign(next.search, p.search);
    if (p.agent) Object.assign(next.agent, p.agent);
    if ((p as { email?: Partial<AppSettings['email']> }).email) Object.assign(next.email, (p as { email: Partial<AppSettings['email']> }).email);
    // A masked value coming back from the UI means "unchanged".
    if (next.llm.groq.apiKey.includes('…')) next.llm.groq.apiKey = current.llm.groq.apiKey;
    if (next.llm.local.apiKey.includes('…')) next.llm.local.apiKey = current.llm.local.apiKey;
    if (next.search.braveApiKey.includes('…')) next.search.braveApiKey = current.search.braveApiKey;
    const parsed = AppSettingsSchema.parse(JSON.parse(JSON.stringify(next, (key, value) => (key === '__proto__' || key === 'constructor' ? undefined : value))));
    // A key that came from .env stays in .env: don't copy it into settings.json.
    const toDisk = structuredClone(parsed);
    if (this.env.GROQ_API_KEY && toDisk.llm.groq.apiKey === this.env.GROQ_API_KEY) toDisk.llm.groq.apiKey = '';
    await mkdir(this.dir, { recursive: true });
    await writeFile(this.file(), JSON.stringify(toDisk, null, 2), { encoding: 'utf8', mode: 0o600 });
    this.cache = parsed;
    return parsed;
  }

  /**
   * LLM settings as they should be used right now. In Docker the local model lives on the host,
   * so LOCAL_LLM_BASE_URL replaces the saved address for this process only (never written to disk).
   */
  llm(): Promise<LlmSettings> {
    return this.get().then(settings => this.env.LOCAL_LLM_BASE_URL
      ? { ...settings.llm, local: { ...settings.llm.local, baseUrl: this.env.LOCAL_LLM_BASE_URL } }
      : settings.llm);
  }
  /** Where web search goes. In Docker, SEARXNG_INTERNAL_URL points at the searxng container. */
  searxngUrl(): Promise<string> { return this.get().then(settings => this.env.SEARXNG_INTERNAL_URL ?? settings.search.searxngUrl); }
}
