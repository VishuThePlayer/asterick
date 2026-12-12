import { REF_SOURCE, type CandidateProfile } from '@asterick/shared';
import type { RoleLlm } from './router.js';
import { modelFor } from './registry.js';

/**
 * Deterministic form plans from the ATS's own form definition — the fast path.
 * Greenhouse publishes every application question (id, type, options) at
 *   GET https://boards-api.greenhouse.io/v1/boards/{token}/jobs/{id}?questions=true
 * and the live form uses the same ids, so standard fields are mapped in code and only
 * custom questions need the LLM (one batched call). No page reading, no screenshots.
 */
export type PlanField = { selector: string; kind: 'text' | 'select' | 'check' | 'file'; value: string | boolean; label: string; source: 'profile' | 'rule' | 'llm' };
export type NeedsUser = { label: string; reason: string; honest?: string; stretch?: string; selector?: string; kind?: 'text' | 'select'; options?: string[] };
export type FormPlan = { fields: PlanField[]; needsUser: NeedsUser[]; skipped: string[] };

type GhField = { name: string; type: string; values?: Array<{ label: string; value: number | string }> };
type GhQuestion = { label: string; required: boolean; fields: GhField[] };

export function parseGreenhouseUrl(url: string): { token: string; jobId: string } | null {
  try {
    const parsed = new URL(url);
    const ghJid = parsed.searchParams.get('gh_jid');
    const parts = parsed.pathname.split('/').filter(Boolean);
    if (/greenhouse\.io$/.test(parsed.hostname)) {
      const index = parts.indexOf('jobs');
      if (index > 0 && parts[index + 1]) return { token: parts[0] ?? '', jobId: parts[index + 1] ?? '' };
    }
    if (ghJid && parsed.searchParams.get('for')) return { token: parsed.searchParams.get('for') ?? '', jobId: ghJid };
  } catch { /* not a URL */ }
  return null;
}

const digits = (value: string) => value.replace(/\D/g, '');
/** Greenhouse breaks on bare 10-digit Indian numbers ("082…"); always send +91XXXXXXXXXX. */
export const greenhousePhone = (phone: string) => { const d = digits(phone); return d.length === 10 ? `+91${d}` : d.length === 12 && d.startsWith('91') ? `+${d}` : phone.trim(); };

function answerFor(profile: CandidateProfile, ...keys: string[]): string {
  for (const key of keys) for (const [name, value] of Object.entries(profile.answers)) if (name.toLowerCase().includes(key.toLowerCase()) && value.trim()) return value.trim();
  return '';
}
const pick = (options: string[], ...wanted: string[]) => {
  for (const want of wanted) { const hit = options.find(option => option.toLowerCase() === want.toLowerCase()) ?? options.find(option => option.toLowerCase().startsWith(want.toLowerCase())); if (hit) return hit; }
  return '';
};

const ANSWER_SYSTEM = `You answer job-application screening questions for a candidate, using ONLY the facts given.
For each question return:
- kind: "hypothetical" (asks what they WOULD do / opinion / approach — answer it well from general engineering knowledge, first person),
  "have" (the facts clearly show this experience), "adjacent" (related but not the exact thing), "none" (no sign of it),
  "missing_fact" (personal fact not given, e.g. state, notice period, salary).
- answer: the final answer when kind is hypothetical or have, else "".
- honest: for adjacent/none — a truthful answer that says plainly what they have not done and points to the closest real work
  or how they would ramp up (e.g. "No, not multi-cluster. I run single-cluster Docker deployments at Zmed and…").
- stretch: for adjacent/none — the strongest answer that stays TRUE: lead with the adjacent real work, use the employer's vocabulary,
  show understanding of the concept. Never invent employers, projects, tools used, numbers or dates.
Yes/No questions: answer exactly one option; honest = "No", stretch = "Yes" only if adjacent work could reasonably count, else "No".
Write like a person: answer the literal question in sentence one, 2–3 sentences, contractions, concrete tool names. Banned: "I am excited", "extensive experience", delve, leverage, robust, seamless, passionate, "proven track record", em dashes, triads. Hypotheticals: first-person process (first I'd check X, then Y) plus one real parallel; never present it as past work.`;

