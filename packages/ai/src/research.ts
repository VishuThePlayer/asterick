import type { RoleLlm } from './router.js';
import { modelFor } from './registry.js';

/**
 * Last-resort web research with Groq's built-in browser_search (it costs tokens and,
 * in testing, sometimes fabricates URLs). We only harvest URLs from its answer and
 * executed_tools output; the caller must verify each one against an ATS API.
 */
export async function groqBrowserSearch(llm: RoleLlm, question: string): Promise<{ answer: string; urls: string[] }> {
  const config = modelFor('web_research');
  const response = await llm.chat({
    max_completion_tokens: config.params.maxTokens,
    reasoning_effort: 'low',
    tool_choice: 'required',
    tools: [{ type: 'browser_search' }],
    messages: [{ role: 'user', content: `${question}\nOnly list URLs you actually saw in search results. Include the current year in queries.` }],
  });
  const message = response.choices[0]?.message;
  const answer = message?.content ?? '';
  const raw = `${answer}\n${JSON.stringify(message?.executed_tools ?? [])}`;
  const urls = [...new Set((raw.match(/https?:\/\/[^\s"'<>\\)\]]+/g) ?? [])
    .map(url => url.replace(/[.,;:]+$/, ''))
    .filter(url => !/x{4,}|example\.com|exa\.ai\/search/i.test(url)))];
  return { answer, urls };
}
