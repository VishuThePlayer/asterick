import { describe, expect, it } from 'vitest';
import { modelFor, modelRegistry, probeModelRegistry } from '../src/registry.js';

describe('model registry', () => {
  it('routes every AI role to a Groq model, with vision only where screenshots are needed', () => {
    expect(Object.keys(modelRegistry)).toHaveLength(8);
    expect(modelFor('answer_drafting').provider).toBe('groq');
    expect(modelFor('browser_agent').params.vision).toBe(true);
    expect(modelFor('match_score_rubric').params.vision).toBe(false);
  });

  it('probes the free /models list once instead of a paid completion per role', async () => {
    const requests: string[] = [];
    const ids = [...new Set(Object.values(modelRegistry).map(config => config.modelId))].map(id => ({ id }));
    const results = await probeModelRegistry({ GROQ_API_KEY: 'groq-test' }, async (url, init) => {
      requests.push(`${url} ${new Headers(init.headers).get('authorization')}`);
      return { ok: true, status: 200, text: async () => JSON.stringify({ data: ids }) };
    });
    expect(results).toHaveLength(8);
    expect(requests).toEqual(['https://api.groq.com/openai/v1/models Bearer groq-test']);
  });

  it('fails loudly when a configured model is missing', async () => {
    await expect(probeModelRegistry({ GROQ_API_KEY: 'test' }, async () => ({ ok: true, status: 200, text: async () => '{"data":[]}' })))
      .rejects.toThrow('AI model probe failed');
  });
});
