import { Check, ChevronRight, Copy, Pause, Play } from 'lucide-react';
import { useEffect, useState, type ReactNode } from 'react';
import { browser } from 'wxt/browser';
import { pauseAll } from '../../lib/control';
import type { BridgeStatus } from '../../lib/bridge-state';
import { Button, IconButton, StatusChip, type Status } from './ui';

const CONNECTION: Record<BridgeStatus['state'], { status: Status; label: string; dot: string }> = {
  connected: { status: 'idle', label: 'Connected', dot: 'status-connected' },
  connecting: { status: 'working', label: 'Connecting…', dot: 'status-running' },
  offline: { status: 'failed', label: 'Offline', dot: 'status-offline' },
  replaced: { status: 'needs-you', label: 'Standing by', dot: 'status-needs-you' },
};

export function Header({ bridge, pausedAll, needsCount, children }: { bridge: BridgeStatus | undefined; pausedAll: boolean; needsCount: number; /** The Run button: first in the cluster, so it can come and go without moving the rest. */ children?: ReactNode }) {
  const connection = CONNECTION[bridge?.state ?? 'connecting'];
  return <header className="top">
    <div className="brand"><span className="mark" aria-hidden="true">,</span>Comma</div>
    <div className="top-actions">
      {children}
      {needsCount > 0 && <button type="button" className="badge badge-attention" aria-label={`${needsCount} waiting for you`} title="Jump to what needs you" onClick={() => document.getElementById('needs-you')?.scrollIntoView({ behavior: 'smooth' })}>{needsCount}</button>}
      <span title="127.0.0.1:8787"><StatusChip status={connection.status} label={connection.label} dot={connection.dot} /></span>
      <IconButton label={pausedAll ? 'Resume agents' : 'Pause all agents'} {...(pausedAll ? { tone: 'attention' as const } : {})} onClick={() => void pauseAll(!pausedAll)}>
        {pausedAll ? <Play aria-hidden="true" /> : <Pause aria-hidden="true" />}
      </IconButton>
    </div>
  </header>;
}

/** Retry and "Use this browser" ask for a reconnect; the button spins until the state changes or 5 s pass. */
function useReconnect(state: BridgeStatus['state'] | undefined) {
  const [busy, setBusy] = useState(false);
  useEffect(() => setBusy(false), [state]);
  useEffect(() => {
    if (!busy) return;
    const id = setTimeout(() => setBusy(false), 5000);
    return () => clearTimeout(id);
  }, [busy]);
  return [busy, () => { setBusy(true); void browser.runtime.sendMessage({ type: 'BRIDGE_RECONNECT' }).catch(() => undefined); }] as const;
}

const START_COMMAND = 'pnpm --filter @asterick/api dev';

function CopyCommand() {
  const [copied, setCopied] = useState(false);
  return <div className="command">
    <code>{START_COMMAND}</code>
    <IconButton label="Copy command" onClick={() => void navigator.clipboard.writeText(START_COMMAND).then(() => { setCopied(true); setTimeout(() => setCopied(false), 1500); })}>
      {copied ? <Check aria-hidden="true" /> : <Copy aria-hidden="true" />}
    </IconButton>
  </div>;
}

/** The one thing wrong with Comma itself that matters most, if any. Nothing below it is true until it is fixed. */
export function SystemStrip({ bridge, pausedAll, siteAccess }: { bridge: BridgeStatus | undefined; pausedAll: boolean; siteAccess: boolean }) {
  const [reconnecting, reconnect] = useReconnect(bridge?.state);
  if (bridge?.state === 'replaced') return <div className="strip" role="status">
    <div className="strip-row"><p>Another browser is connected. Agents are using that one.</p><Button loading={reconnecting} onClick={reconnect}>Use this browser</Button></div>
  </div>;
  if (bridge?.state === 'offline') return <div className="strip" data-tone="danger" role="status">
    <div className="strip-row"><p>Offline. The Asterick engine isn't running, so no agent can reach this browser.</p><Button loading={reconnecting} onClick={reconnect}>Retry</Button></div>
    <details className="disclosure"><summary><ChevronRight aria-hidden="true" />How to start it</summary><CopyCommand /></details>
  </div>;
  if (pausedAll) return <div className="strip" role="status">
    <div className="strip-row"><p>Paused. No agent can use this browser.</p><Button onClick={() => void pauseAll(false)}>Resume</Button></div>
  </div>;
  if (!siteAccess) return <div className="strip" role="status">
    <div className="strip-row"><p>Comma can't read pages yet. Chrome needs your permission.</p><Button onClick={() => void browser.permissions.request({ origins: ['<all_urls>'] })}>Allow on all sites</Button></div>
  </div>;
  return null;
}
