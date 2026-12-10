import { useEffect, useRef, useState } from 'react';
import { clearActivity } from '../../lib/activity';
import { plural } from './format';
import { CallerRow } from './CallerRow';
import { useActivity, useActiveUrl, useAgentTabs, useAllowedSites, useBridge, useCallers, useControl, useEngine, useNow, useRequests, useSiteAccess } from './data';
import { Footer } from './Footer';
import { Header, SystemStrip } from './Header';
import { buildNeeds, buildOwners, sortActive, type OwnerView } from './model';
import { NeedsYou } from './NeedsYou';
import { ThisSite } from './ThisSite';
import { Button } from './ui';

const RECENT_SHOWN = 8;
const BUSY = ['working', 'waiting', 'needs-you'];

function EmptyActive({ paused, state }: { paused: boolean; state: string | undefined }) {
  if (paused) return <div className="empty-state"><p className="empty-title">Paused.</p><p>Calls are turned away until you resume.</p></div>;
  if (state === 'offline' || state === 'replaced') return <div className="empty-state"><p className="empty-title">No agent can reach this browser.</p></div>;
  return <div className="empty-state"><p className="empty-title">Nothing is using your browser.</p><p>Agents that connect show up here.</p></div>;
}

export function App() {
  const now = useNow();
  const bridge = useBridge();
  const control = useControl();
  const callers = useCallers();
  const activity = useActivity();
  const requests = useRequests();
  const connected = bridge?.state === 'connected';
  const engine = useEngine(connected);
  const tabs = useAgentTabs();
  const sites = useAllowedSites();
  const activeUrl = useActiveUrl();
  const siteAccess = useSiteAccess();
  // undefined: nothing chosen yet, so a lone busy caller opens by itself; null: the user closed it.
  const [chosen, setChosen] = useState<string | null | undefined>();
  const [showAllRecent, setShowAllRecent] = useState(false);
  const [clearing, setClearing] = useState(false);

  const loading = !bridge || !control || !callers || !activity || !requests;
  const needs = loading ? [] : buildNeeds(engine.interactions, requests, now);
  const views = loading ? [] : buildOwners({ now, callers, live: activity.live, history: activity.history, control, runs: engine.runs, needs, engineUp: connected });
  const active = sortActive(views.filter(view => view.active));
  const recent = views.filter(view => !view.active).sort((a, b) => b.lastAt - a.lastAt);
  const busy = active.filter(view => view.status && BUSY.includes(view.status));
  const autoOpen = busy.length === 1 ? busy[0]!.owner : null;
  const isOpen = (owner: string) => (chosen === undefined ? autoOpen === owner : chosen === owner);

  const previousNeeds = useRef(0);
  useEffect(() => {
    document.title = needs.length ? `(${needs.length}) Comma` : 'Comma';
    if (needs.length > previousNeeds.current) window.scrollTo({ top: 0 });
    previousNeeds.current = needs.length;
  }, [needs.length]);

  const lastHost = (owner: string) => [...(views.find(view => view.owner === owner)?.steps ?? [])].reverse().find(step => step.host)?.host ?? '';
  const row = (view: OwnerView, mode: 'active' | 'recent') => <CallerRow key={view.owner} view={view} now={now} mode={mode} tabs={tabs} seen={activity?.seen[view.owner]} open={isOpen(view.owner)} onToggle={() => setChosen(isOpen(view.owner) ? null : view.owner)} />;

  return <main>
    <Header bridge={bridge} pausedAll={control?.pausedAll ?? false} needsCount={needs.length} />
    <SystemStrip bridge={bridge} pausedAll={control?.pausedAll ?? false} siteAccess={siteAccess} />

    <div className="live" id="needs-you" aria-live="polite">
      {callers && needs.length > 0 && <NeedsYou needs={needs} callers={callers} tabs={tabs} now={now} hostOf={lastHost} onAnswered={engine.answered} />}
    </div>

    <section className="section">
      <div className="section-head"><h2 className="section-label">Active</h2>{active.length > 1 && <span className="mono faint">{active.length}</span>}</div>
      {loading ? <div className="stack"><div className="skeleton skeleton-row" /><div className="skeleton skeleton-row" /></div>
        : active.length ? <div className="stack">{active.map(view => row(view, 'active'))}</div>
          : <EmptyActive paused={control.pausedAll} state={bridge.state} />}
    </section>

    <ThisSite url={activeUrl} sites={sites ?? {}} now={now} />

    {recent.length > 0 && <section className="section">
      <div className="section-head">
        <h2 className="section-label">Recent</h2>
        {clearing
          ? <span className="confirm"><span>Clear all history?</span><Button onClick={() => setClearing(false)}>Cancel</Button><Button variant="primary" onClick={() => { setClearing(false); void clearActivity(); }}>Clear</Button></span>
          : <Button variant="ghost" onClick={() => setClearing(true)}>Clear</Button>}
      </div>
      <div className="stack">{(showAllRecent ? recent : recent.slice(0, RECENT_SHOWN)).map(view => row(view, 'recent'))}</div>
      {recent.length > RECENT_SHOWN && !showAllRecent && <Button variant="ghost" onClick={() => setShowAllRecent(true)}>Show all {plural(recent.length, 'caller')}</Button>}
    </section>}

    <Footer tabs={tabs} callers={callers ?? {}} />
  </main>;
}
