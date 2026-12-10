import { Fragment, type ReactNode } from 'react';

/* Minimal, safe markdown: bold, code, links and lists. It builds React nodes and never injects HTML. */

function inline(text: string, keyBase: string): ReactNode[] {
  const out: ReactNode[] = [];
  const pattern = /(\*\*[^*\n]+\*\*|__[^_\n]+__|`[^`\n]+`|\*[^*\s][^*\n]*\*|https?:\/\/[^\s)]+)/g;
  let last = 0;
  let index = 0;
  for (const match of text.matchAll(pattern)) {
    const token = match[0];
    const at = match.index ?? 0;
    if (at > last) out.push(text.slice(last, at));
    const key = `${keyBase}-${index++}`;
    if (token.startsWith('**') || token.startsWith('__')) out.push(<strong key={key}>{token.slice(2, -2)}</strong>);
    else if (token.startsWith('`')) out.push(<code key={key}>{token.slice(1, -1)}</code>);
    else if (token.startsWith('*')) out.push(<em key={key}>{token.slice(1, -1)}</em>);
    else out.push(<a key={key} href={token} target="_blank" rel="noopener noreferrer">{token}</a>);
    last = at + token.length;
  }
  if (last < text.length) out.push(text.slice(last));
  return out;
}

type Block = { type: 'p'; lines: string[] } | { type: 'ol'; start: number; items: string[] } | { type: 'ul'; items: string[] } | { type: 'h'; text: string };

export function Markdown({ text, className = '' }: { text: string; className?: string }) {
  const blocks: Block[] = [];
  for (const raw of text.replace(/\r/g, '').split('\n')) {
    const line = raw.trimEnd();
    const prev = blocks[blocks.length - 1];
    const ordered = /^\s*(\d+)[.)]\s+(.*)$/.exec(line);
    const bullet = /^\s*[-*•]\s+(.*)$/.exec(line);
    const heading = /^\s*#{1,6}\s+(.*)$/.exec(line);
    if (!line.trim()) { blocks.push({ type: 'p', lines: [] }); continue; }
    if (heading) blocks.push({ type: 'h', text: heading[1] ?? '' });
    else if (ordered) {
      if (prev?.type === 'ol') prev.items.push(ordered[2] ?? '');
      else blocks.push({ type: 'ol', start: Number(ordered[1]), items: [ordered[2] ?? ''] });
    } else if (bullet) {
      if (prev?.type === 'ul') prev.items.push(bullet[1] ?? '');
      else blocks.push({ type: 'ul', items: [bullet[1] ?? ''] });
    } else if (prev?.type === 'p' && prev.lines.length) prev.lines.push(line);
    else blocks.push({ type: 'p', lines: [line] });
  }
  return <div className={`md ${className}`}>{blocks.map((block, b) => {
    const key = `b${b}`;
    if (block.type === 'h') return <p key={key} className="md-h">{inline(block.text, key)}</p>;
    if (block.type === 'ol') return <ol key={key} start={block.start}>{block.items.map((item, i) => <li key={i}>{inline(item, `${key}-${i}`)}</li>)}</ol>;
    if (block.type === 'ul') return <ul key={key}>{block.items.map((item, i) => <li key={i}>{inline(item, `${key}-${i}`)}</li>)}</ul>;
    if (!block.lines.length) return null;
    return <p key={key}>{block.lines.map((line, i) => <Fragment key={i}>{i > 0 && <br />}{inline(line, `${key}-${i}`)}</Fragment>)}</p>;
  })}</div>;
}
