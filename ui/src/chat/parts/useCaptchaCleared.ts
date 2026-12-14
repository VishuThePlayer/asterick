import { useQuery } from "@tanstack/react-query";

import { api, isMissingRoute } from "../../api";

/** How often a visible CAPTCHA card asks whether the check is done. */
export const CAPTCHA_POLL_MS = 15_000;

/**
 * True once Gemini web is no longer paused for a CAPTCHA. Asks `/api/neon/status` every 15 s, and only while `active`
 * (a CAPTCHA banner or card is on screen); every card showing one shares the same answer.
 */
export function useCaptchaCleared(active: boolean): boolean {
  const status = useQuery({
    queryKey: ["neon-status"],
    queryFn: api.neonStatus,
    enabled: active,
    refetchInterval: active ? CAPTCHA_POLL_MS : false,
    retry: (count, error) => !isMissingRoute(error) && count < 1,
  });
  return active && status.data?.paused === false;
}
