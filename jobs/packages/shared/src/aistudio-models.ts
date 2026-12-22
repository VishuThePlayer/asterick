// Discovery candidates only. AI Studio can silently fall back to a different
// model. Both the UI readback and the request need to match this registry.
export const studioModels = [
  { id: 'gemini-4-neon', label: 'Gemini 4 Neon', text: true },
  { id: 'gemini-4-hydrogen', label: 'Gemini 4 Hydrogen', text: true },
  { id: 'gemini-pro-latest', label: 'Gemini Pro Latest', text: true },
  { id: 'gemini-3.8-flash', label: 'Gemini 3.8 Flash', text: true },
  { id: 'gemini-3.5-flash-lite', label: 'Gemini 3.5 Flash-Lite', text: true },
  { id: 'gemini-nano-banana-3', label: 'Gemini Nano Banana 3', text: false },
  { id: 'gemini-3.1-flash-image', label: 'Gemini 3.1 Flash Image', text: false },
] as const;

export const studioTextModel = (id: unknown) => studioModels.some(row => row.id === id && row.text);
export function studioTextReadback(id: unknown, label: unknown): boolean {
  const row = studioModels.find(m => m.id === id && m.text);
  if (!row || typeof label !== 'string') return false;
  const normalized = (s: string) => s.trim().replace(/[ -]+/g, ' ').toLowerCase();
  return normalized(label) === normalized(row.label) ||
    (id === 'gemini-pro-latest' && normalized(label) === 'gemini pro (latest)');
}
