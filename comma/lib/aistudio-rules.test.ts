import { describe, expect, it } from 'vitest';
import {
  aiUrl, aistudioArgsRefusal, appIdOf, isAiStudioUrl, mapThinking, modelLabelParts, newChatUrl, promptIdOf, urlKind,
} from './aistudio-rules';
import { KNOWN } from './message-box';

const APP = '0f8c2d4e-1a2b-4c3d-9e8f-123456789abc';

describe('aistudio urls', () => {
  it('builds pages and new chats by model id', () => {
    expect(aiUrl(1, '/library')).toBe('https://aistudio.google.com/u/1/library');
    expect(newChatUrl(1, 'gemini-4-neon')).toBe('https://aistudio.google.com/u/1/prompts/new_chat?model=gemini-4-neon');
  });
  it('knows AI Studio, prompts and apps', () => {
    expect(isAiStudioUrl('https://aistudio.google.com/u/1/prompts/new_chat')).toBe(true);
    expect(isAiStudioUrl('https://gemini.google.com/u/1/app')).toBe(false);
    expect(isAiStudioUrl('http://aistudio.google.com/')).toBe(false);
    expect(isAiStudioUrl('not a url')).toBe(false);
    expect(promptIdOf('https://aistudio.google.com/u/1/prompts/1AbCdEfGh_ij-KL')).toBe('1AbCdEfGh_ij-KL');
    expect(promptIdOf('https://aistudio.google.com/u/1/prompts/new_chat?model=x')).toBe('');
    expect(appIdOf(`https://aistudio.google.com/u/1/apps/${APP}`)).toBe(APP);
    expect(appIdOf('https://aistudio.google.com/u/1/apps')).toBe('');
    expect(urlKind('https://aistudio.google.com/u/1/prompts/new_chat?model=gemini-4-neon')).toBe('new-chat');
    expect(urlKind('https://aistudio.google.com/u/1/prompts/1AbCdEfGh')).toBe('prompt');
    expect(urlKind(`https://aistudio.google.com/u/1/apps/${APP}`)).toBe('app');
    expect(urlKind('https://aistudio.google.com/u/1/apps')).toBe('apps');
    expect(urlKind('https://aistudio.google.com/u/1/library')).toBe('library');
    expect(urlKind('https://accounts.google.com/v3/signin')).toBe('login');
    expect(urlKind('https://www.primevideo.com/')).toBe('off-site');
  });
  it('reads the label and the id back from the model button', () => {
    expect(modelLabelParts('Gemini 4 Neon gemini-4-neon Frontier-level reasoning')).toEqual({ label: 'Gemini 4 Neon', id: 'gemini-4-neon' });
    expect(modelLabelParts('Gemini 3.5 Flash Lite gemini-3.5-flash-lite Our fastest')).toEqual({ label: 'Gemini 3.5 Flash Lite', id: 'gemini-3.5-flash-lite' });
    expect(modelLabelParts('Gemini 4 Neon')).toEqual({ label: 'Gemini 4 Neon', id: '' });
  });
});

