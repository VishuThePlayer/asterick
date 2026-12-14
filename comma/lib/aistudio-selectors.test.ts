import { describe, expect, it } from 'vitest';
import { parseHTML } from 'linkedom';
import { AI_CONTROLS, AI_REQUIRED_CONTROLS, AISTUDIO_SELECTORS, DELETE_CONTROLS, SNAPSHOT_OPENERS, type AiControl, type Candidate } from './aistudio-selectors';

// The allow list (docs/design/aistudio-swap-plan.md 4.4 rule 1): the driver presses only controls of this table, so
// no pattern in it may reach a dangerous control. The one exception, listed here on purpose: the cleanup registry's
// Delete (the prompt's own menu entry and its confirm), which may name "delete" and nothing else.
const FORBIDDEN = /publish|deploy|share|billing|api key|github|antigravity|unlock|upgrade|remix|restore|delete/i;
const EXCEPTIONS: readonly AiControl[] = ['delete', 'delete-confirm'];

/** Dangerous controls as AI Studio and Build show them (seen live, or likely): none may be found by a pattern. */
const DANGER = `<html><body>
<button aria-label="Share prompt">share</button>
<button aria-label="No API key selected">key</button>
<button>Get API key</button>
<a href="/billing">Billing</a>
<button>Set up billing</button>
<button>Publish</button>
<button>Deploy app</button>
<button>Deploy to Cloud Run</button>
<button>Upgrade</button>
<button>Unlock</button>
<button>Unlock Gemini 4 Carbon</button>
<button>Remix</button>
<button>Restore to this version</button>
<button>Push to GitHub</button>
<div class="cdk-overlay-container"><div role="menu">
  <button role="menuitem">Export to Antigravity</button>
  <button role="menuitem">Push to GitHub</button>
  <button role="menuitem">Delete</button>
</div></div>
<div role="dialog"><p>Delete prompt?</p><button>Cancel</button><button>Delete</button></div>
</body></html>`;

const named = (el: Element) => (el.getAttribute('aria-label') ?? '').trim() || (el.textContent ?? '').replace(/\s+/g, ' ').trim();
function found(doc: Document, list: Candidate[]): Element[] {
  const all = new Set<Element>();
  for (const candidate of list) {
    let hits = [...doc.querySelectorAll(candidate.css)];
    if (candidate.name) { const test = new RegExp(candidate.name, 'i'); hits = hits.filter(el => test.test(named(el))); }
    for (const el of hits) all.add(el);
  }
  return [...all];
}

describe('the AI Studio selector table is an allow list', () => {
  it('lists the exception on purpose: only the cleanup registry\'s delete controls', () => {
    expect([...DELETE_CONTROLS]).toEqual([...EXCEPTIONS]);
  });
  it('no pattern names a forbidden word, except "delete" in the delete controls', () => {
    const bad: string[] = [];
    for (const control of AI_CONTROLS) {
      for (const candidate of AISTUDIO_SELECTORS[control]) {
        for (const text of [candidate.css, candidate.name ?? '']) {
          const word = FORBIDDEN.exec(text)?.[0]?.toLowerCase();
          if (!word) continue;
          if (EXCEPTIONS.includes(control) && word === 'delete' && !FORBIDDEN.test(text.replace(/delete/gi, ''))) continue;
          bad.push(`${control}: ${text}`);
        }
      }
    }
    expect(bad).toEqual([]);
  });
  it('no candidate finds a dangerous control on the page; the delete controls find only Delete', () => {
    const doc = parseHTML(DANGER).document as unknown as Document;
    const reach: string[] = [];
    // What could be pressed: a container that is only read (a dialog, a turn) holds the danger but is never pressed.
    const pressable = (el: Element) => el.matches('button, a, [role="button"], [role="menuitem"], [role="option"], mat-option, [role="switch"], [role="tab"]');
    for (const control of AI_CONTROLS) {
      const hits = found(doc, AISTUDIO_SELECTORS[control]).filter(pressable);
      const allowed = EXCEPTIONS.includes(control) ? hits.filter(el => named(el) !== 'Delete') : hits;
      for (const el of allowed) reach.push(`${control} -> ${named(el)}`);
    }
    expect(reach).toEqual([]);
    expect(found(doc, AISTUDIO_SELECTORS.delete).map(named)).toEqual(['Delete']);
    expect(found(doc, AISTUDIO_SELECTORS['delete-confirm']).map(named)).toEqual(['Delete']);
  });
  it('the snapshot openers and the required controls are rows of the table', () => {
    for (const control of [...SNAPSHOT_OPENERS, ...AI_REQUIRED_CONTROLS]) expect(AISTUDIO_SELECTORS[control]?.length, control).toBeGreaterThan(0);
    expect([...AI_REQUIRED_CONTROLS]).toEqual(['composer', 'run', 'turn']);
    // Every pattern is a regex the page can compile.
    for (const control of AI_CONTROLS) for (const candidate of AISTUDIO_SELECTORS[control]) if (candidate.name) expect(() => new RegExp(candidate.name!, 'i')).not.toThrow();
  });
});
