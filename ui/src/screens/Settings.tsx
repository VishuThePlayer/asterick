import { NavLink, useLocation } from "react-router";

import { NeverMention } from "../components/NeverMention";
import { ScrollPage } from "../components/ScrollPage";
import "./settings.css";
import { ModelControls } from "./ModelControls";
import { PhoneAccess } from "./PhoneAccess";
import { Providers } from "./Providers";
import { System } from "./System";

const SETTINGS: { id: string; name: string; table: string; detail: string }[] = [
  { id: "models", name: "Model", table: "[model]", detail: "base_url, name, window, output, max_steps and thinking for any OpenAI-compatible endpoint." },
  { id: "providers", name: "Providers and routing", table: "[providers], [routing]", detail: "Gemini and Groq take over from the local model on a 429, a 5xx, a timeout or when it is down; per-model limits and each kind of work's route. Chats, notes, your profile and the never-mention list never leave the local model." },
  { id: "x", name: "X handle", table: "[x]", detail: "handle and refresh_every_minutes decide whose posts are read and how often." },
  { id: "bridge", name: "Comma", table: "[comma]", detail: "where the job engine relays calls to Comma, the extension that reads and acts in your browser." },
  { id: "engine", name: "Story engine", table: "[engine]", detail: "draft_every_minutes and the [[engine.sources]] the news feed watches." },
  { id: "build", name: "Build in public", table: "[build_in_public]", detail: "per_day, min_gap_hours and the window the series of episodes about building Asterick is drafted in." },
  { id: "projects", name: "Projects", table: "[projects]", detail: "read_every_minutes sets how often each opted-in repository's commit subjects are read." },
  { id: "skills", name: "Skills", table: "[skills]", detail: "dir is the folder of skills tracked by git; [jobs] skills_dir is the job engine's." },
];

const SECTIONS = [
  { hash: "", label: "Configuration" },
  { hash: "#model", label: "Local model" },
  { hash: "#providers", label: "Providers" },
  { hash: "#phone", label: "Phone access" },
  { hash: "#never-mention", label: "Never mention" },
  { hash: "#system", label: "System" },
];

/** Settings: a section list on the left. Configuration lives in asterick.toml; System is live. */
export function Settings() {
  const { hash } = useLocation();
  const current = SECTIONS.some((section) => section.hash === hash) ? hash : "";

  return (
    <ScrollPage wide>
      <h1 className="page-title">Settings</h1>
      <div className="settings">
        <nav className="settings-nav" aria-label="Settings sections">
          {SECTIONS.map((section) => (
            <NavLink key={section.label} to={{ hash: section.hash }} className="settings-link" aria-current={section.hash === current ? "page" : undefined}>
              {section.label}
            </NavLink>
          ))}
        </nav>
        <div className="settings-body">
          {current === "#never-mention" ? (
            <NeverMention />
          ) : current === "#model" ? (
            <>
              <h2 className="section-title">Local model</h2>
              <p className="quiet">The models the job engine launches from the local drive.</p>
              <ModelControls />
            </>
          ) : current === "#providers" ? (
            <>
              <h2 className="section-title">Providers</h2>
              <p className="quiet">Gemini and Groq are free tiers the provider may learn from, so they only see public X posts, web pages and images. Keys come from the GEMINI_API_KEY and GROQ_API_KEY environment variables.</p>
              <Providers />
            </>
          ) : current === "#phone" ? (
            <>
              <h2 className="section-title">Phone access</h2>
              <p className="quiet">Approve and post from your phone while Asterick works on this laptop. It uses a free Cloudflare tunnel and stays off until you turn it on here.</p>
              <PhoneAccess />
            </>
          ) : current === "#system" ? (
            <>
              <h2 className="section-title">System</h2>
              <p className="quiet">What the GPU, memory and the model are doing right now.</p>
              <System />
            </>
          ) : (
            <>
              <h2 className="section-title">Configuration</h2>
              <p className="quiet">Asterick reads everything from asterick.toml next to the server. Each table below controls one part of the app.</p>
              <dl className="settings-list">
                {SETTINGS.map((item) => (
                  <div key={item.name} id={item.id} className="settings-row">
                    <dt>
                      {item.name} <code>{item.table}</code>
                    </dt>
                    <dd>{item.detail}</dd>
                  </div>
                ))}
              </dl>
              <p className="quiet">Examples for Groq and local llama.cpp are in the comments of asterick.toml.</p>
            </>
          )}
        </div>
      </div>
    </ScrollPage>
  );
}