describe('aistudio arguments', () => {
  it('takes what Asterick and Relay send', () => {
    expect(aistudioArgsRefusal('aistudio_chat', { prompt: 'hi', system: 'Be brief.', model: 'gemini-4-neon', thinking: 'off', mode: 'text', search: false, schema: { type: 'object' }, keep_chat: false, request_id: 'ast-1', deadline_ms: 120_000, priority: 'user', partials: 'suffix' })).toBeNull();
    expect(aistudioArgsRefusal('aistudio_chat', { prompt: 'a fox', mode: 'image', model: 'gemini-nano-banana-3', aspect_ratio: '16:9', resolution: '2K', background: 'transparent' })).toBeNull();
    expect(aistudioArgsRefusal('aistudio_health', {})).toBeNull();
    expect(aistudioArgsRefusal('aistudio_models', { refresh: true, user: 1 })).toBeNull();
    expect(aistudioArgsRefusal('aistudio_snapshot', { url: 'https://aistudio.google.com/u/1/library', open: 'more-actions' })).toBeNull();
    expect(aistudioArgsRefusal('aistudio_build', { prompt: 'a todo app', app_id: APP })).toBeNull();
    expect(aistudioArgsRefusal('aistudio_build_status', { app_id: APP })).toBeNull();
    expect(aistudioArgsRefusal('aistudio_export', { app_id: APP, request_id: 'ex-1' })).toBeNull();
    expect(aistudioArgsRefusal('aistudio_status', {})).toBeNull();
    expect(aistudioArgsRefusal('aistudio_reset', {})).toBeNull();
  });
  it('refuses values outside the fixed sets', () => {
    expect(aistudioArgsRefusal('aistudio_chat', {})).toBe('prompt is required.');
    expect(aistudioArgsRefusal('aistudio_chat', { prompt: 'x'.repeat(60_001) })).toMatch(/longer than 60000/);
    expect(aistudioArgsRefusal('aistudio_chat', { prompt: 'hi', thinking: 'minimal' })).toMatch(/^thinking must be one of off, low, medium, high/);
    expect(aistudioArgsRefusal('aistudio_chat', { prompt: 'hi', mode: 'video' })).toMatch(/^mode/);
    expect(aistudioArgsRefusal('aistudio_chat', { prompt: 'hi', resolution: '4K' })).toMatch(/^resolution/);
    expect(aistudioArgsRefusal('aistudio_chat', { prompt: 'hi', background: 'clear' })).toMatch(/^background/);
    expect(aistudioArgsRefusal('aistudio_chat', { prompt: 'hi', model: 'Gemini 4 Neon' })).toMatch(/^model/);
    expect(aistudioArgsRefusal('aistudio_chat', { prompt: 'hi', model: '../x' })).toMatch(/^model/);
    expect(aistudioArgsRefusal('aistudio_chat', { prompt: 'hi', deadline_ms: 5_000 })).toMatch(/^deadline_ms/);
    expect(aistudioArgsRefusal('aistudio_chat', { prompt: 'hi', schema: [1] })).toMatch(/^schema/);
    expect(aistudioArgsRefusal('aistudio_chat', { prompt: 'hi', images: [3] })).toMatch(/^images/);
    expect(aistudioArgsRefusal('aistudio_chat', { prompt: 'hi', priority: 'urgent' })).toMatch(/^priority/);
    expect(aistudioArgsRefusal('aistudio_cancel', {})).toBe('request_id is required.');
    expect(aistudioArgsRefusal('aistudio_forget', {})).toMatch(/^chat_id is required/);
    expect(aistudioArgsRefusal('aistudio_models', { refresh: 'yes' })).toMatch(/^refresh/);
    expect(aistudioArgsRefusal('aistudio_health', { user: 12 })).toMatch(/^user/);
    expect(aistudioArgsRefusal('aistudio_snapshot', { url: 'https://gemini.google.com/u/1/app' })).toMatch(/^url/);
    expect(aistudioArgsRefusal('aistudio_snapshot', { open: 'Share prompt' })).toMatch(/^open/);
    expect(aistudioArgsRefusal('aistudio_build', { prompt: 'x', app_id: 'not-a-uuid' })).toMatch(/^app_id/);
    expect(aistudioArgsRefusal('aistudio_build_status', {})).toMatch(/^app_id is required/);
  });
  it('every aistudio tool of the plan is in KNOWN', () => {
    expect(Object.keys(KNOWN).filter(tool => tool.startsWith('aistudio_')).sort()).toEqual(['aistudio_build', 'aistudio_build_status', 'aistudio_cancel', 'aistudio_chat', 'aistudio_export', 'aistudio_forget', 'aistudio_health', 'aistudio_models', 'aistudio_reset', 'aistudio_snapshot', 'aistudio_status']);
  });
});

