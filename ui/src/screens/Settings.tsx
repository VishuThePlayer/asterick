import { useId } from "react";
import { Link, useLocation } from "react-router";

import { NeverMention } from "../components/NeverMention";
import { ScrollPage } from "../components/ScrollPage";
import { WorkspaceHeader } from "../shell/WorkspaceHeader";
import { Selection } from "../kit/arc/Selection";
import { RoutingPage } from "../routing/RoutingPage";
import "./settings.css";
import { ModelControls } from "./ModelControls";
import { PhoneAccess } from "./PhoneAccess";
import { Providers } from "./Providers";
import { System } from "./System";

const SECTIONS = [
  { hash: "", label: "Providers" },
  { hash: "#routing", label: "Routing" },
  { hash: "#system", label: "System" },
  { hash: "#phone", label: "Phone access" },
  { hash: "#never-mention", label: "Never mention" },
];

/** Settings: a section list on the left, Providers first. */
export function Settings() {
  const { hash } = useLocation();
  const current = SECTIONS.some((section) => section.hash === hash) ? hash : "";
  const fill = useId();

  return (
    <div className="workspace">
      <WorkspaceHeader title="Settings" />
      <ScrollPage>
        <div className="settings">
          <nav className="settings-nav" aria-label="Settings sections">
            {SECTIONS.map((section) => (
              // A plain link: NavLink would mark all four as the current page, since they share one path.
              <Link key={section.label} to={{ hash: section.hash }} className="settings-link" aria-current={section.hash === current ? "page" : undefined}>
                {/* One fill for the list: it glides to the section that was chosen. */}
                {section.hash === current && <Selection layoutId={fill} />}
                <span>{section.label}</span>
              </Link>
            ))}
          </nav>
          <div className="settings-body">
            {current === "#routing" ? (
              <RoutingPage />
            ) : current === "#never-mention" ? (
              <NeverMention />
            ) : current === "#phone" ? (
              <section className="settings-part">
                <h2 className="section-title">Phone access</h2>
                <p className="quiet">Approve and post from your phone while Asterick works on this laptop. It uses a free Cloudflare tunnel and stays off until you turn it on here.</p>
                <PhoneAccess />
              </section>
            ) : current === "#system" ? (
              <>
                <section className="settings-part">
                  <h2 className="section-title">Local model</h2>
                  <ModelControls />
                </section>
                <section className="settings-part">
                  <h2 className="section-title">System</h2>
                  <System />
                </section>
              </>
            ) : (
              <>
                <section className="settings-part">
                  <h2 className="section-title">Providers</h2>
                  <p className="quiet">
                    The free cloud models (Gemini, Groq, OpenRouter) may learn from what they see, so they only get public posts, web pages and images. Claude runs through Relay and counts as cloud too.
                  </p>
                  <p className="quiet settings-foot" title="GEMINI_API_KEY, GROQ_API_KEY and OPENROUTER_API_KEY; limits in asterick.toml">
                    Keys live in your environment variables and limits in the settings file. Which model does which job is in{" "}
                    <Link to={{ hash: "#routing" }} className="route-link">
                      Routing
                    </Link>
                    .
                  </p>
                </section>
                <Providers />
              </>
            )}
          </div>
        </div>
      </ScrollPage>
    </div>
  );
}
