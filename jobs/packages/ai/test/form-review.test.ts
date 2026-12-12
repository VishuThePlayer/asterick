import { describe, expect, it } from 'vitest';
import { formReview } from '../src/form-review.js';

const page = `URL: http://127.0.0.1:8787/test/lever-like/apply
Title: Practice Corp - Backend Engineer
# Backend Engineer
r1 label[button] "ATTACH RESUME/CV"
r2 input "Full name ✱" = "Asha Rao" required
Question: "Pronouns" (optional, pick any, not answered)
  r3 checkbox "He/him" [ ]
r6 input[email] "Email ✱" required
r8 input "Current location ✱" = "Bengaluru, Karnataka, India" required (autocomplete: type, then pick a suggestion)
r9 select "Country *" = "India" options: Select | India | Germany required
Question: "Are you legally authorized to work in India?" (required, pick one, answered: Yes)
  r10 radio "Yes" [checked]
  r11 radio "No" [ ]
Question: "Will you require visa sponsorship?" (required, pick one, not answered)
  r12 radio "Yes" [ ]
r16 textarea "What is your current CTC (fixed & variable)? ✱" = "7 LPA" required
r17 button "SUBMIT APPLICATION"
(form view: links/menus hidden; filter "interactive" shows them. No "=" means empty.)`;

describe('formReview', () => {
  it('lists every answer with its question, and flags required gaps', () => {
    expect(formReview(page)).toEqual([
      'Full name: **Asha Rao**',
      'Email: **(empty)**',
      'Current location: **Bengaluru, Karnataka, India**',
      'Country: **India**',
      'Are you legally authorized to work in India?: **Yes**',
      'Will you require visa sponsorship?: **(not answered)**',
      'What is your current CTC (fixed & variable)?: **7 LPA**',
    ]);
  });
  it('reads refs with a page-load epoch ("k3x-2") the same way', () => {
    expect(formReview(page.replace(/(^|\n)(\s*)r(\d+) /g, '$1$2k3x-$3 '))).toEqual(formReview(page));
  });
  it('returns nothing for a page without fields', () => {
    expect(formReview('URL: x\nTitle: y\nr1 a "Home"\nr2 button "Apply"')).toEqual([]);
  });
});