describe('the thinking map (plan 2.2)', () => {
  const ALL = ['Minimal', 'Low', 'Medium', 'High'];
  it('applies each level as asked when the page offers it; off is Minimal, and noted', () => {
    expect(mapThinking('low', ALL)).toEqual({ apply: { kind: 'level', level: 'Low' }, applied: 'low', noted: '' });
    expect(mapThinking('medium', ALL).apply).toEqual({ kind: 'level', level: 'Medium' });
    expect(mapThinking('high', ALL).noted).toBe('');
    expect(mapThinking('off', ALL)).toEqual({ apply: { kind: 'level', level: 'Minimal' }, applied: 'minimal', noted: 'thinking:off->minimal' });
  });
  it('a level not offered goes to the next one up, else the next one down; off always goes down', () => {
    expect(mapThinking('low', ['Minimal', 'Medium', 'High']).apply).toEqual({ kind: 'level', level: 'Medium' });
    expect(mapThinking('low', ['Minimal', 'Medium', 'High']).noted).toBe('thinking:low->medium');
    expect(mapThinking('high', ['Minimal', 'Low', 'Medium']).apply).toEqual({ kind: 'level', level: 'Medium' });
    expect(mapThinking('medium', ['Low', 'High']).apply).toEqual({ kind: 'level', level: 'High' });
    expect(mapThinking('off', ['Low', 'High']).apply).toEqual({ kind: 'level', level: 'Low' });
    expect(mapThinking('off', ['High']).apply).toEqual({ kind: 'level', level: 'High' });
  });
  it('reads the live labels without case, and says when there is no level at all', () => {
    expect(mapThinking('medium', ['high', ' MEDIUM ', 'low']).apply).toEqual({ kind: 'level', level: 'MEDIUM' });
    expect(mapThinking('high', [])).toEqual({ apply: { kind: 'none' }, applied: '', noted: 'thinking:absent' });
    expect(mapThinking('high', ['Auto']).noted).toBe('thinking:absent');
  });
  it('reads Neon\'s live list (Low, Medium, High, Extra High; no Minimal): off goes down to Low and is noted; Extra High is never chosen', () => {
    const NEON = ['Low', 'Medium', 'High', 'Extra High'];
    expect(mapThinking('off', NEON)).toEqual({ apply: { kind: 'level', level: 'Low' }, applied: 'low', noted: 'thinking:off->low' });
    expect(mapThinking('high', NEON)).toEqual({ apply: { kind: 'level', level: 'High' }, applied: 'high', noted: '' });
    expect(mapThinking('medium', NEON).apply).toEqual({ kind: 'level', level: 'Medium' });
    expect(mapThinking('high', ['Low', 'Extra High']).apply).toEqual({ kind: 'level', level: 'Low' });
    // Flash-Lite's list has Minimal: off is applied as asked would be (minimal), and said.
    expect(mapThinking('off', ['Minimal', 'Low', 'Medium', 'High']).applied).toBe('minimal');
  });
  it('on a budget: off is the toggle off, else the least; low 1024, medium 8192, high the most or dynamic', () => {
    const budget = { toggle: true, min: 0, max: 24_576, dynamic: true };
    expect(mapThinking('off', budget)).toEqual({ apply: { kind: 'budget', on: false, budget: null }, applied: 'off', noted: '' });
    expect(mapThinking('low', budget).apply).toEqual({ kind: 'budget', on: true, budget: 1_024 });
    expect(mapThinking('medium', budget).apply).toEqual({ kind: 'budget', on: true, budget: 8_192 });
    expect(mapThinking('high', budget).apply).toEqual({ kind: 'budget', on: true, budget: 'dynamic' });
    const fixed = { toggle: false, min: 128, max: 32_768, dynamic: false };
    expect(mapThinking('off', fixed)).toEqual({ apply: { kind: 'budget', on: true, budget: 128 }, applied: 'budget-128', noted: 'thinking:off->budget-128' });
    expect(mapThinking('high', fixed).apply).toEqual({ kind: 'budget', on: true, budget: 32_768 });
    const high = { toggle: false, min: 2_048, max: 32_768, dynamic: false };
    expect(mapThinking('low', high)).toEqual({ apply: { kind: 'budget', on: true, budget: 2_048 }, applied: 'budget-2048', noted: 'thinking:low->budget-2048' });
    expect(mapThinking('medium', { toggle: false, min: 0, max: 4_096, dynamic: false }).apply).toEqual({ kind: 'budget', on: true, budget: 4_096 });
  });
});

describe('phase 2 arguments and the JSON read (2.3, 2.5)', () => {
  it('aistudio_chat takes system and schema; refuses the wrong kinds; chat_id and pictures are still not built', async () => {
    const { parseAiChatArgs, aistudioArgsRefusal } = await import('./aistudio-rules');
    const args = parseAiChatArgs({ prompt: 'hi', system: '  Tools.  ', schema: { type: 'object' } });
    expect(args).toMatchObject({ system: 'Tools.', schema: { type: 'object' } });
    expect(parseAiChatArgs({ prompt: 'hi' })).toMatchObject({ system: '', schema: null });
    expect(aistudioArgsRefusal('aistudio_chat', { prompt: 'hi', schema: [1] })).toMatch(/schema/);
    expect(aistudioArgsRefusal('aistudio_chat', { prompt: 'hi', system: 3 })).toMatch(/system/);
    expect(parseAiChatArgs({ prompt: 'hi', chat_id: 'abc' })).toMatchObject({ code: 'not_built' });
  });
  it('schemaHash follows the schema text; firstJson finds the JSON in a reply', async () => {
    const { schemaHash, firstJson } = await import('./aistudio-rules');
    expect(schemaHash({ a: 1 })).toBe(schemaHash({ a: 1 }));
    expect(schemaHash({ a: 1 })).not.toBe(schemaHash({ a: 2 }));
    expect(firstJson('{"a":1}')).toEqual({ a: 1 });
    expect(firstJson('Sure:\n```json\n{"a":"x}"}\n```')).toEqual({ a: 'x}' });
    expect(firstJson('so {bad} and {"b":[1]} ok')).toEqual({ b: [1] });
    expect(firstJson('nothing')).toBeNull();
  });
});
