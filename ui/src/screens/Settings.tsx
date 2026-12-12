import { Link, useLocation } from "react-router";

import { NeverMention } from "../components/NeverMention";
import { ScrollPage } from "../components/ScrollPage";
import "./settings.css";
import { ModelControls } from "./ModelControls";
import { PhoneAccess } from "./PhoneAccess";
import { Providers } from "./Providers";
import { System } from "./System";

const SECTIONS = [
  { hash: "", label: "Providers" },
  { hash: "#system", label: "System" },
  { hash: "#phone", label: "Phone access" },
  { hash: "#never-mention", label: "Never mention" },
];

/** Settings: a section list on the left, Providers first. */
export function Settings() {
  const { hash } = useLocation();
  const current = SECTIONS.some((section) => section.hash === hash) ? hash : "";

  return (
    <ScrollPage wide>
      <h1 className="page-title">Settings</h1>
      <div className="settings">
        <nav className="settings-nav" aria-label="Settings sections">
          {SECTIONS.map((section) => (
            // A plain link: NavLink would mark all four as the current page, since they share one path.
            <Link key={section.label} to={{ hash: section.hash }} className="settings-link" aria-current={section.hash === current ? "page" : undefined}>
              {section.label}
            </Link>
          ))}
        </nav>
        <div className="settings-body">
          {current === "#never-mention" ? (
            <NeverMention />
          ) : current === "#phone" ? (
            <>
              <h2 className="section-title">Phone access</h2>
              <p className="quiet">Approve and post from your phone while Asterick works on this laptop. It uses a free Cloudflare tunnel and stays off until you turn it on here.</p>
              <PhoneAccess />
            </>
          ) : current === "#system" ? (
            <>
              <h2 className="section-title">Local model</h2>
              <ModelControls />
              <h2 className="section-title">System</h2>
              <System />
            </>
          ) : (
            <>
              <h2 className="section-title">Providers</h2>
              <p className="quiet">
                Gemini, Groq and OpenRouter are free tiers the provider may learn from, so they only see public X posts, web pages and images. Claude goes through Relay,
                which holds the login and counts as cloud too. Keys come from the GEMINI_API_KEY, GROQ_API_KEY and OPENROUTER_API_KEY environment variables; routes and
                limits from asterick.toml.
              </p>
              <Providers />
            </>
          )}
        </div>
      </div>
    </ScrollPage>
  );
}
