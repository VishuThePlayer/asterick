/**
 * Small pure rules the browser tools share. The extension's page scripts must be self-contained,
 * so they carry their own copy of the logic; these versions document it and are unit-tested.
 */

/** Loose search: every word of the query appears somewhere in the text, in any order, ignoring case. */
export function looseMatches(query: string, haystack: string): boolean {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  const text = haystack.toLowerCase();
  return words.length > 0 && words.every(word => text.includes(word));
}

/** An open dialog with no form controls and at most one button is still loading (only a close button). */
export function isDialogStillLoading(dialog: { fieldCount: number; buttonCount: number; hasLoadingIndicator: boolean }): boolean {
  return dialog.hasLoadingIndicator || (dialog.fieldCount === 0 && dialog.buttonCount <= 1);
}

export type ReadFilter = 'interactive' | 'form' | 'auto' | 'all';

/** The model keeps sending filter "all"; treat it as "auto". Plain links are asked for with `links: true`. */
export function normalizeReadFilter(filter: unknown, links: unknown): ReadFilter {
  if (links === true) return 'all';
  if (filter === 'interactive' || filter === 'form') return filter;
  return 'auto';
}

/** One element that looks like a loading indicator: its size, whether it is inside an open modal dialog, and how we recognised it. */
export type LoadingCandidate = {
  width: number;
  height: number;
  insideDialog: boolean;
  /** "indicator" = a real progress/aria-busy/loader element; "class-guess" = only its class name mentions spinner/loading/skeleton. */
  kind: 'indicator' | 'class-guess';
};

/** An element smaller than this (in CSS px, either side) outside a dialog is a decoration, not "the page is loading". */
export const MIN_LOADING_OVERLAY_SIDE = 80;
/** A loading element covering at least this share of the viewport counts as a loading overlay. */
export const LARGE_LOADING_AREA_SHARE = 0.25;

/**
 * What, if anything, is loading. Only strong evidence counts: the open dialog has no usable controls
 * yet, or an indicator sits inside an open dialog, or one covers a large part of the viewport.
 * A small spinner or a class name containing "loading" elsewhere on the page (a field's own
 * "searching..." icon) is ignored: reporting it made every read_page wait and the model reload the page.
 */
export function loadingEvidence(
  candidates: LoadingCandidate[],
  viewport: { width: number; height: number },
  dialogStillLoading: boolean,
): 'dialog' | 'overlay' | null {
  if (dialogStillLoading) return 'dialog';
  const viewportArea = viewport.width * viewport.height;
  let overlay = false;
  for (const candidate of candidates) {
    if (candidate.insideDialog) return 'dialog';
    const bigEnough = candidate.width >= MIN_LOADING_OVERLAY_SIDE && candidate.height >= MIN_LOADING_OVERLAY_SIDE;
    const coversLargePart = viewportArea > 0 && candidate.width * candidate.height >= viewportArea * LARGE_LOADING_AREA_SHARE;
    const fullWidth = candidate.width >= viewport.width * 0.95;
    if (bigEnough && (coversLargePart || fullWidth)) overlay = true;
  }
  return overlay ? 'overlay' : null;
}

/** The note read_page puts in front of the page text while something loads; it names what is loading. */
export function loadingNote(kind: 'dialog' | 'overlay'): string {
  return kind === 'dialog'
    ? '! A dialog is still loading: read_page again shortly, do not close it.'
    : '! The page shows a loading overlay: read_page again shortly.';
}

/**
 * Pick the suggestion that best matches what was typed: exact, then starts-with, then one that
 * contains every typed word; otherwise the first. Returns -1 when there are no suggestions.
 */
export function pickSuggestion(typed: string, suggestions: string[]): number {
  if (suggestions.length === 0) return -1;
  const wanted = typed.trim().toLowerCase();
  const lowered = suggestions.map(text => text.trim().toLowerCase());
  const exact = lowered.indexOf(wanted);
  if (exact >= 0) return exact;
  const startsWith = lowered.findIndex(text => text.startsWith(wanted));
  if (startsWith >= 0) return startsWith;
  const words = wanted.split(/[\s,]+/).filter(Boolean);
  const containsAll = lowered.findIndex(text => words.length > 0 && words.every(word => text.includes(word)));
  return containsAll >= 0 ? containsAll : 0;
}

/** Texts to try typing into an autocomplete: the full text, then (for "City, State, Country") just the part before the first comma. */
export function autocompleteQueries(text: string): string[] {
  const full = text.trim();
  const beforeComma = full.split(',')[0]?.trim() ?? '';
  return beforeComma && beforeComma !== full ? [full, beforeComma] : [full];
}

/**
 * Did the field refuse the value we set? True when it is empty or shows something else.
 * Phone inputs reformat ("+91 82098 63500"), so for phone-like values only the last 10 digits are compared.
 */
export function valueWasRejected(wanted: string, actual: string): boolean {
  const normalize = (value: string) => value.replace(/\s+/g, ' ').trim();
  if (normalize(actual) === '') return normalize(wanted) !== '';
  if (normalize(actual) === normalize(wanted)) return false;
  if (/^[+\d][\d\s().-]{6,}$/.test(wanted.trim())) {
    const digits = (value: string) => value.replace(/\D/g, '');
    return !digits(actual).endsWith(digits(wanted).slice(-10));
  }
  return true;
}

const MAX_QUESTION_LENGTH = 140;

/** The one line that introduces a group of radio buttons / checkboxes, so the model knows what is asked. */
export function formatChoiceGroupHeader(group: { question: string; required: boolean; multiple: boolean; answers?: string[] }): string {
  // The required star is shown as "required" instead.
  const cleaned = group.question.replace(/\s+/g, ' ').replace(/\s*[✱*]+\s*$/, '').trim();
  const question = cleaned.length > MAX_QUESTION_LENGTH ? `${cleaned.slice(0, MAX_QUESTION_LENGTH - 1).trimEnd()}…` : cleaned;
  const need = group.required ? 'required' : 'optional';
  const how = group.multiple ? (group.required ? 'pick one or more' : 'pick any') : 'pick one';
  const answered = group.answers?.length ? `answered: ${group.answers.join(', ')}` : 'not answered';
  return `Question: "${question}" (${need}, ${how}, ${answered})`;
}
