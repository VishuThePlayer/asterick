'use client';
import { useEffect, useId, useState } from 'react';
import { describeTool } from '@applyer/shared/activity';
import { Spinner } from './ui';

/* ---------- chat-only glyphs (decorative, always aria-hidden) ---------- */
const GLYPHS = {
  chevron: 'M9 6l6 6-6 6',
  check: 'M5 12.5l4.5 4.5L19 7.5',
  cross: 'M6 6l12 12M18 6L6 18',
  tool: 'M14.7 6.3a4 4 0 0 0-5.2 5.2L4 17v3h3l5.5-5.5a4 4 0 0 0 5.2-5.2l-2.6 2.6-2.5-.6-.6-2.5z',
  copy: 'M9 9h11v11H9zM5 15H4V4h11v1',
  sidebar: 'M3 5h18v14H3zM9 5v14',
  arrowUp: 'M12 19V5M6 11l6-6 6 6',
  arrowDown: 'M12 5v14M6 13l6 6 6-6',
} as const;
export type GlyphName = keyof typeof GLYPHS;

export function Glyph({ name, size = 14 }: { name: GlyphName; size?: number }) {
  return <svg className="icon" width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false"><path d={GLYPHS[name]} /></svg>;
}

/* ---------- model ---------- */
export type ToolStatus = 'preparing' | 'running' | 'ok' | 'error' | 'unknown';
export type ToolCall = { id: string; name: string; args: unknown; status: ToolStatus; output: string | null };

/** "location: Bengaluru, since_hours: 6" — a one-line preview of a call's input. */
export function argSummary(args: unknown, limit = 96): string {
  if (args === null || args === undefined) return '';
  if (typeof args !== 'object' || Array.isArray(args)) return clip(typeof args === 'string' ? args : JSON.stringify(args), limit);
  const parts = Object.entries(args as Record<string, unknown>)
    .filter(([, value]) => value !== undefined && value !== null && value !== '')
    .map(([key, value]) => `${key}: ${clip(typeof value === 'string' ? value : JSON.stringify(value), 48)}`);
  return clip(parts.join(', '), limit);
}
const clip = (value: string, limit: number) => value.length > limit ? `${value.slice(0, limit - 1)}…` : value;

const pretty = (value: unknown) => {
  if (typeof value === 'string') return value;
  try { return JSON.stringify(value, null, 2) ?? ''; } catch { return String(value); }
};
/** Tool outputs are often JSON strings; indent them when they parse, otherwise show as-is. */
const prettyOutput = (output: string) => {
  const trimmed = output.trim();
  if (!/^[[{]/.test(trimmed)) return output;
  try { return JSON.stringify(JSON.parse(trimmed), null, 2); } catch { return output; }
};

function StatusMark({ status }: { status: ToolStatus }) {
  if (status === 'preparing' || status === 'running') return <span className="tool-mark"><Spinner /><span className="sr-only">{status === 'preparing' ? 'preparing' : 'running'}</span></span>;
  if (status === 'unknown') return <span className="tool-mark unknown"><i aria-hidden="true" /><span className="sr-only">no result recorded</span></span>;
  return <span className={`tool-mark ${status}`}><Glyph name={status === 'ok' ? 'check' : 'cross'} size={13} /><span className="sr-only">{status === 'ok' ? 'succeeded' : 'failed'}</span></span>;
}

/** One collapsible row per tool call: name · input preview, expanding to input JSON + output. */
/** The human label for a call; a finished call is described in the past tense using its output. */
export const labelOf = (call: ToolCall) => describeTool(call.name, call.args, call.output !== null && (call.status === 'ok' || call.status === 'error') ? { ok: call.status === 'ok', text: call.output } : undefined);

export function ToolRow({ call }: { call: ToolCall }) {
  // Running and failed calls stay open so the reader sees what is happening or what went wrong.
  const [open, setOpen] = useState(call.status === 'running' || call.status === 'error');
  useEffect(() => { if (call.status === 'running' || call.status === 'error') setOpen(true); }, [call.status]);
  const panel = useId();
  const summary = argSummary(call.args);
  const hasInput = call.args !== null && call.args !== undefined && !(typeof call.args === 'object' && !Object.keys(call.args as object).length);
  return <div className={open ? 'tool open' : 'tool'}>
    <button type="button" className="tool-head" aria-expanded={open} aria-controls={panel} onClick={() => setOpen(value => !value)}>
      <StatusMark status={call.status} />
      <span className="tool-name">{labelOf(call)}</span>
      <span className="tool-raw">{call.name}</span>
      {call.status === 'preparing' ? <span className="tool-args">Preparing…</span> : summary && <span className="tool-args"><span aria-hidden="true">· </span>{summary}</span>}
      <span className="tool-chevron"><Glyph name="chevron" size={13} /></span>
    </button>
    {open && <div className="tool-body" id={panel}>
      <p className="tool-label">Input</p>
      {hasInput ? <pre className="tool-pre" tabIndex={0}>{pretty(call.args)}</pre> : <p className="tool-none">No input.</p>}
      <p className="tool-label">Output</p>
      {call.output === null
        ? <p className="tool-none">{call.status === 'preparing' ? 'Preparing…' : call.status === 'running' ? 'Running…' : 'No output recorded.'}</p>
        : call.output.trim() ? <pre className={call.status === 'error' ? 'tool-pre err' : 'tool-pre'} tabIndex={0}>{prettyOutput(call.output)}</pre> : <p className="tool-none">Empty output.</p>}
    </div>}
  </div>;
}

/** Consecutive tool calls: a single row, or a "Used N tools" disclosure wrapping the rows. */
export function ToolGroup({ calls, live = false }: { calls: ToolCall[]; live?: boolean }) {
  const [open, setOpen] = useState(live);
  const panel = useId();
  useEffect(() => { if (live) setOpen(true); }, [live]);
  if (calls.length === 1) return <div className="tools"><ToolRow call={calls[0]!} /></div>;
  const running = calls.filter(call => call.status === 'running' || call.status === 'preparing').length;
  const failed = calls.filter(call => call.status === 'error').length;
  const names = [...new Set(calls.map(labelOf))];
  return <div className="tools">
    <button type="button" className="tools-head" aria-expanded={open} aria-controls={panel} onClick={() => setOpen(value => !value)}>
      <span className="tool-mark">{running ? <Spinner /> : <Glyph name="tool" size={13} />}</span>
      <span className="tools-title">{running ? `Using tools (${calls.length - running}/${calls.length})` : `Used ${calls.length} tools`}</span>
      <span className="tool-args">{clip(names.join(', '), 80)}</span>
      {failed > 0 && <span className="tools-failed">{failed} failed</span>}
      <span className="tool-chevron"><Glyph name="chevron" size={13} /></span>
    </button>
    {open && <div className="tools-list" id={panel}>{calls.map(call => <ToolRow key={call.id} call={call} />)}</div>}
  </div>;
}
