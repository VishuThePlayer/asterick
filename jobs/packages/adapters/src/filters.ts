import type { CandidateProfile, Fit, RawPosting } from '@asterick/shared';

const SENIOR_TITLE = /\b(senior|sr\.?|staff|principal|lead|manager|director|head|architect|vp|iii|iv)\b/i;
const NON_ENGINEERING = /\b(sales|account executive|recruiter|marketing|legal|finance|hr|designer|support specialist)\b/i;

/**
 * Years of experience a JD requires. Uses mentions that sit next to the word
 * "experience" and takes the LARGEST (the headline bar: "3+ years ... 2+ years of design"
 * means 3). Company-age phrases ("over 20 years") have no "experience" nearby and are ignored.
 */
export function minYearsRequired(text: string): number | null {
  const withContext: number[] = [];
  const any: number[] = [];
  const pattern = /(?:(?:minimum|at least|min\.?)\s*(?:of\s*)?)?(\d{1,2})\s*(?:\+|plus)?\s*(?:(?:-|–|to)\s*\d{1,2}\s*)?(?:years?|yrs?)/gi;
  for (const match of text.matchAll(pattern)) {
    const value = Number(match[1]);
    if (!(value > 0 && value <= 15)) continue;
    any.push(value);
    const index = match.index ?? 0;
    const window = text.slice(Math.max(0, index - 40), index + match[0].length + 70).toLowerCase();
    if (/experience|exp\b|hands-on|industry|professional|working/.test(window) && !/company|founded|history|legacy|over the (last|past)/.test(window)) withContext.push(value);
  }
  if (withContext.length) return Math.max(...withContext);
  return any.length ? Math.min(...any) : null;
}

export function matchesLocation(posting: RawPosting, location: string): boolean {
  if (!location.trim()) return true;
  const haystack = `${posting.location} ${posting.title}`.toLowerCase();
  const wanted = location.toLowerCase().split(/[,|/]/).map(item => item.trim()).filter(Boolean);
  const aliases: Record<string, string[]> = { bengaluru: ['bengaluru', 'bangalore', 'blr'], bangalore: ['bengaluru', 'bangalore', 'blr'], india: ['india', ', ind', 'bengaluru', 'bangalore', 'hyderabad', 'pune', 'chennai', 'mumbai', 'gurugram', 'gurgaon', 'noida', 'delhi'], remote: ['remote', 'anywhere'] };
  return wanted.some(term => (aliases[term] ?? [term]).some(alias => haystack.includes(alias)));
}

/** Words that mean the same thing in job titles. */
const SYNONYMS: string[][] = [
  ['engineer', 'developer', 'dev', 'sde', 'swe', 'programmer'],
  ['software', 'sde', 'swe', 'application', 'applications'],
  ['backend', 'back-end', 'back end', 'server', 'platform', 'api'],
  ['frontend', 'front-end', 'front end', 'ui', 'react'],
  ['full stack', 'fullstack', 'full-stack'],
  ['devops', 'sre', 'site reliability', 'infrastructure', 'cloud'],
  ['junior', 'associate', 'entry', 'graduate', 'new grad', 'sde 1', 'sde-1', 'sde i', 'engineer i', 'engineer 1'],
  ['machine learning', 'ml', 'ai'],
];
const expand = (word: string): string[] => SYNONYMS.find(group => group.includes(word)) ?? [word];

export function matchesQuery(posting: RawPosting, query: string): boolean {
  const terms = query.toLowerCase().split(/\s+OR\s+|,|\|/i).map(item => item.trim()).filter(Boolean);
  if (!terms.length) return true;
  const title = ` ${posting.title.toLowerCase().replace(/[^a-z0-9+#]+/g, ' ')} `;
  const has = (word: string) => expand(word).some(alias => title.includes(` ${alias} `) || (alias.length > 3 && title.includes(alias)));
  // Every word of a term must match (via synonyms); "full stack" is treated as one word.
  return terms.some(term => term.replace(/full[ -]stack/g, 'full stack').split(/\s+(?!stack)/).filter(Boolean).every(has));
}

