import type { AiState } from './aistudio-page';
import { studioTextReadback } from '@asterick/shared';
import { AI_SEARCH_SWITCH, AI_STRUCTURED_SWITCH, isAiStudioUrl, urlKind } from './aistudio-rules';
import { onAccount, SiteError } from './site-rules';

export const VIDER_CALLER = 'caller:vider';
// "/" is not allowed in the wire id. Even a legacy caller reusing the same id
// cannot replay, join or cancel a native request (including across restarts).
const prefix = '@vider/';
export const nativeId = (id: string) => prefix + id;
export const isNative = (id: string) => id.startsWith(prefix);
export const publicId = (id: string) => isNative(id) ? id.slice(prefix.length) : id;

type Schema = Record<string, unknown>;
function convert(node: unknown, upper: boolean): unknown {
  if (!node || typeof node !== 'object' || Array.isArray(node)) return node;
  return Object.fromEntries(Object.entries(node).map(([k, v]) => {
    if (k === 'type' && typeof v === 'string') return [k, upper ? v.toUpperCase() : v.toLowerCase()];
    if (k === 'properties' && v && typeof v === 'object' && !Array.isArray(v))
      return [k, Object.fromEntries(Object.entries(v).map(([name, child]) => [name, convert(child, upper)]))];
    if (k === 'items') return [k, convert(v, upper)];
    if (k === 'anyOf' && Array.isArray(v)) return [k, v.map(item => convert(item, upper))];
    return [k, v];
  }));
}

// Match the dialect displayed by this editor. Preserve property names, enum
// values, ordering, array bounds and constraints. Never drop an unsupported key.
export function nativeSchema(schema: Schema, example: string): Schema {
  let upper = false;
  try { upper = JSON.parse(example)?.type === 'OBJECT'; } catch { /* empty editor */ }
  return convert(schema, upper) as Schema;
}
function sorted(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sorted);
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(Object.keys(value).sort().map(k => [k, sorted((value as Schema)[k])]));
}
function savedSchema(value: unknown, expected: unknown): unknown {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return value;
  const parsed = value as Schema;
  const wanted = expected as Schema | undefined;
  const result = { ...parsed };
  if (Array.isArray(parsed.required)) result.required = [...parsed.required].sort();
  if (parsed.properties && typeof parsed.properties === 'object') {
    const desired = wanted?.properties as Schema | undefined;
    result.properties = Object.fromEntries(Object.entries(parsed.properties).map(([key, child]) => [key, savedSchema(child, desired?.[key])]));
    // A generated display order is optional unless the caller requested one.
    if (wanted?.propertyOrdering === undefined) delete result.propertyOrdering;
  }
  if (parsed.items) result.items = savedSchema(parsed.items, wanted?.items);
  return result;
}
export function sameNativeSchema(schema: Schema, shown: string): boolean {
  try {
    const canonical = (value: unknown) => JSON.stringify(sorted(savedSchema(convert(value, false), schema)));
    return canonical(schema) === canonical(JSON.parse(shown));
  } catch { return false; }
}

export function schemaDifference(schema: Schema, shown: string, initial: string) {
  if (!shown.trim()) return 'schema_empty';
  try {
    const read = JSON.parse(shown);
    if (sameNativeSchema(read, initial)) return 'schema_reverted';
    if (!read?.properties || Object.keys(schema.properties as Schema).some(k => !Object.hasOwn(read.properties, k)))
      return 'schema_properties_changed';
    if (JSON.stringify([...(read.required ?? [])].sort()) !== JSON.stringify([...(schema.required as string[] ?? [])].sort())) return 'schema_required_changed';
    return 'schema_constraints_changed';
  } catch { return 'schema_unreadable'; }
}

export function assertNativeState(page: AiState, user: number, thinking?: string, model = 'gemini-4-neon') {
  if (!isAiStudioUrl(page.url) || urlKind(page.url) !== 'new-chat' || !onAccount(page.url, user))
    throw new SiteError('wrong_account', 'New chat origin or account did not match.');
  if (page.turns || page.userTurns || page.promptId)
    throw new SiteError('chat_changed', 'A fresh chat could not be confirmed.');
  if (page.dialog) throw new SiteError('dialog', 'An AI Studio dialog is still open.');
  if (page.login || page.locked || page.blocked || !page.composer || !page.run)
    throw new SiteError('no_composer', 'The new chat is not ready.');
  if (page.model.id !== model || !studioTextReadback(model, page.model.label))
    throw new SiteError('model_not_found', 'The requested Gemini text model was not confirmed.');
  if (!page.temp) throw new SiteError('temporary_required', 'Temporary Chat is required.');
  if (!thinking) return;
  if (page.thinking.toLowerCase() !== thinking) throw new SiteError('thinking_unverified', 'Thinking level did not match.');
  const structured = page.switches.filter(s => AI_STRUCTURED_SWITCH.test(s.name));
  if (structured.length !== 1 || !structured[0]?.checked ||
      !page.switches.some(s => AI_SEARCH_SWITCH.test(s.name)) ||
      page.switches.some(s => s.checked && !AI_STRUCTURED_SWITCH.test(s.name)))
    throw new SiteError('tools_unverified', 'Expected only Structured outputs to be on.');
}
