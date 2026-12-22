import { useEffect } from "react";

/** The strip every show-mode session sees: whose laptop this is and when access ends. */
export function RemoteBanner({ endsAt, onEnded }: { endsAt: number; onEnded: () => void }) {
  useEffect(() => {
    // At the end time the server stops answering; ask again so the pairing page comes back.
    const timer = window.setTimeout(onEnded, Math.max(0, endsAt - Date.now()) + 1000);
    return () => window.clearTimeout(timer);
  }, [endsAt, onEnded]);
  const at = new Date(endsAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", hour12: false });
  return (
    <div className="remote-banner" role="status">
      <span className="remote-banner-long">Remote — running on Vitthal's laptop, ends at {at}</span>
      <span className="remote-banner-short">Remote, ends at {at}</span>
    </div>
  );
}
