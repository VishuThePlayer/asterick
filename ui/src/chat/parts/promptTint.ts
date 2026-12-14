// The developing card's latent image: three or four soft colour fields placed and tinted from a hash of the prompt,
// so every request has its own look and the same prompt always looks the same. Muted, analogous colours around one
// base hue, never a rainbow and never the purple-to-blue sweep.

export type TintField = {
  /** Centre, in percent of the frame. */
  x: number;
  y: number;
  /** Diameter, in percent of the frame's larger side. */
  size: number;
  hue: number;
  saturation: number;
  lightness: number;
  /** One drift loop, in seconds (14 to 20), and how far into it the field starts. */
  duration: number;
  delay: number;
  /** How far it drifts, in percent of its own size. */
  dx: number;
  dy: number;
};

export type Tint = { fields: TintField[]; base: number };

/** FNV-1a: a stable 32-bit hash of the prompt. */
export function hashPrompt(prompt: string): number {
  let hash = 0x811c9dc5;
  const text = prompt.trim().toLowerCase();
  for (let at = 0; at < text.length; at += 1) {
    hash ^= text.charCodeAt(at);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash >>> 0;
}

/** A small seeded generator (mulberry32). */
function generator(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Hues kept out of: the blue-violet band (225-300) that reads as a generic gradient demo. */
const avoid = (hue: number) => (hue >= 225 && hue <= 300 ? (hue + 90) % 360 : hue);

/** The colour fields for `prompt`, for a light or a dark surface. */
export function promptTint(prompt: string, dark = false): Tint {
  const random = generator(hashPrompt(prompt) || 1);
  const base = avoid(Math.floor(random() * 360));
  const count = 3 + Math.floor(random() * 2);
  const fields: TintField[] = [];
  for (let index = 0; index < count; index += 1) {
    // Analogous: within 48 degrees of the base, and each one kept out of the avoided band too.
    const hue = avoid((base + Math.round((random() - 0.5) * 96) + 360) % 360);
    fields.push({
      x: Math.round(12 + random() * 76),
      y: Math.round(12 + random() * 76),
      size: Math.round(55 + random() * 45),
      hue,
      saturation: Math.round(16 + random() * 18),
      lightness: Math.round(dark ? 30 + random() * 14 : 58 + random() * 14),
      duration: Math.round((14 + random() * 6) * 10) / 10,
      delay: -Math.round(random() * 140) / 10,
      dx: Math.round((random() - 0.5) * 16),
      dy: Math.round((random() - 0.5) * 16),
    });
  }
  return { fields, base };
}

/** A field as a CSS colour. */
export const fieldColor = (field: TintField, alpha = 1) => `hsl(${field.hue} ${field.saturation}% ${field.lightness}% / ${alpha})`;