/** Sources that only report a calendar day ("Posted Today"), not a timestamp. */
export const DAY_PRECISION_SOURCES = new Set(['workday', 'amazon']);

export function isAfter(posting: RawPosting, since?: string): boolean {
  if (!since) return true;
  if (!posting.postedAt) return false;
  // Day-level sources pass if posted on/after the window's calendar day (labelled approximate in the UI).
  if (DAY_PRECISION_SOURCES.has(posting.source)) return posting.postedAt.slice(0, 10) >= since.slice(0, 10);
  return posting.postedAt >= since;
}

const escapeRegExp = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** The words a skill is written as in a posting: "AWS (EC2, S3)" is "AWS"; "React.js" is also "React". */
function skillForms(skill: string): string[] {
  const base = skill.replace(/\s*\(.*?\)\s*/g, ' ').trim();
  const forms = [base];
  const bare = base.replace(/\.js$/i, '');
  if (bare !== base && bare.length >= 4 && !/^express$/i.test(bare)) forms.push(bare);
  return forms.filter(form => form.length > 1);
}

/** Whether a skill appears as a whole word: "Git" is in "Git and GitHub", not in "digital". */
export function mentionsSkill(text: string, skill: string): boolean {
  return skillForms(skill).some(form => new RegExp(`(?<![a-z0-9])${escapeRegExp(form.toLowerCase())}(?![a-z0-9])`, 'i').test(text));
}

/**
 * Cheap, deterministic fit score (no LLM). Used to shortlist before spending Groq tokens.
 * Its parts add up to exactly 100 at best (40 to start, 15 for a reachable experience bar, up to 30 for the stack at
 * 3 a skill, 15 for a target role), so a strong match no longer runs past the top and clamps: before, 50 + 15 + 30 + 10
 * gave every good job the same 100.
 */
export function ruleFit(posting: RawPosting, profile: Pick<CandidateProfile, 'skills' | 'yearsExperience' | 'targetRoles'> & { location?: string }, maxYears?: number): Fit {
  const reasons: string[] = [];
  let score = 40;
  // India-based profile → jobs outside India (and not remote) are long shots.
  const home = (profile.location ?? '').toLowerCase();
  if (/india|bengaluru|bangalore/.test(home) && posting.location && !matchesLocation(posting, 'India') && !/remote|anywhere|worldwide/i.test(posting.location)) {
    score -= 35; reasons.push(`Outside India (${posting.location.slice(0, 40)}).`);
  }
  const minYears = minYearsRequired(`${posting.title}\n${posting.description}`);
  const ceiling = maxYears ?? Math.max(2, Math.ceil(profile.yearsExperience) + 1);
  if (minYears !== null) {
    if (minYears > ceiling) { score -= 40; reasons.push(`Asks ${minYears}+ yrs (you have ~${profile.yearsExperience}).`); }
    else { score += 15; reasons.push(`Experience bar ${minYears} yrs is within reach.`); }
  }
  if (SENIOR_TITLE.test(posting.title)) { score -= 30; reasons.push('Senior/lead title.'); }
  if (NON_ENGINEERING.test(posting.title)) { score -= 40; reasons.push('Not an engineering role.'); }
  const text = `${posting.title} ${posting.description}`.toLowerCase();
  const hits = profile.skills.filter(skill => mentionsSkill(text, skill));
  if (hits.length) { score += Math.min(30, hits.length * 3); reasons.push(`Stack overlap: ${hits.slice(0, 6).join(', ')}${hits.length > 6 ? ` and ${hits.length - 6} more` : ''}.`); }
  if (profile.targetRoles.some(role => posting.title.toLowerCase().includes(role.toLowerCase()))) { score += 15; reasons.push('Matches a target role.'); }
  score = Math.max(0, Math.min(100, score));
  return { score, verdict: score >= 65 ? 'apply' : score >= 45 ? 'stretch' : 'skip', reasons, minYearsRequired: minYears, scoredBy: 'rules' };
}
