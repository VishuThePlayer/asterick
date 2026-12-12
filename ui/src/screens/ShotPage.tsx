import { useEffect } from "react";
import { useParams } from "react-router";
import { useTheme } from "next-themes";

import { Log } from "../x/posts/Log";
import { Numbers } from "../x/posts/Numbers";
import { Setup } from "../x/Setup";
import "../x/x.css";
import { Providers } from "./Providers";

/**
 * One screen of the app on its own, dark and 1200 px wide, without the sidebar: what the ship log's
 * headless Chrome captures for a post (`crates/core/src/shiplog/shots.rs`). Settings shows only who
 * does what, never the keys.
 */
export function ShotPage() {
  const { name } = useParams();
  const { setTheme } = useTheme();
  useEffect(() => setTheme("dark"), [setTheme]);
  const screen =
    name === "routing" ? <Providers withKeys={false} /> : name === "automation" ? <Log /> : name === "learned" ? <Setup section="voice" /> : name === "analytics" ? <Numbers /> : null;
  return (
    <main className="shot" data-screen={name}>
      {screen ?? <p className="quiet">No such screen.</p>}
    </main>
  );
}
