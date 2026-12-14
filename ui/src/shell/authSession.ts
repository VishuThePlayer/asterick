import { useQuery } from "@tanstack/react-query";

import { api } from "../api";

export const SESSION_KEY = ["auth-session"];

/** Whether this browser is the laptop, a paired phone or a show-mode session. */
export function useAuthSession() {
  return useQuery({ queryKey: SESSION_KEY, queryFn: api.authSession, staleTime: Infinity, retry: 1 }).data;
}

/** True in a browser on the tunnel: the remote and pairing controls are the laptop's alone. */
export function useIsRemote() {
  return useAuthSession()?.remote ?? false;
}
