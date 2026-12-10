import { useNow } from "./hooks";

const pad = (value: number) => String(value).padStart(2, "0");

/** Time since `from`, ticking each second; fixed at `until` once a run has finished. */
export function Elapsed({ from, until }: { from: string; until?: string }) {
  const now = useNow();
  const seconds = Math.max(Math.round(((until ? new Date(until).getTime() : now) - new Date(from).getTime()) / 1000), 0);
  const hours = Math.floor(seconds / 3600);
  const text = `${hours > 0 ? `${hours}:${pad(Math.floor(seconds / 60) % 60)}` : Math.floor(seconds / 60)}:${pad(seconds % 60)}`;
  return <span className="mono">{text}</span>;
}
