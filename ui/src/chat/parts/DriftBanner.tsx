import { useQuery } from "@tanstack/react-query";
import { TriangleAlert } from "lucide-react";
import { useState } from "react";

import { api, isMissingRoute } from "../../api";
import { driftText, watchesNeon } from "./notes";
import "./artifact-preview.css";

const TEN_MINUTES = 10 * 60 * 1000;

/**
 * "Gemini's page changed: <what broke>. Neon is degraded." From Comma's health read of the Gemini page (on opening the
 * chat and every ten minutes, only for chats that may use Neon), or from a note a request just brought back.
 */
export function DriftBanner({ model, noted }: { model: string; noted: string | null }) {
  const watching = watchesNeon(model);
  const [hidden, setHidden] = useState<string | null>(null);
  const health = useQuery({
    queryKey: ["neon-health"],
    queryFn: api.neonHealth,
    enabled: watching,
    refetchInterval: watching ? TEN_MINUTES : false,
    staleTime: TEN_MINUTES / 2,
    retry: (count, error) => !isMissingRoute(error) && count < 1,
  });
  const text = noted ?? (watching ? driftText(health.data) : null);
  if (!text || hidden === text) return null;
  return (
    <div className="drift-banner" role="status">
      <TriangleAlert aria-hidden />
      <span>{text}</span>
      <button type="button" onClick={() => setHidden(text)}>
        Hide
      </button>
    </div>
  );
}
