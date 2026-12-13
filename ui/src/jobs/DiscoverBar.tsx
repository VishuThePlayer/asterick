import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Search } from "lucide-react";
import { useState } from "react";

import { ActionButton } from "../kit/arc/ActionButton";
import { Alert } from "../kit/arc/Alert";
import { Input, Select } from "../ui/Field";
import { Switch } from "../ui/Switch";
import { useToast } from "../ui/Toast";
import { BOARD_SOURCES, jobsApi, type DiscoverResult, type LiveSource } from "./api";
import { JOB_QUERY_KEYS } from "./hooks";

/** Minutes, so the engine's "since" can be worked out from the choice. */
const WINDOWS: [number, string][] = [
  [60, "1 hour"],
  [360, "6 hours"],
  [1440, "24 hours"],
  [2880, "2 days"],
  [4320, "3 days"],
  [10080, "7 days"],
  [20160, "14 days"],
  [43200, "30 days"],
];
const DEFAULT_WINDOW = 4320;

const LIVE: { source: LiveSource; label: string }[] = [
  { source: "web_search", label: "Web" },
  { source: "linkedin", label: "LinkedIn" },
];
const LIVE_KEY = "asterick.jobs.liveSources";

function storedLive(): LiveSource[] {
  try {
    const stored = JSON.parse(localStorage.getItem(LIVE_KEY) ?? "null") as unknown;
    if (Array.isArray(stored)) return LIVE.map((item) => item.source).filter((source) => stored.includes(source));
  } catch { /* fall through to the default */ }
  return LIVE.map((item) => item.source);
}

/** The search form. Find is the one control that calls the engine's discover endpoint. */
export function DiscoverBar() {
  const queryClient = useQueryClient();
  const toast = useToast();
  const [query, setQuery] = useState("");
  const [location, setLocation] = useState("");
  const [minutes, setMinutes] = useState(DEFAULT_WINDOW);
  const [years, setYears] = useState("");
  const [live, setLive] = useState<LiveSource[]>(storedLive);
  /** What the button says when a search ends: the number of matches. */
  const [found, setFound] = useState(0);

  const toggle = (source: LiveSource, on: boolean) => {
    const next = on ? [...live, source] : live.filter((item) => item !== source);
    setLive(next);
    localStorage.setItem(LIVE_KEY, JSON.stringify(next));
  };

  const discover = useMutation({
    mutationFn: () =>
      jobsApi.discover({
        query,
        location,
        since: new Date(Date.now() - minutes * 60_000).toISOString(),
        sources: [...BOARD_SOURCES, ...live],
        ...(years ? { maxExperienceYears: Number(years) } : {}),
      }),
    onError: (error) => toast.show({ message: `Search failed: ${error.message}`, tone: "error" }),
    onSuccess: (result) => setFound(result.stats.afterFilters),
    onSettled: () => Promise.all(JOB_QUERY_KEYS.map((queryKey) => queryClient.invalidateQueries({ queryKey }))),
  });

  const searching = ["job boards", ...LIVE.filter((item) => live.includes(item.source)).map((item) => item.label)];

  return (
    <form className="discover" aria-label="Find jobs" onSubmit={(event) => event.preventDefault()}>
      <div className="discover-fields">
        <Input aria-label="Roles" placeholder="Roles, e.g. backend engineer" value={query} onChange={(event) => setQuery(event.target.value)} />
        <Input aria-label="Location" placeholder="Location" value={location} onChange={(event) => setLocation(event.target.value)} />
        <Select aria-label="Posted within" value={minutes} onChange={(event) => setMinutes(Number(event.target.value))}>
          {WINDOWS.map(([value, label]) => <option key={value} value={value}>Posted within {label}</option>)}
        </Select>
        <Input aria-label="Maximum years of experience asked" placeholder="Max years" inputMode="numeric" value={years} onChange={(event) => setYears(event.target.value.replace(/\D/g, ""))} />
        {/* The page's one filled button. Enter in a field presses it; its label reports the search. */}
        <ActionButton type="submit" variant="primary" icon={Search} label="Find" pendingLabel="Searching" successLabel={`${found} ${found === 1 ? "match" : "matches"}`} onAction={() => discover.mutateAsync()} onActionError={() => undefined} />
      </div>
      <div className="discover-sources">
        <span>Also search</span>
        {LIVE.map((item) => (
          <label key={item.source} className="switch-label" title={item.source === "linkedin" ? "LinkedIn reads through Comma in your browser, at most once every 45 s." : undefined}>
            <Switch checked={live.includes(item.source)} label={`Search ${item.label}`} onChange={(on) => toggle(item.source, on)} /> {item.label}
          </label>
        ))}
        <span className="discover-hint" role="status">
          {discover.isPending ? `Searching ${joinList(searching)}…` : discover.data ? <ScanSummary result={discover.data} /> : "LinkedIn reads through Comma in your browser, at most once every 45 s."}
        </span>
      </div>
      <Alert tone="danger" open={discover.isError} title={`The search failed: ${discover.error?.message ?? ""}`} />
    </form>
  );
}

function ScanSummary({ result }: { result: DiscoverResult }) {
  const { stats, errors, companiesAdded, extra } = result;
  const liveParts = Object.entries(extra ?? {}).map(([name, value]) => {
    const label = name === "web" ? "Web" : name === "linkedin" ? "LinkedIn" : "Web and LinkedIn";
    return typeof value === "number" ? `${label} ${value} postings` : `${label} failed: ${value}`;
  });
  return (
    <>
      Last search: {stats.boardsScanned} boards scanned · {stats.postingsSeen.toLocaleString()} postings · {stats.afterFilters} matches
      {liveParts.map((part) => ` · ${part}`).join("")}
      {errors.length > 0 && ` · ${errors.length} boards failed`}
      {companiesAdded > 0 && ` · ${companiesAdded} new companies`}
    </>
  );
}

function joinList(items: string[]) {
  return items.length < 2 ? items.join("") : `${items.slice(0, -1).join(", ")} and ${items.at(-1)}`;
}
