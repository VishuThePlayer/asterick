'use client';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { api } from './api';
import { Chat } from './Chat';
import { Jobs } from './Jobs';
import { LiveAgents } from './LiveAgents';
import { ProfileView } from './Profile';
import { Runs } from './Runs';
import { SettingsView } from './Settings';
import { Tracker } from './Tracker';
import { Icon, ToastProvider, type IconName, type Intent } from './ui';

const VIEWS = [
  { id: 'chat', label: 'Chat', hint: 'Ask, plan, delegate' },
  { id: 'jobs', label: 'Jobs', hint: 'Discover & shortlist' },
  { id: 'tracker', label: 'Tracker', hint: 'Pipeline & follow-ups' },
  { id: 'runs', label: 'Agent runs', hint: 'Live browser agent logs' },
  { id: 'profile', label: 'Profile', hint: 'Resume, answers, memory' },
  { id: 'settings', label: 'Settings', hint: 'LLMs, search, agent' },
] as const;
type ViewId = typeof VIEWS[number]['id'];

type Health = { ok: boolean; extensionConnected: boolean };
type Command = { id: string; label: string; hint: string; icon: IconName; group: string; run: () => void };

function CommandPalette({ commands, onClose }: { commands: Command[]; onClose: () => void }) {
  const [query, setQuery] = useState('');
  const [index, setIndex] = useState(0);
  const matches = useMemo(() => {
    const needle = query.trim().toLowerCase();
    return needle ? commands.filter(command => `${command.label} ${command.hint}`.toLowerCase().includes(needle)) : commands;
  }, [commands, query]);
  const selected = matches[Math.min(index, matches.length - 1)];

  const onKeyDown = (event: React.KeyboardEvent) => {
    if (event.key === 'Escape') { event.preventDefault(); onClose(); }
    else if (event.key === 'ArrowDown') { event.preventDefault(); setIndex(value => matches.length ? (Math.min(value, matches.length - 1) + 1) % matches.length : 0); }
    else if (event.key === 'ArrowUp') { event.preventDefault(); setIndex(value => matches.length ? (Math.min(value, matches.length - 1) - 1 + matches.length) % matches.length : 0); }
    else if (event.key === 'Enter') { event.preventDefault(); if (selected) { onClose(); selected.run(); } }
    else if (event.key === 'Tab') event.preventDefault();
  };

  return <div className="palette-backdrop" onMouseDown={onClose}>
    <div className="palette" role="dialog" aria-modal="true" aria-label="Command palette" onMouseDown={event => event.stopPropagation()} onKeyDown={onKeyDown}>
      <div className="palette-search">
        <Icon name="search" />
        <input autoFocus value={query} placeholder="Type a command or view…" aria-label="Search commands" role="combobox" aria-expanded="true" aria-controls="palette-list"
          aria-activedescendant={selected ? `cmd-${selected.id}` : undefined}
          onChange={event => { setQuery(event.target.value); setIndex(0); }} />
        <kbd>Esc</kbd>
      </div>
      <div className="palette-list" id="palette-list" role="listbox" aria-label="Commands">
        {matches.map((command, position) => <div key={command.id} role="presentation">
          {(position === 0 || matches[position - 1]!.group !== command.group) && <p className="palette-group" role="presentation">{command.group}</p>}
          <div id={`cmd-${command.id}`} role="option" aria-selected={command === selected} className={command === selected ? 'palette-item selected' : 'palette-item'}
            onMouseMove={() => setIndex(position)} onClick={() => { onClose(); command.run(); }}>
            <Icon name={command.icon} /><span>{command.label}</span><span className="palette-hint">{command.hint}</span>
          </div>
        </div>)}
        {!matches.length && <p className="palette-none">No matching commands.</p>}
      </div>
    </div>
  </div>;
}

