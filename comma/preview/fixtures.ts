import type { ActivityEntry } from '../lib/activity';
import type { CallerRecord } from '../lib/callers';
import type { CommaRequest } from '../lib/requests';
import type { Interaction, RunSummary } from '../lib/engine';
import type { BridgeState } from '../lib/bridge-state';

export type Scenario = {
  local: Record<string, unknown>;
  session: Record<string, unknown>;
  activeUrl: string;
  activeTitle: string;
  /** Selectors the boot script clicks in order, then shift-clicks, once the panel has rendered. */
  click?: string[];
  shiftClick?: string;
  siteAccess: boolean;
  openTabs: number[];
  peek: { state: 'ok' | 'no-tab' | 'background'; image?: string };
  /** Null: the engine does not answer. */
  engine: { interactions: Interaction[]; runs: RunSummary[] } | null;
};

const SEC = 1000, MIN = 60 * SEC;
const ASTERICK = 'caller:asterick', AUTO = 'caller:asterick-auto', RUN = 'run_8f3a21c4', SCOUT = 'caller:research-scout';

/** A stand-in for the page capture: a plain article layout. */
const page = `data:image/svg+xml,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" width="640" height="360"><rect width="640" height="360" fill="#fff"/><rect x="40" y="36" width="360" height="22" fill="#222"/><rect x="40" y="72" width="200" height="12" fill="#999"/><rect x="40" y="110" width="560" height="10" fill="#ccc"/><rect x="40" y="132" width="540" height="10" fill="#ccc"/><rect x="40" y="154" width="560" height="10" fill="#ccc"/><rect x="40" y="176" width="480" height="10" fill="#ccc"/><rect x="40" y="220" width="560" height="100" fill="#e6eef8"/></svg>`)}`;

type Done = { tool: string; verb: string; target: string; host: string; ago: number; took: number; chars: number; outcome?: string; ok?: boolean };

function build(now: number, o: {
  bridge?: BridgeState; callers?: Array<Partial<CallerRecord> & { owner: string }>; live?: Record<string, Array<Partial<ActivityEntry> & Pick<ActivityEntry, 'tool' | 'verb' | 'target' | 'host'>>>;
  history?: Array<Done & { owner: string }>; requests?: Array<Omit<CommaRequest, 'id' | 'count' | 'at'> & { count?: number; ago: number }>;
  engine?: Scenario['engine']; tabs?: Array<{ owner: string; url: string; title: string }>; sites?: Record<string, number | null>;
  activeUrl?: string; peek?: Scenario['peek']; seen?: Record<string, unknown>; click?: string[]; shiftClick?: string;
}): Scenario {
  const bridge = o.bridge ?? 'connected';
  const activeUrl = o.activeUrl ?? 'https://en.wikipedia.org/wiki/Comma';
  let id = 0;
  const tabs = (o.tabs ?? []).map((tab, i) => ({ key: `t${i}`, tabId: i + 10, url: tab.url, title: tab.title, purpose: 'reading', lastUsed: new Date(now - 20 * SEC).toISOString(), runId: tab.owner, runTitle: '', openedAt: new Date(now - 10 * MIN).toISOString() }));
  const live = Object.fromEntries(Object.entries(o.live ?? {}).map(([owner, entries]) => [owner, entries.map(entry => ({ id: `live${++id}`, owner, queuedAt: now - 5 * SEC, ...entry }))]));
  // The log is kept newest first, whatever order a scenario lists its history in.
  const history: ActivityEntry[] = (o.history ?? []).map(h => ({ id: `h${++id}`, owner: h.owner, tool: h.tool, verb: h.verb, target: h.target, host: h.host, queuedAt: now - h.ago - h.took, startedAt: now - h.ago - h.took, endedAt: now - h.ago, ok: h.ok ?? true, chars: h.chars, ...(h.outcome ? { outcome: h.outcome } : {}) })).sort((a, b) => (b.endedAt ?? 0) - (a.endedAt ?? 0));
  const callers = Object.fromEntries((o.callers ?? []).map(c => {
    const own = history.filter(h => h.owner === c.owner);
    const record: CallerRecord = { kind: c.owner.startsWith('caller:') ? 'caller' : 'run', title: '', firstSeen: now - 40 * MIN, lastSeen: now - 5 * SEC, calls: own.length, chars: own.reduce((n, h) => n + (h.chars ?? 0), 0), turnedAway: 0, acknowledged: true, ...c };
    return [c.owner, record];
  }));
  const requests: CommaRequest[] = (o.requests ?? []).map(({ ago, count, ...r }) => ({ id: `req${++id}`, count: count ?? 1, ...r, at: now - ago }));
  return {
    local: { commaCallers: callers, commaActivity: history, commaRequests: requests, applyerAllowedSites: o.sites ?? { 'boards.greenhouse.io': null }, applyerAgentTabs: { tabs, current: Object.fromEntries(tabs.map(t => [t.runId, t.key])) } },
    session: { applyerBridge: { state: bridge, since: now - 12 * MIN }, commaNow: live, commaSeen: o.seen ?? {} },
    activeUrl,
    activeTitle: new URL(activeUrl).hostname,
    ...(o.click ? { click: o.click } : {}),
    ...(o.shiftClick ? { shiftClick: o.shiftClick } : {}),
    siteAccess: true,
    openTabs: tabs.map(t => t.tabId),
    peek: o.peek ?? { state: 'ok', image: page },
    engine: o.engine === undefined ? (bridge === 'connected' ? { interactions: [], runs: [] } : null) : o.engine,
  };
}

const article = { tool: 'read_article', verb: 'Reading article', target: 'theverge.com/2026/12/3/ai-agents-in-the-browser', host: 'theverge.com' };
const asterickHistory: Array<Done & { owner: string }> = [
  { owner: ASTERICK, tool: 'web_search', verb: 'Searched', target: '"senior platform engineer remote india"', host: 'duckduckgo.com', ago: 95 * SEC, took: 2400, chars: 4180, outcome: '10 results' },
  { owner: ASTERICK, tool: 'navigate', verb: 'Opened', target: 'theverge.com/2026/12/3/ai-agents-in-the-browser', host: 'theverge.com', ago: 41 * SEC, took: 1900, chars: 612, outcome: 'AI agents are moving into the browser' },
];

const JOB_URL = 'https://boards.greenhouse.io/stripe/jobs/5731204';

function needsYou(now: number, only: 'all' | 'question' | 'site'): Scenario {
  const question: Interaction = { runId: RUN, runTitle: 'Apply: Senior Backend Engineer at Ramp', id: 'int_71', kind: 'question', createdAt: new Date(now - 90 * SEC).toISOString(), prompt: 'Ramp asks for your preferred work location. Which should I use?\n1) Remote (India): matches your profile and the posting allows it.\n2) New York hub: relocation is unpaid.\n3) Skip the question: the field is optional.' };
  const requests = [
    { kind: 'new-caller' as const, owner: SCOUT, host: '', ago: 38 * SEC },
    { kind: 'submit' as const, owner: ASTERICK, host: 'boards.greenhouse.io', label: 'Submit application', ago: 12 * SEC },
    { kind: 'site' as const, owner: ASTERICK, host: 'jobs.lever.co', ago: 3 * MIN, count: 3 },
  ];
  return build(now, {
    callers: [{ owner: ASTERICK, calls: 17, chars: 70_100 }, { owner: RUN, kind: 'run', title: 'Apply: Senior Backend Engineer at Ramp', calls: 12, chars: 38_000 }, { owner: SCOUT, acknowledged: false, calls: 1, chars: 2_100, firstSeen: now - 40 * SEC }],
    history: [...asterickHistory, { owner: RUN, tool: 'fill_form', verb: 'Filled', target: '12 fields', host: 'jobs.lever.co', ago: 30 * SEC, took: 2600, chars: 505 }, { owner: SCOUT, tool: 'read_page', verb: 'Read', target: 'docs.anthropic.com/en/docs/agents', host: 'docs.anthropic.com', ago: 40 * SEC, took: 1300, chars: 2100 }],
    live: { [ASTERICK]: [{ tool: 'click', verb: 'Clicking', target: '"Submit application"', host: 'boards.greenhouse.io', startedAt: now - 41 * SEC }] },
    requests: only === 'all' ? requests : only === 'site' ? requests.filter(request => request.kind === 'site') : [],
    engine: {
      interactions: only === 'site' ? [] : [question],
      runs: [{ id: RUN, kind: 'apply', title: 'Apply: Senior Backend Engineer at Ramp', status: 'waiting', result: '' }],
    },
    tabs: [{ owner: ASTERICK, url: 'https://boards.greenhouse.io/stripe/jobs/5731204', title: 'Senior Platform Engineer - Stripe' }],
    activeUrl: 'https://jobs.lever.co/ramp/0b6c2e91-4f7a',
  });
}

export const SCENARIOS = {
  idle: (now: number) => build(now, {}),

  'busy-one': (now: number) => build(now, {
    callers: [{ owner: ASTERICK, calls: 14, chars: 61_200 }], history: asterickHistory,
    live: { [ASTERICK]: [{ ...article, startedAt: now - 9 * SEC }] },
    tabs: [{ owner: ASTERICK, url: 'https://www.theverge.com/2026/12/3/ai-agents-in-the-browser', title: 'AI agents are moving into the browser - The Verge' }],
  }),

  'busy-many': (now: number) => build(now, {
    callers: [{ owner: ASTERICK, calls: 22, chars: 88_400 }, { owner: AUTO, calls: 9, chars: 31_050 }, { owner: RUN, kind: 'run', title: 'Apply: Staff Engineer at Linear', calls: 11, chars: 40_900 }, { owner: SCOUT, calls: 6, chars: 12_300, lastSeen: now - 25 * MIN }],
    history: [...asterickHistory,
      { owner: AUTO, tool: 'x_read_timeline', verb: 'Read X', target: 'x.com/home', host: 'x.com', ago: 70 * SEC, took: 3100, chars: 9600, outcome: '24 posts' },
      { owner: RUN, tool: 'navigate', verb: 'Opened', target: 'jobs.ashbyhq.com/linear/4c1e9d2a', host: 'jobs.ashbyhq.com', ago: 50 * SEC, took: 2200, chars: 840, outcome: 'Staff Engineer, Sync - Linear' },
      { owner: RUN, tool: 'fill_form', verb: 'Filled', target: '9 fields', host: 'jobs.ashbyhq.com', ago: 20 * SEC, took: 1800, chars: 410 },
      { owner: SCOUT, tool: 'web_search', verb: 'Searched', target: '"vitest browser mode playwright"', host: 'duckduckgo.com', ago: 24 * MIN, took: 2100, chars: 3300, outcome: '10 results' }],
    live: {
      [ASTERICK]: [{ ...article, startedAt: now - 31 * SEC }],
      [AUTO]: [{ tool: 'x_read_timeline', verb: 'Reading X', target: 'x.com/home', host: 'x.com', startedAt: now - 4 * SEC, waitUntil: now + 38 * SEC }, { tool: 'x_read_timeline', verb: 'Reading X', target: 'x.com/notifications', host: 'x.com' }],
      [RUN]: [{ tool: 'upload_resume', verb: 'Attaching', target: 'a file', host: 'jobs.ashbyhq.com', startedAt: now - 2 * SEC }],
    },
    engine: { interactions: [], runs: [{ id: RUN, kind: 'apply', title: 'Apply: Staff Engineer at Linear', status: 'running', result: '' }] },
    tabs: [{ owner: ASTERICK, url: 'https://www.theverge.com/2026/12/3/ai-agents-in-the-browser', title: 'AI agents are moving into the browser - The Verge' }, { owner: RUN, url: 'https://jobs.ashbyhq.com/linear/4c1e9d2a', title: 'Staff Engineer, Sync - Linear' }],
    peek: { state: 'background' },
  }),

  'needs-you': (now: number) => needsYou(now, 'all'),
  'needs-question': (now: number) => needsYou(now, 'question'),
  'needs-site': (now: number) => needsYou(now, 'site'),

  // Narrowest header: badge, "Connecting…" and both buttons. Shot with --width=320.
  connecting: (now: number) => build(now, { bridge: 'connecting', requests: [{ kind: 'site', owner: ASTERICK, host: 'jobs.lever.co', ago: 3 * MIN }] }),

  'on-job-page': (now: number) => build(now, { activeUrl: JOB_URL }),
  'run-popover': (now: number) => build(now, { click: ['.run-btn'] }),
  'run-started': (now: number) => build(now, { activeUrl: JOB_URL, click: ['.run-btn'] }),

  offline: (now: number) => build(now, {
    bridge: 'offline', callers: [{ owner: ASTERICK, calls: 14, chars: 61_200, lastSeen: now - 7 * MIN }],
    history: asterickHistory.map(h => ({ ...h, ago: h.ago + 7 * MIN })),
  }),

  replaced: (now: number) => build(now, { bridge: 'replaced' }),
} satisfies Record<string, (now: number) => Scenario>;

export type ScenarioName = keyof typeof SCENARIOS;
