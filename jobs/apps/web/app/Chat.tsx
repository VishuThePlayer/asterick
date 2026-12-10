'use client';
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { API, ago, api, followRun, type RunEvent } from './api';
import { applyRunEvent, callsOf, newLive, withCall, withResult, withText, type Block, type Live, type Usage } from './chat-events';
import { Markdown } from './Markdown';
import { Glyph, ToolGroup, argSummary, labelOf } from './ToolBlock';
import { ConfirmAction, Icon, Spinner, errorText, useToast, type Intent } from './ui';

type ChatMeta = { id: string; title: string; updatedAt: string };
type Part = { type: string; text?: string };
/** Transcript entries as stored by the API (OpenAI chat format), plus optional client/server queue metadata. */
type Message =
  | { role: 'user'; content: string | Part[] | null; queued?: boolean; runId?: string; localId?: string }
  | { role: 'assistant'; content: string | Part[] | null; tool_calls?: Array<{ id: string; function: { name: string; arguments: string } }> }
  | { role: 'tool'; tool_call_id: string; name?: string; content: string | Part[] | null };

type Turn = { role: 'user'; text: string; queued?: boolean } | { role: 'assistant'; blocks: Block[] };
type RunSummary = { id: string; kind: string; status: string; meta?: { chatId?: string } };
type Transcript = { messages: Message[]; memory: string };

const TERMINAL = ['done', 'failed', 'stopped'];
const INTERRUPTED = 'This turn was interrupted — the server restarted.';
const text = (content: string | Part[] | null | undefined) => typeof content === 'string' ? content : Array.isArray(content) ? content.map(part => part.text ?? '').join(' ') : '';
const parseArgs = (raw: string): unknown => { if (!raw?.trim()) return {}; try { return JSON.parse(raw); } catch { return raw; } };
const looksFailed = (output: string) => /^\s*(error\b|✗|failed\b|tool error)/i.test(output);
const tokens = (value: number) => value.toLocaleString('en-US');
const without = <T,>(record: Record<string, T>, key: string) => { const { [key]: _removed, ...rest } = record; return rest; };

/** Fold the flat transcript into user bubbles and assistant turns (text + grouped tool calls). */
function buildTurns(messages: Message[]): Turn[] {
  const turns: Turn[] = [];
  const assistant = (): Extract<Turn, { role: 'assistant' }> => {
    const last = turns[turns.length - 1];
    if (last?.role === 'assistant') return last;
    const turn: Extract<Turn, { role: 'assistant' }> = { role: 'assistant', blocks: [] };
    turns.push(turn);
    return turn;
  };
  for (const message of messages) {
    if (message.role === 'user') {
      const value = text(message.content);
      if (value.trim()) turns.push({ role: 'user', text: value, ...(message.queued ? { queued: true } : {}) });
    } else if (message.role === 'assistant') {
      const turn = assistant();
      turn.blocks = withText(turn.blocks, text(message.content));
      for (const call of message.tool_calls ?? []) turn.blocks = withCall(turn.blocks, { id: call.id, name: call.function.name, args: parseArgs(call.function.arguments), status: 'unknown', output: null });
    } else if (message.role === 'tool') {
      const turn = assistant();
      const output = text(message.content);
      turn.blocks = withResult(turn.blocks, message.tool_call_id, looksFailed(output) ? 'error' : 'ok', output, message.name);
    }
  }
  return turns.filter(turn => turn.role === 'user' || turn.blocks.length);
}

function useMedia(query: string) {
  const [matches, setMatches] = useState(false);
  useEffect(() => {
    const media = window.matchMedia(query);
    const update = () => setMatches(media.matches);
    update();
    media.addEventListener('change', update);
    return () => media.removeEventListener('change', update);
  }, [query]);
  return matches;
}

const Mark = () => <span className="turn-mark" aria-hidden="true">A</span>;

function Blocks({ blocks, live = false }: { blocks: Block[]; live?: boolean }) {
  return <>{blocks.map((block, index) => block.kind === 'text' ? <Markdown key={index} source={block.text} />
    : block.kind === 'tools' ? <ToolGroup key={index} calls={block.calls} live={live && index === blocks.length - 1} />
    : <p key={index} className="turn-error" role="alert">{block.text}</p>)}</>;
}

