/** "now", "12s", "4m", "3h", "2d": how long ago, from a number of milliseconds. */
export function ago(ms: number): string {
  const seconds = Math.max(0, Math.round(ms / 1000));
  if (seconds < 2) return 'now';
  if (seconds < 60) return `${seconds}s`;
  if (seconds < 3600) return `${Math.floor(seconds / 60)}m`;
  if (seconds < 86_400) return `${Math.floor(seconds / 3600)}h`;
  return `${Math.floor(seconds / 86_400)}d`;
}

/** "420ms", "3.2s", "12s", "1m 05s". */
export function duration(ms: number): string {
  if (ms < 1000) return `${Math.round(ms)}ms`;
  if (ms < 10_000) return `${(ms / 1000).toFixed(1)}s`;
  if (ms < 60_000) return `${Math.round(ms / 1000)}s`;
  return `${Math.floor(ms / 60_000)}m ${String(Math.round(ms / 1000) % 60).padStart(2, '0')}s`;
}

export const plural = (count: number, word: string) => `${count.toLocaleString()} ${word}${count === 1 ? '' : 's'}`;

/** The time of day, with the date when it was not today. */
export function since(at: number): string {
  const date = new Date(at);
  const time = date.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  return date.toDateString() === new Date().toDateString() ? time : `${date.toLocaleDateString([], { month: 'short', day: 'numeric' })} ${time}`;
}

/** "950", "15k": a rough size for a count that is only ever an estimate. */
export const compact = (count: number) => count > 10_000 ? `${Math.round(count / 1000)}k` : count.toLocaleString();

export const firstLine = (text: string, max: number) => (text.split('\n').find(line => line.trim()) ?? '').trim().slice(0, max);
