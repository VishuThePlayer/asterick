// A small JSON schema check for AI Studio's structured answers (docs/design/aistudio-swap-plan.md 2.5): the subset the
// schemas Asterick sends use (type, properties, required, enum, items, minItems, maxItems, anyOf, nullable). Any other
// keyword (description, propertyOrdering, format…) is not checked. No dependency: the schemas are small and fixed.

export type Schema = Record<string, unknown>;

const typeOf = (value: unknown): string => {
  if (value === null) return "null";
  if (Array.isArray(value)) return "array";
  if (typeof value === "number") return Number.isInteger(value) ? "integer" : "number";
  return typeof value;
};
const fits = (value: unknown, type: string) => {
  const actual = typeOf(value);
  return actual === type || (type === "number" && actual === "integer");
};

/** Why `value` does not fit `schema` (the first reason, with its path), or null when it does. */
export function schemaMismatch(value: unknown, schema: unknown, path = "$"): string | null {
  if (!schema || typeof schema !== "object" || Array.isArray(schema)) return null;
  const rule = schema as Schema;
  if (Array.isArray(rule.anyOf) && rule.anyOf.length) {
    const reasons = rule.anyOf.map((branch) => schemaMismatch(value, branch, path));
    if (reasons.every((reason) => reason !== null)) return `${path} fits none of anyOf (${reasons[0]})`;
  }
  if (value === null && rule.nullable === true) return null;
  const types = (Array.isArray(rule.type) ? rule.type : rule.type === undefined ? [] : [rule.type]).filter((item): item is string => typeof item === "string").map((item) => item.toLowerCase());
  if (types.length && !types.some((type) => fits(value, type))) return `${path} is ${typeOf(value)}, not ${types.join(" or ")}`;
  if (Array.isArray(rule.enum) && !rule.enum.some((item) => JSON.stringify(item) === JSON.stringify(value))) return `${path} is not one of ${rule.enum.map((item) => JSON.stringify(item)).join(", ")}`;
  if (typeOf(value) === "object") {
    const object = value as Record<string, unknown>;
    for (const key of Array.isArray(rule.required) ? rule.required : []) {
      if (typeof key === "string" && !(key in object)) return `${path}.${key} is required`;
    }
    const properties = rule.properties && typeof rule.properties === "object" ? rule.properties as Record<string, unknown> : {};
    for (const [key, sub] of Object.entries(properties)) {
      if (!(key in object)) continue;
      const why = schemaMismatch(object[key], sub, `${path}.${key}`);
      if (why) return why;
    }
  }
  if (Array.isArray(value)) {
    if (typeof rule.minItems === "number" && value.length < rule.minItems) return `${path} has ${value.length} items, fewer than ${rule.minItems}`;
    if (typeof rule.maxItems === "number" && value.length > rule.maxItems) return `${path} has ${value.length} items, more than ${rule.maxItems}`;
    if (rule.items) {
      for (let index = 0; index < value.length; index += 1) {
        const why = schemaMismatch(value[index], rule.items, `${path}[${index}]`);
        if (why) return why;
      }
    }
  }
  return null;
}

/**
 * The JSON a text holds, or undefined: the whole text, else a fenced block, else the first balanced `{…}` or `[…]` that
 * parses (strings are walked, so a brace inside one does not end it). Comma's firstJson, on the bridge's side.
 */
export function jsonIn(text: string): unknown {
  const parse = (value: string): { value: unknown } | null => { try { return { value: JSON.parse(value) as unknown }; } catch { return null; } };
  const whole = parse(text.trim());
  if (whole) return whole.value;
  const fence = /```(?:json)?[ \t]*\n([\s\S]*?)\n?```/i.exec(text);
  if (fence) { const inner = parse(fence[1]!.trim()); if (inner) return inner.value; }
  for (let start = 0; start < text.length; start += 1) {
    if (text[start] !== "{" && text[start] !== "[") continue;
    let depth = 0;
    let inString = false;
    for (let at = start; at < text.length; at += 1) {
      const char = text[at];
      if (inString) { if (char === "\\") at += 1; else if (char === '"') inString = false; continue; }
      if (char === '"') inString = true;
      else if (char === "{" || char === "[") depth += 1;
      else if (char === "}" || char === "]") {
        depth -= 1;
        if (depth === 0) { const found = parse(text.slice(start, at + 1)); if (found) return found.value; break; }
      }
    }
  }
  return undefined;
}
