import { ChevronRight, ExternalLink, X } from 'lucide-react';
import { browser } from 'wxt/browser';
import { forgetTab } from '../../lib/agent-tabs';
import { lookOf, type CallerRecord } from '../../lib/callers';
import type { RunLabel } from '../../lib/run-start';
import { showTab, type TabView } from './tabs';
import { Button, IconButton } from './ui';

export function Footer({ tabs, callers, labels }: { tabs: TabView[]; callers: Record<string, CallerRecord>; labels: Record<string, RunLabel> }) {
  const owners = [...new Set(tabs.map(tab => tab.runId))];
  return <footer>
    {tabs.length > 0 && <details className="disclosure">
      <summary><ChevronRight aria-hidden="true" />Tabs ({tabs.length})</summary>
      {owners.map(owner => <div key={owner}>
        <p className="group-label">{lookOf(owner, callers[owner], labels[owner]).name}</p>
        <ul>{tabs.filter(tab => tab.runId === owner).map(tab => <li key={tab.key} className="list-row">
          <span className="truncate" title={tab.url}>{tab.title || tab.url}</span>
          {!tab.open && <span className="faint">closed</span>}
          <Button variant="ghost" onClick={() => showTab(tab)}>{tab.open ? 'Go' : 'Reopen'}</Button>
          <IconButton label="Forget tab" onClick={() => void forgetTab(tab.key)}><X aria-hidden="true" /></IconButton>
        </li>)}</ul>
      </div>)}
    </details>}
    <div className="footer-row">
      <Button variant="ghost" onClick={() => void browser.tabs.create({ url: 'http://localhost:3100' })}>Open Asterick<ExternalLink aria-hidden="true" /></Button>
      <span className="mono">{browser.runtime.getManifest().version}</span>
    </div>
  </footer>;
}