export default function Home() {
  const [view, setView] = useState<ViewId>('chat');
  const [health, setHealth] = useState<Health | null>(null);
  const [llm, setLlm] = useState<{ groq: string; local: string } | null>(null);
  const [palette, setPalette] = useState(false);
  const [intent, setIntent] = useState<Intent>(null);
  const [mac, setMac] = useState(false);
  const [dockOpen, setDockOpen] = useState(false);
  const returnFocus = useRef<HTMLElement | null>(null);

  useEffect(() => {
    const fromHash = () => {
      const saved = window.location.hash.slice(1) as ViewId;
      if (VIEWS.some(item => item.id === saved)) setView(saved);
    };
    fromHash();
    window.addEventListener('hashchange', fromHash);
    const tick = () => {
      void api<Health>('/health', {}, { quiet: true }).then(setHealth).catch(() => setHealth(null));
      void api<{ groq: string; local: string }>('/v1/llm/status', {}, { quiet: true }).then(setLlm).catch(() => setLlm(null));
    };
    tick();
    const id = setInterval(tick, 5000);
    return () => { clearInterval(id); window.removeEventListener('hashchange', fromHash); };
  }, []);

  const openPalette = useCallback(() => { returnFocus.current = document.activeElement as HTMLElement | null; setPalette(true); }, []);
  const closePalette = useCallback(() => { setPalette(false); returnFocus.current?.focus?.(); }, []);
  useEffect(() => {
    setMac(/mac|iphone|ipad/i.test(navigator.platform));
    const onKey = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') {
        event.preventDefault();
        if (!document.querySelector('.palette')) returnFocus.current = document.activeElement as HTMLElement | null;
        setPalette(current => !current);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const go = (id: ViewId) => { setView(id); window.location.hash = id; };
  const current = VIEWS.find(item => item.id === view)!;
  const clearIntent = useCallback(() => setIntent(null), []);
  const commands: Command[] = [
    { id: 'new-chat', label: 'New chat', hint: 'Start a fresh conversation', icon: 'plus', group: 'Actions', run: () => { go('chat'); setIntent({ name: 'new-chat', n: Date.now() }); } },
    { id: 'find-jobs', label: 'Find jobs', hint: 'Run discovery with the Jobs form filters', icon: 'search', group: 'Actions', run: () => { go('jobs'); setIntent({ name: 'find-jobs', n: Date.now() }); } },
    ...VIEWS.map(item => ({ id: `go-${item.id}`, label: `Go to ${item.label}`, hint: item.hint, icon: item.id as IconName, group: 'Views', run: () => go(item.id) })),
  ];
  const llmState = llm?.groq === 'ready' ? 'ok' : llm?.local?.startsWith('configured') ? 'warn' : 'bad';

  return <ToastProvider>
    <main className={health ? 'workspace' : 'workspace offline'}>
      <aside className="rail">
        <a className="brand" href="#chat" onClick={event => { event.preventDefault(); go('chat'); }}><span aria-hidden="true" />applyer</a>
        <p className="eyebrow">Job search agent</p>
        <nav aria-label="Views">{VIEWS.map((item, position) => <a key={item.id} href={`#${item.id}`} className={item.id === view ? 'active' : ''} aria-current={item.id === view ? 'page' : undefined}
          onClick={event => { event.preventDefault(); go(item.id); }}><span className="nav-n" aria-hidden="true">{String(position + 1).padStart(2, '0')}</span><span className="nav-l">{item.label}</span><span className="nav-s" aria-hidden="true">{item.id === 'runs' ? 'Runs' : item.label}</span></a>)}</nav>
        <div className="rail-footer">
          <div><i className={health ? 'dot ok' : 'dot bad'} />API <b>{health ? 'online' : 'offline'}</b></div>
          <div><i className={health?.extensionConnected ? 'dot ok' : 'dot warn'} />Extension <b>{health?.extensionConnected ? 'connected' : 'not connected'}</b></div>
          <div><i className={`dot ${llmState}`} />LLM <b>{llm?.groq === 'ready' ? 'Groq' : llm?.local?.startsWith('configured') ? 'local' : 'none'}</b></div>
        </div>
      </aside>
      <section className="content">
        <header className="topbar">
          <div className="crumbs"><span className="crumb-root">applyer</span><span className="crumb-sep" aria-hidden="true">/</span><h1>{current.label}</h1><span className="crumb-hint">{current.hint}</span></div>
          <div className="topbar-actions">
            <LiveAgents onOpenChange={setDockOpen} />
            <span className={health ? 'pill tone-success' : 'pill tone-danger'}>{health ? 'API online' : 'API offline'}</span>
            <button type="button" className="palette-trigger" onClick={openPalette} aria-haspopup="dialog" aria-label="Open command palette">
              <Icon name="search" size={14} /><span>Jump to…</span><kbd>{mac ? '⌘K' : 'Ctrl K'}</kbd>
            </button>
          </div>
        </header>
        {!health && <p className="banner" role="status"><Icon name="offline" /><span>The local API is offline. In the applyer folder run <code>pnpm dev</code>.</span></p>}
        <div className={view === 'chat' ? 'view view-chat' : 'view'}>
          <div className="chat-keep" hidden={view !== 'chat'} inert={view !== 'chat'}><Chat intent={intent} onIntent={clearIntent} visible={view === 'chat'} dockOpen={dockOpen} /></div>
          {view === 'jobs' && <Jobs intent={intent} onIntent={clearIntent} />}
          {view === 'tracker' && <Tracker />}
          {view === 'runs' && <Runs />}
          {view === 'profile' && <ProfileView />}
          {view === 'settings' && <SettingsView />}
        </div>
      </section>
      {palette && <CommandPalette commands={commands} onClose={closePalette} />}
    </main>
  </ToastProvider>;
}
