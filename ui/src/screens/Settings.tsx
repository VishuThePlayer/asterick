import { ScrollPage } from "../components/ScrollPage";

const SETTINGS: { name: string; table: string; detail: string }[] = [
  { name: "Model", table: "[model]", detail: "base_url, name, window, output, max_steps and thinking for any OpenAI-compatible endpoint." },
  { name: "X handle", table: "[x]", detail: "handle and refresh_every_minutes decide whose posts are read and how often." },
  { name: "Browser bridge", table: "[bridge]", detail: "endpoint of the extension bridge that reads X in your own browser." },
  { name: "Story engine", table: "[engine]", detail: "draft_every_minutes and the [[engine.sources]] the news feed watches." },
];

/** Settings live in harness.toml; this page says where each one is. */
export function Settings() {
  return (
    <ScrollPage>
      <h1 className="page-title">Settings</h1>
      <p className="quiet">Harness reads everything from harness.toml next to the server. Each table below controls one part of the app.</p>
      <dl className="settings-list">
        {SETTINGS.map((item) => (
          <div key={item.name} className="settings-row">
            <dt>
              {item.name} <code>{item.table}</code>
            </dt>
            <dd>{item.detail}</dd>
          </div>
        ))}
      </dl>
      <p className="quiet">
        Examples for Groq and local llama.cpp are in the comments of harness.toml.
      </p>
    </ScrollPage>
  );
}