function CopyButton({ value }: { value: string }) {
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    try { await navigator.clipboard.writeText(value); setCopied(true); setTimeout(() => setCopied(false), 1600); } catch { /* clipboard unavailable */ }
  };
  return <button type="button" className="turn-action" onClick={() => void copy()}><Glyph name={copied ? 'check' : 'copy'} size={12} /><span aria-live="polite">{copied ? 'Copied' : 'Copy'}</span></button>;
}

const SUGGESTIONS = [
  'Find software engineer jobs in Bengaluru posted in the last 2 days that fit my experience',
  'What should I fix in my resume to get more interview calls?',
  'Show my applied jobs that need a follow-up',
  'Which LLM providers are active right now?',
];

const ACTIVE_KEY = 'applyer:activeChat';
const draftKey = (chatId: string | null) => `applyer:draft:${chatId ?? 'new'}`;
const store = {
  get: (key: string) => { try { return window.localStorage.getItem(key); } catch { return null; } },
  set: (key: string, value: string) => { try { if (value) window.localStorage.setItem(key, value); else window.localStorage.removeItem(key); } catch { /* storage unavailable */ } },
  remove: (key: string) => { try { window.localStorage.removeItem(key); } catch { /* storage unavailable */ } },
};
const lastUserText = (list: Message[]) => { for (let i = list.length - 1; i >= 0; i--) { const m = list[i]!; if (m.role === 'user' && text(m.content).trim()) return text(m.content); } return null; };

