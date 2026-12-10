import { z } from 'zod';

/**
 * The single home for model IDs. Callers ask for a role, never a model string.
 * All roles run on Groq. Models verified against GET /openai/v1/models on 2026-12-01.
 *
 * Budget note: Groq's dev tier allows ~8K tokens/minute per model, so roles are
 * spread across models (each has its own bucket) and kept text-first.
 */
export const AiRoleSchema = z.enum([
  'chat',               // conversational job-search copilot with tools
  'browser_agent',      // drives the browser via the extension; sees screenshots
  'web_research',       // Groq built-in browser_search (paid-ish fallback to free search)
  'jd_normalize',       // structured extraction from job descriptions
  'resume_parse',       // resume text -> structured profile
  'match_score_rubric', // LLM fit scoring of a shortlist
  'answer_drafting',    // application-form answers grounded in the profile
  'cover_letter',
  'memory_summarize',   // compress chat history into MEMORY.md notes
  'adapter_recovery',   // figure out an unknown page layout from a screenshot
]);
export type AiRole = z.infer<typeof AiRoleSchema>;
export const ModelProviderSchema = z.enum(['groq']);
export type ModelProvider = z.infer<typeof ModelProviderSchema>;

export const ModelConfigSchema = z.object({
  provider: ModelProviderSchema,
  modelId: z.string().min(1),
  fallbackModelId: z.string().min(1).optional(),
  params: z.object({
    temperature: z.number().min(0).max(2),
    maxTokens: z.number().int().positive(),
    reasoningEffort: z.enum(['low', 'medium', 'high']).optional(),
    jsonSchema: z.boolean().default(false),
    vision: z.boolean().default(false),
    tools: z.array(z.enum(['browser_search', 'functions'])).default([]),
  }),
});
export type ModelConfig = z.infer<typeof ModelConfigSchema>;

const GPT_OSS_120B = 'openai/gpt-oss-120b';
const GPT_OSS_20B = 'openai/gpt-oss-20b';
const QWEN_VL = 'qwen/qwen3.8-27b'; // preview: vision + tool calling, max 3 images/request

export const modelRegistry = {
  chat: { provider: 'groq', modelId: GPT_OSS_120B, fallbackModelId: GPT_OSS_20B, params: { temperature: 0.3, maxTokens: 2_000, reasoningEffort: 'medium', jsonSchema: false, vision: false, tools: ['functions'] } },
  browser_agent: { provider: 'groq', modelId: QWEN_VL, params: { temperature: 0.1, maxTokens: 1_200, jsonSchema: false, vision: true, tools: ['functions'] } },
  web_research: { provider: 'groq', modelId: GPT_OSS_20B, fallbackModelId: GPT_OSS_120B, params: { temperature: 0.1, maxTokens: 1_500, reasoningEffort: 'low', jsonSchema: false, vision: false, tools: ['browser_search'] } },
  jd_normalize: { provider: 'groq', modelId: GPT_OSS_20B, params: { temperature: 0, maxTokens: 1_200, reasoningEffort: 'low', jsonSchema: true, vision: false, tools: [] } },
  resume_parse: { provider: 'groq', modelId: GPT_OSS_120B, fallbackModelId: GPT_OSS_20B, params: { temperature: 0, maxTokens: 3_000, reasoningEffort: 'low', jsonSchema: true, vision: false, tools: [] } },
  match_score_rubric: { provider: 'groq', modelId: GPT_OSS_20B, params: { temperature: 0, maxTokens: 1_500, reasoningEffort: 'low', jsonSchema: true, vision: false, tools: [] } },
  answer_drafting: { provider: 'groq', modelId: GPT_OSS_120B, params: { temperature: 0.2, maxTokens: 900, reasoningEffort: 'low', jsonSchema: true, vision: false, tools: [] } },
  cover_letter: { provider: 'groq', modelId: GPT_OSS_120B, params: { temperature: 0.3, maxTokens: 900, reasoningEffort: 'medium', jsonSchema: false, vision: false, tools: [] } },
  memory_summarize: { provider: 'groq', modelId: GPT_OSS_20B, params: { temperature: 0, maxTokens: 800, reasoningEffort: 'low', jsonSchema: false, vision: false, tools: [] } },
  adapter_recovery: { provider: 'groq', modelId: QWEN_VL, params: { temperature: 0, maxTokens: 1_000, jsonSchema: false, vision: true, tools: ['functions'] } },
} as const satisfies Record<AiRole, ModelConfig>;

export function modelFor(role: AiRole): ModelConfig { return modelRegistry[role]; }

export type ProbeFetch = (input: string, init: RequestInit) => Promise<Pick<Response, 'ok' | 'status' | 'text'>>;
export type ProbeResult = { role: AiRole; provider: ModelProvider; modelId: string; ok: boolean; detail: string };

/**
 * Check that every configured model exists — via the free models list, not a paid
 * completion per role (that would burn the 8K TPM budget at every boot).
 */
export async function probeModelRegistry(environment: Record<string, string | undefined>, request: ProbeFetch = fetch): Promise<ProbeResult[]> {
  const key = environment.GROQ_API_KEY;
  if (!key) throw new Error('GROQ_API_KEY is required to probe the groq registry.');
  const response = await request('https://api.groq.com/openai/v1/models', { headers: { Authorization: `Bearer ${key}` } });
  const body = await response.text();
  if (!response.ok) throw new Error(`AI model probe failed: models list HTTP ${response.status}: ${body.slice(0, 300)}`);
  let available = new Set<string>();
  try { available = new Set((JSON.parse(body) as { data?: Array<{ id: string }> }).data?.map(model => model.id) ?? []); } catch { /* fall through */ }
  const results = (Object.keys(modelRegistry) as AiRole[]).map(role => {
    const config = modelFor(role);
    const ok = available.has(config.modelId);
    return { role, provider: config.provider, modelId: config.modelId, ok, detail: ok ? 'available' : 'not in /models list' };
  });
  const failures = results.filter(result => !result.ok);
  if (failures.length) throw new Error('AI model probe failed: ' + failures.map(result => `${result.role} (${result.modelId})`).join('; '));
  return results;
}
