import { useEffect, useState } from 'react';
import { allowSite, hostOf, removeSite, type AllowedSites } from '../../lib/allowed-sites';
import { autoDownloadHosts, setAutoDownloads } from '../../lib/downloads';
import { noWww } from '../../lib/run-start';
import { browser } from 'wxt/browser';
import { Button } from './ui';
import { ChevronRight } from 'lucide-react';

/** Under this much time left the chip warns. */
const SOON_MS = 10 * 60_000;

const minutesLeft = (until: number, now: number) => Math.max(1, Math.ceil((until - now) / 60_000));

/** The permission the user changes most: may agents click and type on the page in front of them? */
export function ThisSite({ url, sites, now }: { url: string; sites: AllowedSites; now: number }) {
  const host = hostOf(url);
  const [asking, setAsking] = useState(false);
  useEffect(() => setAsking(false), [host]);
  const until = host && host in sites && (sites[host] === null || (sites[host] ?? 0) > now) ? sites[host] : undefined;
  const timed = typeof until === 'number';
  const [downloads, setDownloads] = useState(false);
  useEffect(() => { void autoDownloadHosts(browser.storage.local).then(hosts => setDownloads(hosts.includes(host))); }, [host, until]);
  const allowed = Object.entries(sites).filter(([, expiry]) => expiry === null || expiry > now);

  const explained = 'Applies to Asterick and other outside agents. Job runs you start work on the sites they are sent to and ask before submitting.';
  const chip = !host ? <span className="chip chip-outline">Click and type: not available</span>
    : until === undefined ? <span className="chip chip-outline" title={explained}>Click and type: off</span>
      : until === null ? <span className="chip chip-accent-soft" title={explained}>Click and type: always</span>
        : <span className={`chip ${until - now < SOON_MS ? 'chip-attention' : 'chip-accent-soft'}`} title={explained}>Click and type: {minutesLeft(until, now)} min left</span>;

  return <section className="section">
    <div className="section-head"><h2 className="section-label">This site</h2></div>
    <div className="site">
      <p className="site-host">{host ? noWww(host) : 'This page'}</p>
      <div className="chips"><span className="chip chip-neutral">Read: any agent</span>{chip}</div>
      {host && (asking
        ? <div className="confirm"><span>Let agents click and type on {host} until you remove it?</span>
          <Button onClick={() => setAsking(false)}>Cancel</Button>
          <Button variant="primary" onClick={() => { setAsking(false); void allowSite(host, null); }}>Allow always</Button>
        </div>
        : <div className="row-actions">
          {until === undefined && <Button onClick={() => void allowSite(host, 60)}>Allow for 1 hour</Button>}
          {timed && <Button onClick={() => void allowSite(host, minutesLeft(until, now) + 60)}>Add 1 hour</Button>}
          {until !== null && <Button variant="ghost" onClick={() => setAsking(true)}>Always</Button>}
          {until !== undefined && <Button variant="ghost" onClick={() => void removeSite(host)}>Remove</Button>}
        </div>)}
      {host && until !== undefined && <label className="dim row-actions">
        <input type="checkbox" checked={downloads} onChange={event => { setDownloads(event.target.checked); void setAutoDownloads(browser.storage.local, host, event.target.checked); }} />
        Allow automatic downloads here (several files in a row)
      </label>}
      <p className="dim faint">{host
        ? 'Password and card fields always stay off limits.'
        : 'Only https pages can be allowed.'}</p>
    </div>
    <details className="disclosure">
      <summary><ChevronRight aria-hidden="true" />Allowed sites ({allowed.length})</summary>
      {allowed.length === 0 ? <p className="dim list-row">No sites allowed.</p> : <ul>{allowed.map(([site, expiry]) => <li key={site} className="list-row">
        <span className="truncate">{site}</span>
        <span className="mono faint">{expiry === null ? 'always' : `${minutesLeft(expiry, now)} min`}</span>
        <Button variant="ghost" onClick={() => void removeSite(site)}>Remove</Button>
      </li>)}</ul>}
    </details>
  </section>;
}
