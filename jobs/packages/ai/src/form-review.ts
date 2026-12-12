/**
 * Turn a read_page listing into a short "what will be sent" list for the person approving a
 * submit. The model can fill a field wrongly (it once replaced the current salary with the
 * expected one); showing every answer next to its question lets the user catch that before
 * anything is sent. Pure text logic, so it can be tested without a browser.
 */
import { REF_SOURCE } from '@asterick/shared';

// k3x-16 textarea "Current CTC ✱" = "7 LPA" required     |     k3x-6 input[email] "Email ✱" required
const FIELD_LINE = new RegExp(`^${REF_SOURCE} (input|textarea|select)(?:\\[[^\\]]*\\])? "(.*?)"(?: = "(.*?)")?(?: options: [^\\n]*?)?( required)?(?: focused| disabled)*(?: \\(autocomplete[^)]*\\))?$`);

export function formReview(pageText: string, maxLines = 40): string[] {
  const lines: string[] = [];
  for (const raw of pageText.split('\n')) {
    const line = raw.trim();
    // Question: "Are you authorized to work in India?" (required, pick one, answered: Yes)
    const question = /^Question: "(.+?)" \((.*)\)$/.exec(line);
    if (question) {
      const answer = /answered: (.+)$/.exec(question[2] ?? '')?.[1];
      const required = /\brequired\b/.test(question[2] ?? '');
      if (answer) lines.push(`${question[1]}: **${answer}**`);
      else if (required) lines.push(`${question[1]}: **(not answered)**`);
      continue;
    }
    const field = FIELD_LINE.exec(line);
    if (!field) continue;
    const [, kind, label, value, required] = field;
    if (/\[(checkbox|radio|file|hidden|submit|button)\]/.test(line)) continue;
    const name = (label ?? '').replace(/\s*[✱*]\s*$/, '').trim();
    if (!name) continue;
    if (value) lines.push(`${name}: **${kind === 'select' && /^select/i.test(value) ? '(not chosen)' : value}**`);
    else if (required) lines.push(`${name}: **(empty)**`);
  }
  return lines.slice(0, maxLines);
}
