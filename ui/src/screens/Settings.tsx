import { ScrollPage } from "../components/ScrollPage";
import "./settings.css";

const SETTINGS: { id: string; name: string; table: string; detail: string }[] = [
  { id: "models", name: "Model", table: "[model]", detail: "base_url, name, window, output, max_steps and thinking for any OpenAI-compatible endpoint." },
  { id: "x", name: "X handle", table: "[x]", detail: "handle and refresh_every_minutes decide whose posts are read and how often." },
  { id: "bridge", name: "Browser bridge", table: "[bridge]", detail: "endpoint of the extension bridge that reads X in your own browser." },
  { id: "engine", name: "Story engine", table: "[engine]", detail: "draft_every_minutes and the [[engine.sources]] the news feed watches." },
];

/** Settings live in asterick.toml; this page says where each one is. */
export function Settings() {
  return (
    <ScrollPage>
      <h1 className="page-title">Settings</h1>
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
      <p className="quiet">
        Examples for Groq and local llama.cpp are in the comments of asterick.toml.
      </p>
    </ScrollPage>
  );
}
