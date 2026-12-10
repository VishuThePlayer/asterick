import { useMutation, useQueryClient } from "@tanstack/react-query";
import { LoaderCircle, Search } from "lucide-react";
import { useState, type FormEvent } from "react";

import { Button } from "../ui/Button";
import { Input, Select } from "../ui/Field";
import { useToast } from "../ui/Toast";
import { jobsApi, type DiscoverResult } from "./api";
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

/** The search form. Find is the one control that calls the engine's discover endpoint. */
export function DiscoverBar() {
  const queryClient = useQueryClient();
  const toast = useToast();
  const [query, setQuery] = useState("");
  const [location, setLocation] = useState("");
  const [minutes, setMinutes] = useState(DEFAULT_WINDOW);
  const [years, setYears] = useState("");

  const discover = useMutation({
    mutationFn: () =>
      jobsApi.discover({
        query,
        location,
        since: new Date(Date.now() - minutes * 60_000).toISOString(),
        ...(years ? { maxExperienceYears: Number(years) } : {}),
      }),
    onError: (error) => toast.show({ message: `Search failed: ${error.message}`, tone: "error" }),
    onSettled: () => Promise.all(JOB_QUERY_KEYS.map((queryKey) => queryClient.invalidateQueries({ queryKey }))),
  });

  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (!discover.isPending) discover.mutate();
  };

  return (
    <form className="discover" aria-label="Find jobs" onSubmit={submit}>
      <div className="discover-fields">
        <Input aria-label="Roles" placeholder="Roles, e.g. backend engineer" value={query} onChange={(event) => setQuery(event.target.value)} />
        <Input aria-label="Location" placeholder="Location" value={location} onChange={(event) => setLocation(event.target.value)} />
        <Select aria-label="Posted within" value={minutes} onChange={(event) => setMinutes(Number(event.target.value))}>
          {WINDOWS.map(([value, label]) => <option key={value} value={value}>Posted within {label}</option>)}
        </Select>
        <Input aria-label="Maximum years of experience asked" placeholder="Max years" inputMode="numeric" value={years} onChange={(event) => setYears(event.target.value.replace(/\D/g, ""))} />
        <Button type="submit" variant="primary" icon={Search} loading={discover.isPending}>Find</Button>
      </div>
      {discover.isPending && (
        <p className="discover-note" role="status"><LoaderCircle className="spin" aria-hidden="true" /> Searching job boards…</p>
      )}
      {discover.data && !discover.isPending && <ScanSummary result={discover.data} />}
    </form>
  );
}

function ScanSummary({ result }: { result: DiscoverResult }) {
  const { stats, errors, companiesAdded } = result;
  return (
    <p className="discover-note mono" role="status">
      Last search: {stats.boardsScanned} boards scanned · {stats.postingsSeen.toLocaleString()} postings · {stats.afterFilters} matches
      {errors.length > 0 && ` · ${errors.length} boards failed`}
      {companiesAdded > 0 && ` · ${companiesAdded} new companies`}
    </p>
  );
}