export function Chat({ intent, onIntent, visible = true, dockOpen = false }: { intent: Intent; onIntent: () => void; visible?: boolean; dockOpen?: boolean }) {
  const toast = useToast();
  const [chats, setChats] = useState<ChatMeta[]>([]);
  const [active, setActive] = useState<string | null>(null);
  const [messages, setMessages] = useState<Message[]>([]);
  const [memory, setMemory] = useState('');
  const [ready, setReady] = useState(false);
  const [input, setInput] = useState('');
  // Everything about in-flight turns is keyed by chat id: the visible conversation only ever reads its own entry.
  const [lives, setLives] = useState<Record<string, Live>>({});
  const [sending, setSending] = useState<Record<string, true>>({});
  const [interrupted, setInterrupted] = useState<Record<string, 'lost' | 'stopped' | 'failed'>>({});
  const [usages, setUsages] = useState<Record<string, Usage>>({});
  const [runsChecked, setRunsChecked] = useState(false);
  const [answer, setAnswer] = useState('');
  const [listPref, setListPref] = useState<boolean | null>(null);
  const [railPref, setRailPref] = useState<boolean | null>(null);
  const [showJump, setShowJump] = useState(false);
  const wideList = useMedia('(min-width:1000px)');
  const wideRail = useMedia('(min-width:1400px)');
  const scroller = useRef<HTMLDivElement>(null);
  const thread = useRef<HTMLDivElement>(null);
  const field = useRef<HTMLTextAreaElement>(null);
  const stick = useRef(true);
  const streaming = useRef(false);                              // a live turn is running: follow instantly, smooth scrolling lags behind deltas
  const instant = useRef(true);
  const lastTop = useRef(0);
  const initial = useRef<Promise<void> | null>(null);
  const handledIntent = useRef(0);
  const activeRef = useRef<string | null>(null);
  const busy = useRef(new Set<string>());                       // chats with a send in flight or a live run
  const cache = useRef(new Map<string, Transcript>());          // last known transcript per chat
  const streams = useRef(new Map<string, () => void>());        // chat id -> stop following its run
  const memoryDirty = useRef(false);
  const sendingRef = useRef(false);                             // synchronous send lock (double tap / double Enter)
  const inputRef = useRef('');
  const optimistic = useRef(new Map<string, Message>());        // chat id -> user message waiting for POST confirmation
  const attachedRuns = useRef(new Set<string>());               // run ids already followed (StrictMode double mount)
  const mounted = useRef(false);
  const skipDraftLoad = useRef(false);
  const savedTop = useRef(0);
  activeRef.current = active;
  streaming.current = Boolean(active && lives[active]);
  inputRef.current = input;

  const loadChats = async () => {
    const { chats: list } = await api<{ chats: ChatMeta[] }>('/v1/chats');
    setChats(list);
    const stored = store.get(ACTIVE_KEY);
    setActive(current => current ?? (stored && list.some(chat => chat.id === stored) ? stored : list[0]?.id ?? null));
  };
  /** Fetch a chat's transcript; it is only put on screen if that chat is still the selected one. */
  const loadChat = async (id: string) => {
    const data = await api<Partial<Transcript>>(`/v1/chats/${id}`);
    let list = data.messages ?? [];
    // Keep my optimistic message only while the POST hasn't confirmed it yet.
    const mine = optimistic.current.get(id);
    if (mine && lastUserText(list) !== text(mine.content)) list = [...list, mine];
    const next = { messages: list, memory: data.memory ?? '' };
    cache.current.set(id, next);
    if (activeRef.current !== id) return;
    setMessages(next.messages); setReady(true);
    if (!memoryDirty.current) setMemory(next.memory);
  };

  /* ---------- runs: one live turn per chat, followed in the background ---------- */
  const attach = (chatId: string, runId: string) => {
    if (!mounted.current || attachedRuns.current.has(runId)) return;
    attachedRuns.current.add(runId);
    busy.current.add(chatId);
    // Clear the QUEUED badge on the exact message whose turn just became active.
    const unqueue = (list: Message[]) => list.map(m => m.role === 'user' && m.runId === runId ? { ...m, queued: false } : m);
    const cached = cache.current.get(chatId);
    if (cached) cache.current.set(chatId, { ...cached, messages: unqueue(cached.messages) });
    if (activeRef.current === chatId) setMessages(unqueue);
    // The turn state is folded here, synchronously, so the stream and the fallback poll share one view of what was applied.
    let live: Live = newLive(runId);
    setLives(map => ({ ...map, [chatId]: live }));
    let failure: string | null = null;
    let finished = false;
    let poll: ReturnType<typeof setInterval> | undefined;
    let grace: ReturnType<typeof setTimeout> | null = null;
    const apply = (event: RunEvent) => {
      if (finished) return;
      if (event.type === 'error') failure = event.message;
      const next = applyRunEvent(live, event);
      if (next === live) return;
      live = next;
      setLives(map => map[chatId]?.runId === runId ? { ...map, [chatId]: next } : map);
    };

    const finish = (outcome: 'done' | 'failed' | 'stopped' | 'lost') => {
      if (finished) return;
      finished = true;
      attachedRuns.current.delete(runId);
      clearInterval(poll);
      if (grace) clearTimeout(grace);
      streams.current.get(chatId)?.();
      streams.current.delete(chatId);
      if (outcome === 'failed') toast('error', `The run failed${failure ? `: ${failure}` : '.'}`);
      if (outcome === 'stopped') toast('info', 'Stopped.');
      if (outcome !== 'done') setInterrupted(map => ({ ...map, [chatId]: outcome }));
      const total = live.usage;
      setUsages(map => total ? { ...map, [chatId]: total } : without(map, chatId));
      // Swap the live turn for the saved transcript in one go so the conversation does not flicker.
      void loadChat(chatId).catch(() => undefined).finally(() => {
        busy.current.delete(chatId);
        setLives(map => map[chatId]?.runId === runId ? without(map, chatId) : map);
        if (mounted.current) void attachRunning();
      });
      void loadChats().catch(() => undefined);
    };

    const stopStream = followRun(runId, event => {
      apply(event);
      if (event.type === 'status' && TERMINAL.includes(event.status)) finish(event.status as 'done' | 'failed' | 'stopped');
    });
    streams.current.set(chatId, () => { stopStream(); clearInterval(poll); if (grace) clearTimeout(grace); });

    // The event stream can die without a final status (API restarted mid-run). Ask the API directly so the
    // turn never spins forever: a 404 means the run is gone, a terminal status means we missed the last event.
    //
    // Through the phone link this poll is also the main way events arrive: Cloudflare's free quick
    // tunnel holds a live stream back until a lot of data has built up, so asking once a second for
    // "anything after event N" is what keeps the phone view live. On the laptop the stream is instant
    // and this stays a slow safety net.
    const viaTunnel = API === '';
    poll = setInterval(() => {
      void fetch(`${API}/v1/runs/${runId}?from=${live.lastSeq + 1}`, { headers: { 'x-applyer': '1' } }).then(async response => {
        if (finished) return;
        if (response.status === 404) { finish('lost'); return; }
        if (!response.ok) return;
        const body = await response.json().catch(() => null) as { run?: { status?: string }; events?: RunEvent[] } | null;
        // Feed stored history through the same reducer in case the stream missed events; seen ones are skipped.
        for (const event of body?.events ?? []) if (event.seq > live.lastSeq) apply(event);
        const status = body?.run?.status ?? '';
        // Give the stream a moment to deliver its own final events first.
        if (TERMINAL.includes(status) && !grace) grace = setTimeout(() => finish(status as 'done' | 'failed' | 'stopped'), 1500);
      }).catch(() => undefined); // API unreachable right now: keep asking until it answers.
    }, viaTunnel ? 1000 : 4000);
  };

  /** After a page load or a return to this view, pick up chat runs that are still going on the server. */
  const attachRunning = async () => {
    try {
      const { runs } = await api<{ runs: RunSummary[] }>('/v1/runs', {}, { quiet: true });
      // Running turns first, so a queued one never takes the slot of the turn that is actually going.
      const rank = (run: RunSummary) => run.status === 'queued' ? 1 : 0;
      for (const run of [...(runs ?? [])].sort((a, b) => rank(a) - rank(b))) {
        const chatId = run.meta?.chatId;
        if (run.kind === 'chat' && chatId && ['running', 'waiting', 'queued'].includes(run.status) && !streams.current.has(chatId) && !attachedRuns.current.has(run.id)) attach(chatId, run.id);
      }
    } catch { /* offline: nothing to re-attach */ }
    setRunsChecked(true);
  };

  useEffect(() => {
    mounted.current = true;
    initial.current = loadChats().catch(() => undefined);
    void attachRunning();
    const open = streams.current;
    const followed = attachedRuns.current;
    return () => { mounted.current = false; open.forEach(stopStream => stopStream()); open.clear(); followed.clear(); };
  }, []);

  // Selecting a chat swaps the whole conversation at once: cached transcript (or empty) now, fresh copy when it arrives.
  useEffect(() => {
    stick.current = true; instant.current = true; setShowJump(false); setAnswer('');
    memoryDirty.current = false;
    if (active) store.set(ACTIVE_KEY, active);
    if (skipDraftLoad.current) skipDraftLoad.current = false;
    else setInput(store.get(draftKey(active)) ?? '');
    const cached = active ? cache.current.get(active) : undefined;
    setMessages(cached?.messages ?? []); setMemory(cached?.memory ?? ''); setReady(Boolean(cached));
    if (active) void loadChat(active).catch(error => toast('error', `Could not load the chat: ${errorText(error)}`));
  }, [active]);

  /* ---------- scrolling: follow the latest content unless the reader scrolled up ---------- */
  const toBottom = (smooth: boolean) => {
    const node = scroller.current;
    if (!node) return;
    const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    node.scrollTo({ top: node.scrollHeight, behavior: smooth && !reduced ? 'smooth' : 'auto' });
  };
  useEffect(() => {
    const node = thread.current;
    if (!node) return;
    const observer = new ResizeObserver(() => {
      if (!stick.current) { const box = scroller.current; if (box) setShowJump(box.scrollHeight - box.scrollTop - box.clientHeight > 120); return; }
      toBottom(!instant.current && !streaming.current);
      instant.current = false;
    });
    observer.observe(node);
    return () => observer.disconnect();
  }, []);
  const onScroll = () => {
    const node = scroller.current;
    if (!node || node.clientHeight === 0) return;   // hidden view: ignore the reset scroll
    const gap = node.scrollHeight - node.scrollTop - node.clientHeight;
    if (gap < 40) stick.current = true;
    else if (node.scrollTop < lastTop.current - 2) stick.current = false;
    lastTop.current = node.scrollTop;
    if (node.clientHeight > 0) savedTop.current = node.scrollTop;
    setShowJump(!stick.current && gap > 120);
  };
  // Coming back to the (kept-mounted) chat: re-apply the scroll position now that it has a size again.
  useEffect(() => {
    if (!visible) return;
    const frame = requestAnimationFrame(() => {
      const node = scroller.current;
      if (!node) return;
      if (stick.current) toBottom(false); else node.scrollTop = savedTop.current;
    });
    return () => cancelAnimationFrame(frame);
  }, [visible]);
  const jump = () => { stick.current = true; setShowJump(false); toBottom(true); };

  /* ---------- composer ---------- */
  useLayoutEffect(() => {
    const node = field.current;
    if (!node) return;
    node.style.height = 'auto';
    node.style.height = `${Math.min(node.scrollHeight, 220)}px`;
  }, [input]);

  const newChat = async () => {
    try {
      const { chat } = await api<{ chat: ChatMeta }>('/v1/chats', { method: 'POST', body: '{}' });
      cache.current.set(chat.id, { messages: [], memory: '' });
      setChats(list => [chat, ...list]); setActive(chat.id);
      field.current?.focus();
    } catch (error) { toast('error', `Could not start a chat: ${errorText(error)}`); }
  };

  // "New chat" from the command palette; waits for the first chat list load so it cannot be overwritten.
  useEffect(() => {
    if (intent?.name !== 'new-chat' || handledIntent.current === intent.n) return;
    handledIntent.current = intent.n;
    onIntent();
    void (initial.current ?? Promise.resolve()).then(() => newChat());
  }, [intent]);

  const changeInput = (value: string) => { setInput(value); store.set(draftKey(activeRef.current), value); };

  const send = async (prompt = input) => {
    if (!prompt.trim() || sendingRef.current) return;
    sendingRef.current = true;
    let chatId = active;
    let shownId: string | null = null;
    const localId = `local-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    try {
      if (!chatId) {
        const { chat } = await api<{ chat: ChatMeta }>('/v1/chats', { method: 'POST', body: '{}' });
        chatId = chat.id;
        setChats(list => [chat, ...list]);
      }
      const id = chatId;
      const wasNew = !active;
      const waiting = streams.current.has(id);                  // a turn is running: this message queues behind it
      busy.current.add(id);
      setSending(map => ({ ...map, [id]: true }));
      setInterrupted(map => without(map, id));
      // Show the message right away, in this chat only. The input is only cleared once the server has it.
      const before = cache.current.get(id) ?? { messages: [], memory: '' };
      const pendingMsg: Message = { role: 'user', content: prompt, localId, ...(waiting ? { queued: true } : {}) };
      const shown: Transcript = { ...before, messages: [...before.messages, pendingMsg] };
      cache.current.set(id, shown);
      optimistic.current.set(id, pendingMsg);
      shownId = id;
      if (activeRef.current === id) { stick.current = true; setMessages(shown.messages); }
      else if (wasNew) { skipDraftLoad.current = true; setActive(id); }
      const { run } = await api<{ run: { id: string } }>(`/v1/chats/${id}/messages`, { method: 'POST', body: JSON.stringify({ text: prompt }) });
      optimistic.current.delete(id);
      const tagRun = (list: Message[]) => list.map(m => m.role === 'user' && m.localId === localId ? { ...m, runId: run.id } : m);
      const latest = cache.current.get(id);
      if (latest) cache.current.set(id, { ...latest, messages: tagRun(latest.messages) });
      if (activeRef.current === id) setMessages(tagRun);
      if (wasNew) store.remove(draftKey(null));
      store.remove(draftKey(id));
      if (inputRef.current === prompt) setInput('');
      if (!streams.current.has(id)) attach(id, run.id);
    } catch (error) {
      toast('error', `Message not sent: ${errorText(error)}`);
      if (chatId && shownId) {
        const id = chatId;
        optimistic.current.delete(id);
        const drop = (list: Message[]) => list.filter(m => !(m.role === 'user' && m.localId === localId));
        const cached = cache.current.get(id);
        if (cached) cache.current.set(id, { ...cached, messages: drop(cached.messages) });
        if (activeRef.current === id) setMessages(drop);
        if (!streams.current.has(id)) busy.current.delete(id);
        if (!inputRef.current.trim()) changeInput(prompt);
      }
    } finally {
      sendingRef.current = false;
      if (chatId) { const id = chatId; setSending(map => without(map, id)); }
    }
  };

  const deleteChat = async (id: string) => {
    try {
      await api(`/v1/chats/${id}`, { method: 'DELETE' });
      cache.current.delete(id); busy.current.delete(id); optimistic.current.delete(id);
      streams.current.get(id)?.(); streams.current.delete(id);
      setLives(map => without(map, id)); setSending(map => without(map, id)); setInterrupted(map => without(map, id)); setUsages(map => without(map, id));
      const rest = chats.filter(chat => chat.id !== id);
      setChats(rest);
      store.remove(draftKey(id));
      if (activeRef.current === id) { setActive(rest[0]?.id ?? null); if (!rest.length) store.remove(ACTIVE_KEY); }
    } catch (error) { toast('error', errorText(error)); }
  };
  const liveHere = active ? lives[active] ?? null : null;
  const sendingHere = Boolean(active && sending[active]);
  const busyHere = Boolean(liveHere) || sendingHere;

  const respond = async (ok: boolean) => {
    const pendingNow = liveHere?.pending;
    if (!pendingNow) return;
    try {
      await api(`/v1/runs/${pendingNow.runId}/interactions/${pendingNow.id}`, { method: 'POST', body: JSON.stringify({ ok, value: answer }) });
      setAnswer('');
    } catch (error) { toast('error', errorText(error)); }
  };
  const stop = (runId: string) => void api(`/v1/runs/${runId}/stop`, { method: 'POST', body: '{}' }).catch(error => toast('error', errorText(error)));
  const saveMemory = () => {
    if (!active) return;
    const id = active;
    const content = memory;
    void api(`/v1/chats/${id}/memory`, { method: 'PUT', body: JSON.stringify({ content }) })
      .then(() => {
        const cached = cache.current.get(id);
        if (cached) cache.current.set(id, { ...cached, memory: content });
        if (activeRef.current === id) memoryDirty.current = false;
        toast('success', 'Chat memory saved.');
      })
      .catch(error => toast('error', `Memory not saved: ${errorText(error)}`));
  };

  const turns = useMemo(() => buildTurns(messages), [messages]);
  const title = chats.find(chat => chat.id === active)?.title ?? 'New chat';
  const listOpen = listPref ?? wideList;
  const railOpen = railPref ?? (wideRail && !dockOpen);
  const empty = !turns.length && !liveHere;

  // What the agent is doing right now, for the strip above the composer.
  const liveCalls = liveHere ? callsOf(liveHere.blocks) : [];
  const currentCall = [...liveCalls].reverse().find(call => call.status === 'preparing' || call.status === 'running');
  const lastBlock = liveHere?.blocks[liveHere.blocks.length - 1];
  const writing = lastBlock?.kind === 'text' && !lastBlock.finished;
  const activity = !liveHere ? '' : liveHere.pending ? 'Waiting for you…'
    : currentCall ? labelOf(currentCall)
    : writing ? 'Writing…'
    : liveHere.note ?? 'Thinking…';
  const toolsDone = liveCalls.filter(call => call.status === 'ok' || call.status === 'error').length;

  // A user message with no reply and no run behind it means the turn died (e.g. the API restarted).
  const lastTurn = turns[turns.length - 1];
  const unanswered = lastTurn?.role === 'user' ? lastTurn.text : null;
  const showInterrupted = Boolean(active) && !busyHere && ready && runsChecked && (unanswered !== null || Boolean(active && interrupted[active] === 'lost'));
  const endedHow = active ? interrupted[active] : undefined;
  const interruptedText = endedHow === 'stopped' ? 'This turn was stopped before it finished.' : endedHow === 'failed' ? 'This turn failed before it finished.' : INTERRUPTED;

  // "This turn": the live turn while it runs, otherwise the most recent assistant turn of this chat.
  const lastAssistant = [...turns].reverse().find(turn => turn.role === 'assistant');
  const turnCalls = liveHere ? callsOf(liveHere.blocks) : lastAssistant?.role === 'assistant' && unanswered === null ? callsOf(lastAssistant.blocks) : [];
  const turnUsage = liveHere ? liveHere.usage : active && unanswered === null ? usages[active] ?? null : null;
  const lastTurnIndex = turns.length - 1;
  const pending = liveHere?.pending ?? null;
  const pendingLabel = pending?.kind === 'approval' ? 'Approval needed' : pending?.kind === 'secret' ? 'Secure input' : pending?.kind === 'human' ? 'Your action needed' : 'Question';

  return <div className={`chat ${listPref === null ? 'list-auto' : listPref ? 'list-on' : 'list-off'} ${railPref === null ? 'rail-auto' : railPref ? 'rail-on' : 'rail-off'}`}>
    <aside className="chat-list" aria-label="Chats">
      <button type="button" className="btn secondary wide" onClick={() => void newChat()}><Icon name="plus" size={14} />New chat</button>
      <p className="chat-list-label">Recent</p>
      <div className="chat-items">
        {chats.map(chat => {
          const working = Boolean(lives[chat.id] || sending[chat.id]);
          return <div key={chat.id} className="chat-row">
            <button type="button" className={chat.id === active ? 'chat-item active' : 'chat-item'} aria-current={chat.id === active ? 'true' : undefined}
              onClick={() => { setActive(chat.id); if (!wideList) setListPref(false); }}>
              <span className="chat-item-title">{chat.title}</span>
              {working ? <span className="chat-item-busy"><Spinner /><span className="sr-only">Working</span></span> : <span className="chat-item-time">{ago(chat.updatedAt)}</span>}
            </button>
            <ConfirmAction className="chat-del" label="Delete" aria={`Delete chat ${chat.title}`} onConfirm={() => deleteChat(chat.id)} />
          </div>;
        })}
        {!chats.length && <p className="muted chat-none">No chats yet.</p>}
      </div>
    </aside>

    <section className="chat-main" aria-label="Conversation">
      <header className="chat-head">
        <button type="button" className={listOpen ? 'icon-btn on' : 'icon-btn'} aria-label={listOpen ? 'Hide chat list' : 'Show chat list'} aria-pressed={listOpen} onClick={() => setListPref(!listOpen)}><Glyph name="sidebar" size={16} /></button>
        <h2>{title}</h2>
        {liveHere && <span className="pill tone-accent live">Working</span>}
        <button type="button" className={railOpen ? 'btn ghost sm on' : 'btn ghost sm'} aria-pressed={railOpen} onClick={() => setRailPref(!railOpen)}><Icon name="memory" size={14} />MEMORY.md</button>
      </header>

      <div className="chat-scroll" ref={scroller} onScroll={onScroll}>
        <div className={empty ? 'thread is-empty' : 'thread'} ref={thread}>
          {empty && <div className="welcome">
            <p className="welcome-label">Applyer · job search agent</p>
            <h3>What are we working on?</h3>
            <p>I can find fresh jobs from 100+ company career APIs, score fit honestly, track applications, and fill forms in your Chrome (asking before submitting). I remember things per chat and globally.</p>
            <ol className="suggestions">{SUGGESTIONS.map((item, position) => <li key={item}><button type="button" onClick={() => void send(item)}>
              <span className="sugg-n" aria-hidden="true">{String(position + 1).padStart(2, '0')}</span><span>{item}</span><span className="sugg-go" aria-hidden="true"><Icon name="send" size={14} /></span>
            </button></li>)}</ol>
          </div>}

          {turns.map((turn, index) => turn.role === 'user'
            ? <div key={index} className="turn user"><div className={turn.queued ? 'bubble queued' : 'bubble'}>{turn.text}</div></div>
            : <article key={index} className="turn assistant" aria-label="Applyer">
              <div className="turn-who"><Mark /><span>Applyer</span></div>
              <Blocks blocks={turn.blocks} />
              <div className="turn-foot">
                {turn.blocks.some(block => block.kind === 'text') && <CopyButton value={turn.blocks.flatMap(block => block.kind === 'text' ? [block.text] : []).join('\n\n')} />}
                {index === lastTurnIndex && !liveHere && turnUsage && <span className="turn-usage">{tokens(turnUsage.promptTokens)} in · {tokens(turnUsage.completionTokens)} out tokens</span>}
              </div>
            </article>)}

          {liveHere && <article className="turn assistant live" aria-label="Applyer is working" aria-busy="true">
            <div className="turn-who"><Mark /><span>Applyer</span></div>
            <Blocks blocks={liveHere.blocks} live />
            {pending && <div className="ask" role="group" aria-label={pendingLabel}>
              <p className="eyebrow">{pendingLabel}</p>
              <p className="ask-prompt">{pending.prompt}</p>
              {pending.kind !== 'approval' && pending.kind !== 'human' && <input aria-label="Your answer" autoFocus value={answer} type={pending.kind === 'secret' ? 'password' : 'text'} autoComplete="off"
                onChange={event => setAnswer(event.target.value)} onKeyDown={event => { if (event.key === 'Enter') void respond(true); }} />}
              <div className="row">
                <button type="button" className="btn primary" onClick={() => void respond(true)}>{pending.kind === 'approval' ? 'Approve' : pending.kind === 'human' ? 'Done, continue' : 'Send'}</button>
                <button type="button" className="btn secondary" onClick={() => void respond(false)}>{pending.kind === 'approval' ? 'Deny' : pending.kind === 'human' ? 'Cancel' : 'Skip'}</button>
              </div>
            </div>}
          </article>}

          {showInterrupted && <p className="turn-note" role="status">
            <span>{interruptedText}</span>
            {unanswered !== null && <button type="button" className="btn secondary sm" onClick={() => void send(unanswered)}>Retry</button>}
          </p>}
        </div>
      </div>

      <div className="composer-dock">
        {showJump && <button type="button" className="jump" onClick={jump}><Glyph name="arrowDown" size={12} />Jump to latest</button>}
        {liveHere && <p className="live-strip" role="status">
          <Spinner /><span className="live-strip-text">{activity}</span>
          {liveCalls.length > 0 && <span className="live-strip-count" aria-label={`${toolsDone} of ${liveCalls.length} tools finished`}>{toolsDone} / {liveCalls.length}</span>}
          {liveHere.usage && <span className="live-strip-usage">{tokens(liveHere.usage.promptTokens + liveHere.usage.completionTokens)} tokens</span>}
        </p>}
        <div className="composer">
          <textarea ref={field} value={input} aria-label="Message" placeholder={liveHere ? 'Working… you can type your next message' : 'Ask anything about your job search…'} rows={1}
            onChange={event => changeInput(event.target.value)}
            onKeyDown={event => { if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) { event.preventDefault(); void send(); } }} />
          <div className="composer-foot">
            <span className="composer-hint"><kbd>Enter</kbd> to send · <kbd>Shift</kbd>+<kbd>Enter</kbd> for a new line</span>
            {liveHere && <button type="button" className="btn secondary sm" onClick={() => stop(liveHere.runId)}><Icon name="stop" size={12} />Stop</button>}
            <button type="button" className="send" aria-label="Send message" disabled={sendingHere || !input.trim()} onClick={() => void send()}><Glyph name="arrowUp" size={16} /></button>
          </div>
        </div>
      </div>
    </section>

    <aside className="chat-rail" aria-label="Chat context">
      <section className="rail-panel">
        <div className="rail-head"><h3>This turn</h3>
          <button type="button" className="icon-btn rail-close" aria-label="Hide context panel" onClick={() => setRailPref(false)}><Icon name="close" size={14} /></button></div>
        {turnCalls.length ? <ul className="rail-tools">
          {turnCalls.map(call => <li key={call.id} className={call.status}>
            <i aria-hidden="true" /><span className="rail-tool-name" title={call.name}>{labelOf(call)}</span><span className="rail-tool-args">{argSummary(call.args, 60)}</span>
            <span className="sr-only">{call.status === 'running' || call.status === 'preparing' ? 'running' : call.status === 'error' ? 'failed' : call.status === 'ok' ? 'succeeded' : ''}</span>
          </li>)}
        </ul> : <p className="rail-none">{liveHere ? 'No tools used yet.' : turns.length ? 'No tools were used in the latest turn.' : 'Tools and token usage for the latest turn show up here.'}</p>}
        {turnUsage && <dl className="rail-usage">
          <div><dt>Input</dt><dd>{tokens(turnUsage.promptTokens)}</dd></div>
          <div><dt>Output</dt><dd>{tokens(turnUsage.completionTokens)}</dd></div>
          <div><dt>Total tokens</dt><dd>{tokens(turnUsage.promptTokens + turnUsage.completionTokens)}</dd></div>
        </dl>}
      </section>
      <section className="rail-panel grow">
        <div className="rail-head"><h3>Chat MEMORY.md</h3></div>
        <p className="rail-sub">Notes the agent keeps for this chat only.</p>
        <textarea key={active ?? 'none'} aria-label="Chat MEMORY.md" value={memory} placeholder={active ? 'Nothing remembered for this chat yet.' : 'Start a chat to keep notes.'}
          onChange={event => { memoryDirty.current = true; setMemory(event.target.value); }} />
        <button type="button" className="btn secondary" disabled={!active} onClick={saveMemory}>Save memory</button>
      </section>
    </aside>
  </div>;
}