const COMMON_CAPS = new Set(['Have', 'Do', 'Does', 'Are', 'Is', 'Please', 'Briefly', 'Describe', 'Explain', 'What', 'How', 'Why', 'When', 'Which', 'Tell', 'Our', 'The', 'You', 'Your', 'If', 'In', 'At', 'For', 'With', 'And', 'Or', 'Yes', 'No', 'I']);
/** Technology names a question asks about: capitalised/acronym tokens like OAuth2, OIDC, Kubernetes, Cilium. */
export function namedTech(label: string): string[] {
  return [...new Set((label.match(/\b[A-Z][A-Za-z0-9+#]*[A-Z0-9][A-Za-z0-9+#]*\b|\b[A-Z][a-z]{3,}\b/g) ?? []).filter(token => !COMMON_CAPS.has(token)))];
}

/**
 * The saved work-permission and sponsorship answers are about India. A question about the right to
 * work anywhere else must go to the user: answering it from those would put a false claim on the form.
 */
export function abroadWorkPermission(label: string): boolean {
  if (!/authori[sz]|sponsor|visa|right to work|eligible to work|work permit|citizen/i.test(label)) return false;
  return /\b(US|USA|UK|EU|UAE)\b|\bU\.[SK]\./.test(label) || /united (states|kingdom|arab)|\bamerica|canada|europe|germany|netherlands|ireland|france|australia|new zealand|singapore|japan/i.test(label);
}

const INDIA = /\b(india|bengaluru|bangalore|hyderabad|pune|mumbai|delhi|gurgaon|gurugram|noida|chennai|kolkata|ahmedabad)\b/i;

/** True when a work-permission question may be about a country other than India. */
export function workPermissionUnsure(label: string, jobInIndia: boolean): boolean {
  if (!/authori[sz]|sponsor|visa|right to work|eligible to work|work permit|citizen/i.test(label)) return false;
  return abroadWorkPermission(label) || (!jobInIndia && !INDIA.test(label));
}

/** Rules for common screening questions; returns '' when unsure (then the LLM decides). */
function ruleAnswer(label: string, options: string[], profile: CandidateProfile, company: string, jobInIndia: boolean): string {
  if (workPermissionUnsure(label, jobInIndia)) return '';
  const l = label.toLowerCase();
  const yesNo = options.length > 0 && options.every(option => /^(yes|no)\b/i.test(option));
  if (/country of residence|country you (live|reside)|current country/.test(l)) return pick(options, 'India');
  if (/^state\b|state\/province|which state/.test(l)) return pick(options, answerFor(profile, 'state') || 'Karnataka') || pick(options, 'N/A', 'Not applicable', 'Outside', 'Other', 'None', 'International');
  if (/sponsor/.test(l)) return pick(options, /yes/i.test(answerFor(profile, 'sponsorship')) ? 'Yes' : 'No');
  if (/authori[sz]ed to work|legally (eligible|able) to work|work authori[sz]ation/.test(l)) return pick(options, /no/i.test(answerFor(profile, 'authorization')) ? 'No' : 'Yes');
  // Employment history at this company — checked AFTER authorization ("authorized to work for X" is not this).
  if (/(ever been|previously|currently|now) (been )?(employed|working|worked)( (by|at|for))?|worked (at|for) .* before/.test(l)) return pick(options, 'No');
  if (company && new RegExp(`(employed|working|worked) (by|at|for) ${company.split(' ')[0]}`, 'i').test(l)) return pick(options, 'No');
  if (/relocat/.test(l)) return pick(options, /no/i.test(answerFor(profile, 'relocate')) ? 'No' : 'Yes');
  if (/(agree|consent|acknowledge).*(privacy|personal data|processing|terms)|privacy (notice|policy)/.test(l)) return options.length === 1 ? options[0] ?? '' : pick(options, 'Yes', 'I agree', 'Agree', 'I acknowledge');
  if (/gender/.test(l)) return pick(options, answerFor(profile, 'gender'), 'Prefer not', 'Decline');
  if (/disab/.test(l)) return pick(options, 'No', "I don't", 'Prefer not', 'Decline');
  if (/veteran|military/.test(l)) return pick(options, 'I am not', 'No', 'Not a', 'Prefer not', 'Decline');
  if (/race|ethnic/.test(l)) return pick(options, answerFor(profile, 'race'), 'Asian', 'Prefer not', 'Decline');
  if (/how did you hear|source/.test(l)) return pick(options, 'Company Website', 'Careers', 'LinkedIn', 'Job Board', 'Other');
  if (yesNo && /18 years|over the age/.test(l)) return pick(options, 'Yes');
  return '';
}

/**
 * Profile answers often carry the user's private notes ("30 days (actual 90; negotiable)",
 * "11 LPA default; 12-14 LPA at large companies"). Only the plain value may reach a form.
 */
export function publicAnswer(value: string): string {
  return value.replace(/\s*\([^)]*\)/g, '').split(';')[0]!.replace(/\s+(default|preferred|ideally|negotiable)\b.*$/i, '').trim();
}

export function textRule(label: string, profile: CandidateProfile): string {
  const l = label.toLowerCase();
  const linkedin = profile.links.find(link => /linkedin\.com/i.test(link)) ?? answerFor(profile, 'linkedin');
  if (/linkedin/.test(l)) return linkedin;
  if (/github/.test(l)) return profile.links.find(link => /github\.com/i.test(link)) ?? '';
  if (/website|portfolio/.test(l)) return profile.links.find(link => !/linkedin/i.test(link)) ?? '';
  if (/notice period/.test(l)) return publicAnswer(answerFor(profile, 'notice'));
  if (/current (ctc|compensation|salary)/.test(l)) return publicAnswer(answerFor(profile, 'current ctc'));
  if (/expected (ctc|compensation|salary)|salary expectation/.test(l)) return publicAnswer(answerFor(profile, 'expected ctc'));
  if (/current (company|employer)/.test(l)) return profile.experience[0]?.company ?? '';
  if (/(current )?(title|position|role)\b/.test(l) && /current/.test(l)) return profile.experience[0]?.title ?? '';
  // Total years only. "Years of experience in Java" is about one skill: never answer it with the total.
  if (/years of (professional |total |overall |work )?experience|total experience/.test(l) && !/experience( you have| do you have)?\s+(in|with|on|using|of)\b/.test(l)) return String(profile.yearsExperience);
  // Only a question that IS about where the candidate lives; not any label that mentions "location".
  if (/^(what is |please (share|mention) )?(your )?(current |present )?(city|location)\b|current (city|location)|where (are you|do you) (currently )?(based|located|live)/.test(l) && !/offer|interview|prefer|relocat/.test(l)) return profile.location;
  return '';
}

type PendingQuestion = {
  selector: string;
  label: string;
  options: string[];
  /** Custom combobox dropdowns use `selectOption`; native selects & text use `text` (`pageFillMany`). */
  isCombobox: boolean;
};

/** One batched LLM pass for custom application questions shared by Greenhouse and generic DOM planners. */
async function answerPendingQuestions(
  pending: PendingQuestion[],
  company: string,
  profile: CandidateProfile,
  llm: RoleLlm | null,
  jobInIndia: boolean,
): Promise<{ fields: PlanField[]; needsUser: NeedsUser[] }> {
  const fields: PlanField[] = [];
  const needsUser: NeedsUser[] = [];
  // Never let the model guess these either.
  for (const item of pending.filter(entry => workPermissionUnsure(entry.label, jobInIndia))) {
    needsUser.push({ label: item.label, reason: 'May be about the right to work outside India: only you can answer.', selector: item.selector, kind: item.options.length || item.isCombobox ? 'select' : 'text', options: item.options });
  }
  pending = pending.filter(entry => !workPermissionUnsure(entry.label, jobInIndia));
  if (!pending.length) return { fields, needsUser };
  if (!llm) {
    for (const item of pending) {
      needsUser.push({ label: item.label, reason: 'Needs your answer.', selector: item.selector, kind: item.isCombobox ? 'select' : 'text', options: item.options });
    }
    return { fields, needsUser };
  }
  const config = modelFor('answer_drafting');
  const facts = [
    `Name: ${profile.fullName}`, `Headline: ${profile.headline}`, `Full-time experience: ${profile.yearsExperience} years`,
    `Skills: ${profile.skills.join(', ')}`, ...profile.experience.map(job => `${job.title} @ ${job.company} (${job.start}–${job.end}): ${job.bullets.join(' ')}`),
    ...Object.entries(profile.answers).map(([key, value]) => `${key}: ${publicAnswer(value)}`),
  ].join('\n').slice(0, 6000);
  const result = await llm.json<{ answers: Array<{ index: number; kind: 'hypothetical' | 'have' | 'adjacent' | 'none' | 'missing_fact'; answer: string; honest: string; stretch: string }> }>({
    max_completion_tokens: config.params.maxTokens,
    ...(config.params.reasoningEffort ? { reasoning_effort: config.params.reasoningEffort } : {}),
    schemaName: 'form_answers',
    schema: { type: 'object', additionalProperties: false, required: ['answers'], properties: { answers: { type: 'array', items: { type: 'object', additionalProperties: false, required: ['index', 'kind', 'answer', 'honest', 'stretch'], properties: { index: { type: 'integer' }, kind: { type: 'string', enum: ['hypothetical', 'have', 'adjacent', 'none', 'missing_fact'] }, answer: { type: 'string' }, honest: { type: 'string' }, stretch: { type: 'string' } } } } } },
    messages: [
      { role: 'system', content: ANSWER_SYSTEM },
      { role: 'user', content: `CANDIDATE FACTS\n${facts}\n\nCOMPANY: ${company}\nQUESTIONS\n${pending.map((item, index) => `#${index} ${item.label}${item.options.length ? ` [options: ${item.options.slice(0, 20).join(' | ')}]` : ''}`).join('\n')}` },
    ],
  });
  for (const [index, item] of pending.entries()) {
    const answer = result.answers.find(row => row.index === index);
    // Guard against overclaiming: "have" needs the named technology as a distinct token in candidate facts.
    if (answer?.kind === 'have') {
      const terms = namedTech(item.label);
      const hasTerm = (term: string) => new RegExp(`(^|[^a-z0-9+#])${term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}($|[^a-z0-9+#])`, 'i').test(facts);
      if (terms.length && !terms.some(hasTerm)) answer.kind = 'adjacent';
    }
    const kind: PlanField['kind'] = item.isCombobox ? 'select' : 'text';
    if (!answer || !answer.answer || (answer.kind !== 'hypothetical' && answer.kind !== 'have')) {
      const reason = answer?.kind === 'adjacent' ? 'You have related but not direct experience.' : answer?.kind === 'none' ? 'Your profile shows no experience with this.' : 'Needs a fact that is not in your profile.';
      needsUser.push({
        label: item.label, reason, selector: item.selector,
        kind: item.options.length || item.isCombobox ? 'select' : 'text',
        options: item.options,
        ...(answer?.honest ? { honest: answer.honest } : {}),
        ...(answer?.stretch ? { stretch: answer.stretch } : {}),
      });
      continue;
    }
    const value = item.options.length ? (pick(item.options, answer.answer) || answer.answer) : answer.answer;
    fields.push({ selector: item.selector, kind, value, label: item.label, source: 'llm' });
  }
  return { fields, needsUser };
}

export async function buildGreenhousePlan(jobUrl: string, profile: CandidateProfile, llm: RoleLlm | null, request: typeof fetch = fetch): Promise<FormPlan & { company: string; title: string }> {
  const ids = parseGreenhouseUrl(jobUrl);
  if (!ids) throw new Error('Not a Greenhouse job URL.');
  const response = await request(`https://boards-api.greenhouse.io/v1/boards/${encodeURIComponent(ids.token)}/jobs/${encodeURIComponent(ids.jobId)}?questions=true`);
  if (!response.ok) throw new Error(`Greenhouse form API HTTP ${response.status}`);
  const job = await response.json() as { title?: string; company_name?: string; questions?: GhQuestion[]; location_questions?: GhQuestion[]; location?: { name?: string } };
  const jobInIndia = INDIA.test(job.location?.name ?? '');
  const company = job.company_name ?? ids.token;
  const [first = '', ...rest] = profile.fullName.trim().split(/\s+/);
  const fields: PlanField[] = [];
  const needsUser: FormPlan['needsUser'] = [];
  const skipped: string[] = [];
  const pending: PendingQuestion[] = [];

  for (const question of [...(job.questions ?? []), ...(job.location_questions ?? [])]) {
    const label = question.label.replace(/\s+/g, ' ').trim();
    const field = question.fields[0];
    if (!field || field.type === 'input_hidden') continue;
    const selector = `#${CSS_escape(field.name)}`;
    const options = (field.values ?? []).map(value => value.label);
    const add = (value: string | boolean, kind: PlanField['kind'], source: PlanField['source']) => fields.push({ selector, kind, value, label, source });
    switch (field.name) {
      case 'first_name': add(first, 'text', 'profile'); continue;
      case 'last_name': add(rest.join(' '), 'text', 'profile'); continue;
      case 'preferred_name': skipped.push(label); continue;
      case 'email': add(profile.email, 'text', 'profile'); continue;
      case 'phone': add(greenhousePhone(profile.phone), 'text', 'profile'); continue;
      case 'resume': add('resume', 'file', 'profile'); continue;
      case 'cover_letter': if (question.required) needsUser.push({ label, reason: 'Cover letter is required — draft one or upload a file.' }); else skipped.push(label); continue;
      default: break;
    }
    if (field.type === 'input_file') { if (question.required) needsUser.push({ label, reason: 'Required file upload.' }); else skipped.push(label); continue; }
    if (field.type.startsWith('multi_value')) {
      const rule = ruleAnswer(label, options, profile, company, jobInIndia);
      if (rule) { add(rule, 'select', 'rule'); continue; }
    } else {
      const rule = textRule(label, profile);
      if (rule) { add(rule, 'text', 'rule'); continue; }
    }
    if (!question.required && field.type !== 'multi_value_single_select') { skipped.push(label); continue; }
    pending.push({ selector, label, options, isCombobox: field.type.startsWith('multi_value') });
  }

  const resolved = await answerPendingQuestions(pending, company, profile, llm, jobInIndia);
  return { fields: [...fields, ...resolved.fields], needsUser: [...needsUser, ...resolved.needsUser], skipped, company, title: job.title ?? '' };
}

/** Match standard text/contact labels on non-Greenhouse ATS pages (Lever, Ashby, Workday, Keka, etc.). */
function standardProfileText(label: string, profile: CandidateProfile): { value: string; source: 'profile' | 'rule' } | null {
  const l = label.toLowerCase();
  const [first = '', ...rest] = profile.fullName.trim().split(/\s+/);
  if (/(first|given)\s*name/.test(l) && !/preferred/.test(l)) return { value: first, source: 'profile' };
  if (/(last|family)\s*name|surname/.test(l)) return { value: rest.join(' '), source: 'profile' };
  if (/^(full\s*)?name\b/.test(l) && !/company|employer|preferred|file/.test(l)) return { value: profile.fullName.trim(), source: 'profile' };
  if (/^legal\s*(full\s*)?name\b/.test(l)) return { value: profile.fullName.trim(), source: 'profile' };
  if (/^preferred\s*(first\s*)?name\b/.test(l)) return { value: first, source: 'profile' };
  if (/\be[- ]?mail\b/.test(l)) return { value: profile.email, source: 'profile' };
  if (/\b(phone|mobile|telephone|contact number)\b/.test(l)) return { value: greenhousePhone(profile.phone), source: 'profile' };
  const rule = textRule(label, profile);
  return rule ? { value: rule, source: 'rule' } : null;
}

/**
 * Generic one-call form planner built from `read_page` lines (works on Lever, Ashby, Workday,
 * SmartRecruiters, Keka, Recruitee and custom forms). Standard fields use deterministic rules;
 * required custom questions are batched into a single LLM call.
 */
export async function buildDomFormPlan(
  pageText: string,
  profile: CandidateProfile,
  llm: RoleLlm | null,
  companyHint = '',
): Promise<FormPlan & { company: string; url: string }> {
  const url = pageText.match(/^URL:\s*(\S+)/m)?.[1] ?? '';
  const title = pageText.match(/^Title:\s*(.+)$/m)?.[1]?.trim() ?? '';
  const company = companyHint.trim()
    || title.match(/\bat\s+([^|\-–—]+)/i)?.[1]?.trim()
    || (() => { try { return new URL(url).hostname.replace(/^www\./, ''); } catch { return ''; } })();

  const fields: PlanField[] = [];
  const needsUser: NeedsUser[] = [];
  const skipped: string[] = [];
  const pending: PendingQuestion[] = [];
  // Only the page title and headings count: body text often names offices the job is not in.
  const jobInIndia = INDIA.test([title, ...pageText.split('\n').filter(line => line.startsWith('# '))].join(' '));

  // Radio/checkbox questions are listed as a "Question:" line with their options indented below it.
  const lines = pageText.split('\n');
  for (const [index, line] of lines.entries()) {
    const question = line.match(/^Question: "(.*)" \(required, [^,]+, not answered\)/)?.[1];
    if (!question) continue;
    const choices: Array<{ ref: string; label: string }> = [];
    for (const next of lines.slice(index + 1)) {
      const choice = next.match(new RegExp(`^\\s+(${REF_SOURCE})\\s+\\S+\\s+"([^"]*)"`));
      if (!choice) break;
      choices.push({ ref: choice[1]!, label: choice[2]! });
    }
    const rule = ruleAnswer(question, choices.map(choice => choice.label), profile, company, jobInIndia);
    const chosen = rule ? choices.find(choice => choice.label === rule) : undefined;
    if (chosen) fields.push({ selector: `[data-asterick-ref="${chosen.ref}"]`, kind: 'check', value: true, label: `${question} -> ${chosen.label}`, source: 'rule' });
    else needsUser.push({ label: question, reason: `Required choice (${choices.map(choice => `${choice.ref} ${choice.label}`).join(', ')}).` });
  }

  for (const line of lines) {
    const match = line.match(new RegExp(`^(${REF_SOURCE})\\s+(\\S+)\\s+"([^"]*)"(.*)$`));
    if (!match) continue;
    const [, ref, kindRaw, labelRaw, tail] = match;
    const label = labelRaw!.replace(/\s+/g, ' ').trim();
    const kind = kindRaw!.toLowerCase();
    // Skip buttons, links, disabled controls, and passwords (fill_credential handles secrets).
    if (/^(button|a|input\[(?:submit|button|reset|password)\])|\[button\]|\[link\]/.test(kind)) continue;
    if (/\bdisabled\b/.test(tail!)) continue;

    const selector = `[data-asterick-ref="${ref}"]`;
    const required = /\brequired\b/.test(tail!);
    const checked = /\[checked\]/.test(tail!);
    const currentValue = tail!.match(/^\s*=\s*"([^"]*)"/)?.[1]?.trim() ?? '';
    const hasValue = Boolean(currentValue && !/^(select\.{0,3}|choose\.{0,3}|--+|none)$/i.test(currentValue));
    const optionsRaw = tail!.match(/\boptions:\s*(.+?)(?:\s+(?:required|disabled|focused)\b|$)/)?.[1] ?? '';
    const options = optionsRaw ? optionsRaw.split('|').map(item => item.trim()).filter(Boolean) : [];
    const l = label.toLowerCase();

    if (kind === 'input[file]') {
      if (/\b(resume|cv)\b/i.test(label) || (required && !fields.some(item => item.kind === 'file'))) {
        fields.push({ selector, kind: 'file', value: 'resume', label: label || 'Resume', source: 'profile' });
      } else if (required) {
        needsUser.push({ label: label || 'File upload', reason: 'Required file upload.' });
      } else {
        skipped.push(label || 'File upload');
      }
      continue;
    }

    if (kind === 'input[checkbox]' || kind === 'input[radio]' || kind.includes('[checkbox]') || kind.includes('[radio]')) {
      if (checked) continue;
      if (/(agree|consent|acknowledge).*(privacy|personal data|processing|terms)|privacy (notice|policy)/.test(l)) {
        fields.push({ selector, kind: 'check', value: true, label, source: 'rule' });
      } else if (required) {
        needsUser.push({ label, reason: 'Required consent or choice — confirm in the form.' });
      } else {
        skipped.push(label);
      }
      continue;
    }

    if (hasValue) continue;

    if (kind === 'select') {
      const rule = ruleAnswer(label, options, profile, company, jobInIndia);
      // Native <select> uses pageFillMany (kind: 'text') rather than custom React-Select click.
      if (rule) { fields.push({ selector, kind: 'text', value: rule, label, source: 'rule' }); continue; }
      if (!required && !options.length) { skipped.push(label); continue; }
      if (required) pending.push({ selector, label, options, isCombobox: false });
      else skipped.push(label);
      continue;
    }

    if (kind.includes('[combobox]')) {
      if (/^(current )?(location|city)\b/.test(l) && profile.location) {
        fields.push({ selector, kind: 'select', value: profile.location.split(',')[0]!.trim(), label, source: 'profile' });
        continue;
      }
      const isStandardOptionQuestion = /country|state|sponsor|authori[sz]ed|relocat|worked.*before|employed.*before|privacy|gender|disab|veteran|race|how did you hear|18 years/i.test(l);
      if (isStandardOptionQuestion) {
        const guessOptions = /yes|no/i.test(l) ? ['Yes', 'No'] : ['Yes', 'No', 'India', answerFor(profile, 'state') || 'Karnataka', 'Prefer not to say'];
        const rule = ruleAnswer(label, guessOptions, profile, company, jobInIndia);
        if (rule) { fields.push({ selector, kind: 'select', value: rule, label, source: 'rule' }); continue; }
      }
      if (required) needsUser.push({ label, reason: 'Custom dropdown — pick its option directly with select_option.', selector, kind: 'select' });
      else skipped.push(label);
      continue;
    }

    // Text inputs and textareas.
    const standard = standardProfileText(label, profile);
    if (standard?.value) {
      fields.push({ selector, kind: 'text', value: standard.value, label, source: standard.source });
      continue;
    }
    if (!required) { skipped.push(label); continue; }
    if (/(cover\s*letter|why.*want|why.*company)/i.test(l)) {
      pending.push({ selector, label, options: [], isCombobox: false });
    } else {
      pending.push({ selector, label, options: [], isCombobox: false });
    }
  }

  // Some sites (Lever) show only an "Attach resume" link or button; the real file input is hidden behind it.
  const attach = lines.map(line => line.match(new RegExp(`^(${REF_SOURCE})\\s+(?:a|button)\\s+"([^"]*(?:attach|upload) (?:your )?(?:resume|cv)[^"]*)"`, 'i'))).find(Boolean);
  if (attach && !fields.some(item => item.kind === 'file')) {
    fields.push({ selector: `[data-asterick-ref="${attach[1]}"]`, kind: 'file', value: 'resume', label: attach[2]!, source: 'profile' });
  }

  const resolved = await answerPendingQuestions(pending, company, profile, llm, jobInIndia);
  return { fields: [...fields, ...resolved.fields], needsUser: [...needsUser, ...resolved.needsUser], skipped, company, url };
}

/** Minimal CSS.escape for ids like question_123 (Node has no CSS global). */
function CSS_escape(value: string) { return value.replace(/[^a-zA-Z0-9_-]/g, char => `\\${char}`); }
