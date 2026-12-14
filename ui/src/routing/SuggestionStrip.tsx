import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ChevronRight } from "lucide-react";
import { useState } from "react";

import { api, type RouteSuggestion } from "../api";
import { Button } from "../ui/Button";
import { useToast } from "../ui/Toast";

const DISMISSED = "asterick.routing.dismissed";

function readDismissed(): string[] {
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(DISMISSED) ?? "[]");
    return Array.isArray(parsed) ? parsed.filter((id): id is string => typeof id === "string") : [];
  } catch {
    return [];
  }
}

/** Threshold rules over the ledger, each with the numbers it used. Nothing is applied without a click; "Not now" lasts until the numbers change. */
export function SuggestionStrip({ revision }: { revision: number }) {
  const queryClient = useQueryClient();
  const toast = useToast();
  const [dismissed, setDismissed] = useState(readDismissed);
  const [open, setOpen] = useState(false);
  const query = useQuery({ queryKey: ["routing-suggestions"], queryFn: api.routing.suggestions, refetchInterval: 60_000 });
  const apply = useMutation({
    mutationFn: (suggestion: RouteSuggestion) => api.routing.apply(revision, suggestion.changes, `suggestion:${suggestion.kind}`),
    onSuccess: (state) => {
      queryClient.setQueryData(["routing"], state);
      void queryClient.invalidateQueries({ queryKey: ["routing-suggestions"] });
    },
    onError: (error) => toast.show({ message: error.message, tone: "error" }),
  });
  const shown = (query.data ?? []).filter((suggestion) => !dismissed.includes(suggestion.id));
  if (shown.length === 0) return null;
  const dismiss = (id: string) => {
    const next = [...dismissed, id].slice(-200);
    localStorage.setItem(DISMISSED, JSON.stringify(next));
    setDismissed(next);
  };
  const list = open ? shown : shown.slice(0, 1);
  return (
    <section className="route-suggestions" aria-label="Suggestions">
      {shown.length > 1 && (
        <button type="button" className="route-suggestions-count" aria-expanded={open} onClick={() => setOpen((was) => !was)}>
          {shown.length} suggestions <ChevronRight aria-hidden="true" data-open={open || undefined} />
        </button>
      )}
      <ul>
        {list.map((suggestion) => (
          <li key={suggestion.id} className="route-suggestion">
            <p>{suggestion.title}</p>
            <dl>
              {suggestion.evidence.map((item) => (
                <div key={item.label}>
                  <dt>{item.label}</dt>
                  <dd>{item.value}</dd>
                </div>
              ))}
            </dl>
            <div className="settings-actions">
              {Object.keys(suggestion.changes).length > 0 && (
                <Button size="sm" onClick={() => apply.mutate(suggestion)} loading={apply.isPending && apply.variables?.id === suggestion.id}>
                  Apply
                </Button>
              )}
              <Button size="sm" variant="ghost" onClick={() => dismiss(suggestion.id)}>
                Not now
              </Button>
            </div>
          </li>
        ))}
      </ul>
    </section>
  );
}
