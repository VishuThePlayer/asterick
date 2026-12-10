'use client';
import { Children, isValidElement, memo, useEffect, useRef, useState, type ReactNode } from 'react';
import ReactMarkdown, { type Components } from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { JobCards, isSearchUrl } from './JobCards';
import { Glyph } from './ToolBlock';
import { Icon } from './ui';

const plain = (node: ReactNode): string => {
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (Array.isArray(node)) return node.map(plain).join('');
  if (isValidElement<{ children?: ReactNode }>(node)) return plain(node.props.children);
  return '';
};

const looksLikeUrl = (value: string) => /^(https?:\/\/|www\.)\S+$/i.test(value.trim());

/** "boards.greenhouse.io/acme/jobs/41…" — hostname plus a short path, never the query string. */
export function shortUrl(href: string): string {
  try {
    const url = new URL(href);
    const host = url.hostname.replace(/^www\./, '');
    const path = decodeURIComponent(url.pathname).replace(/\/+$/, '');
    if (!path) return host;
    return path.length > 28 ? `${host}${path.slice(0, 27)}…` : `${host}${path}`;
  } catch { return href.length > 48 ? `${href.slice(0, 47)}…` : href; }
}

const searchQuery = (href: string) => {
  try { return new URL(href).searchParams.get('q') ?? ''; } catch { return ''; }
};

function Link({ href, children }: { href?: string | undefined; children?: ReactNode }) {
  if (!href) return <>{children}</>;
  const label = plain(children);
  const external = /^https?:/i.test(href);
  const props = external ? { target: '_blank', rel: 'noreferrer noopener' } : {};
  if (isSearchUrl(href)) {
    const query = searchQuery(href);
    // A Google search link is a fallback, not a real posting: never show the raw URL.
    const text = !label.trim() || looksLikeUrl(label) || isSearchUrl(label) ? 'Search' : children;
    return <a className="md-link search" href={href} title={query ? `Web search: ${query}` : 'Web search'} {...props}><Icon name="search" size={12} />{text}</a>;
  }
  if (looksLikeUrl(label)) return <a className="md-link short" href={href} title={href} {...props}>{shortUrl(href)}<Icon name="external" size={11} /></a>;
  return <a className="md-link" href={href} title={external ? href : undefined} {...props}>{children}</a>;
}

function CodeBlock({ code, language }: { code: string; language: string }) {
  const [copied, setCopied] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => { if (timer.current) clearTimeout(timer.current); }, []);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(code);
      setCopied(true);
      if (timer.current) clearTimeout(timer.current);
      timer.current = setTimeout(() => setCopied(false), 1600);
    } catch { /* clipboard unavailable (insecure context): leave the button as-is */ }
  };
  return <div className="md-code">
    <div className="md-code-head">
      <span>{language || 'text'}</span>
      <button type="button" className="md-copy" onClick={() => void copy()}><Glyph name={copied ? 'check' : 'copy'} size={12} /><span aria-live="polite">{copied ? 'Copied' : 'Copy'}</span></button>
    </div>
    <pre tabIndex={0}><code>{code}</code></pre>
  </div>;
}

const components: Components = {
  a: ({ href, children }) => <Link href={href}>{children}</Link>,
  table: ({ children }) => <div className="md-table-outer md-wide"><div className="md-table" tabIndex={0} role="region" aria-label="Table"><table>{children}</table></div></div>,
  pre: ({ children }) => {
    const child = Children.toArray(children).find(item => isValidElement(item));
    if (!isValidElement<{ className?: string; children?: ReactNode }>(child)) return <pre>{children}</pre>;
    const language = /language-([\w-]+)/.exec(child.props.className ?? '')?.[1] ?? '';
    const code = plain(child.props.children).replace(/\n$/, '');
    if (language === 'jobs') return <JobCards source={code} />;
    return <CodeBlock code={code} language={language} />;
  },
  img: ({ alt, src }) => typeof src === 'string' && src ? <Link href={src}>{alt || shortUrl(src)}</Link> : null,
};

/** Models like typographic thin/narrow spaces, which the UI font renders with no width. */
const tidy = (source: string) => source.replace(/[\u2009\u202F]/g, ' ');

/** Assistant prose: GitHub-flavoured markdown with tables, code blocks, short links and job cards. */
export const Markdown = memo(function Markdown({ source }: { source: string }) {
  return <div className="md"><ReactMarkdown remarkPlugins={[remarkGfm]} components={components}>{tidy(source)}</ReactMarkdown></div>;
});
