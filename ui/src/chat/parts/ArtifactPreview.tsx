import { Globe, Play, Square, TriangleAlert } from "lucide-react";
import { Component, useEffect, useRef, useState, type ErrorInfo, type ReactNode } from "react";

import type { ArtifactFile } from "./artifact";
import type { Built, Runtime } from "./artifactBuild";
import { frameMessage, frameSrc, MAX_LINES, stalled, type FrameMessage } from "./previewProtocol";
import "./artifact-preview.css";

type Problem = { message: string; line: number | null };
type Line = Extract<FrameMessage, { type: "console" }>;

let runtime: Promise<Runtime> | null = null;

/** The vendored React, fetched once per page and kept. */
async function loadRuntime(files: Record<string, string>): Promise<Runtime> {
  runtime ??= Promise.all(
    Object.entries(files).map(async ([spec, file]) => {
      const response = await fetch(`/artifact-runtime/${file}`);
      if (!response.ok) throw new Error(`the preview's React (${file}) could not be loaded: ${response.status}`);
      return [spec, await response.text()] as const;
    }),
  ).then(Object.fromEntries as (entries: (readonly [string, string])[]) => Runtime);
  runtime.catch(() => {
    runtime = null;
  });
  return runtime;
}

/** Markdown to static HTML with the app's own renderer, loaded only for a Markdown preview. */
async function markdownRenderer(): Promise<(text: string) => string> {
  const [{ renderToStaticMarkup }, { Markdown }, { createElement }] = await Promise.all([import("react-dom/server"), import("../../components/Markdown"), import("react")]);
  return (text: string) => renderToStaticMarkup(createElement(Markdown, null, text));
}

async function build(files: ArtifactFile[], net: boolean): Promise<Built> {
  const builder = await import("./artifactBuild");
  const isMarkdown = (await import("./artifact")).kindOf(files) === "markdown";
  const [loaded, markdown] = await Promise.all([loadRuntime(builder.RUNTIME_FILES), isMarkdown ? markdownRenderer() : Promise.resolve(undefined)]);
  return builder.buildPreview(files, { net, runtime: loaded, markdown });
}

type Props = { files: ArtifactFile[]; title: string; /** Taller, for the side pane. */ tall?: boolean };

/**
 * The artifact run in a sandboxed frame from the server's /artifact-frame, whose own policy gives it an opaque origin
 * and no network. Errors and console lines come back as messages and are drawn here as text; a frame that stops
 * beating is called out, and Stop removes it.
 */
function Preview({ files, title, tall = false }: Props) {
  const frame = useRef<HTMLIFrameElement>(null);
  const [net, setNet] = useState(false);
  const [built, setBuilt] = useState<Built | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const [problems, setProblems] = useState<Problem[]>([]);
  const [lines, setLines] = useState<Line[]>([]);
  const [run, setRun] = useState(0);
  const [stopped, setStopped] = useState(false);
  const [frozen, setFrozen] = useState(false);
  const [ready, setReady] = useState(false);
  const beat = useRef(0);
  const sent = useRef(false);

  // The card redraws often and hands down new arrays of the same files: build again only when the files change.
  const content = files.map((file) => `${file.path}\u0000${file.code}`).join("\u0001");
  const latest = useRef(files);
  latest.current = files;
  useEffect(() => {
    let live = true;
    setBuilt(null);
    setFailed(null);
    build(latest.current, net).then(
      (result) => live && setBuilt(result),
      (error: unknown) => live && setFailed(error instanceof Error ? error.message : String(error)),
    );
    return () => {
      live = false;
    };
  }, [content, net]);

  const html = built?.ok ? built.html : null;

  // A fresh frame for each run: its messages, heartbeat and problems start again.
  useEffect(() => {
    sent.current = false;
    beat.current = Date.now();
    setProblems([]);
    setLines([]);
    setFrozen(false);
    setReady(false);
  }, [html, run]);

  useEffect(() => {
    if (!html || stopped) return;
    const send = () => {
      const target = frame.current?.contentWindow;
      if (!target || sent.current) return;
      sent.current = true;
      beat.current = Date.now();
      // The frame's origin is opaque, so no target origin can name it; what is sent is only the page itself.
      target.postMessage({ type: "render", html }, "*");
    };
    const onMessage = (event: MessageEvent) => {
      const message = frameMessage(event, frame.current?.contentWindow ?? null);
      if (!message) return;
      beat.current = Date.now();
      setFrozen(false);
      if (message.type === "shell") send();
      else if (message.type === "ready") setReady(true);
      else if (message.type === "error") setProblems((was) => (was.length >= 20 ? was : [...was, { message: message.message, line: message.line }]));
      else if (message.type === "console") setLines((was) => [...was, message].slice(-MAX_LINES));
    };
    window.addEventListener("message", onMessage);
    const watch = window.setInterval(() => {
      if (sent.current && stalled(beat.current, Date.now())) setFrozen(true);
    }, 1000);
    return () => {
      window.removeEventListener("message", onMessage);
      window.clearInterval(watch);
    };
  }, [html, stopped, run]);

  const needsNet = built?.ok ? built.bare.length > 0 || built.external.length > 0 : false;
  const buildError = built && !built.ok ? built.error : null;

  return (
    <div className={tall ? "artifact-preview tall" : "artifact-preview"}>
      <div className="artifact-preview-bar">
        {!net ? (
          <button type="button" className="artifact-action" onClick={() => setNet(true)} title="Reloads this preview with esm.sh and cdn.tailwindcss.com allowed, for this preview only">
            <Globe aria-hidden />
            Allow network for this preview
          </button>
        ) : (
          <span className="artifact-preview-net" role="status">
            <Globe aria-hidden />
            Network on for this preview only: esm.sh and cdn.tailwindcss.com
          </span>
        )}
        <span className="artifact-preview-gap" />
        {stopped ? (
          <button type="button" className="artifact-action" onClick={() => { setStopped(false); setRun((count) => count + 1); }}>
            <Play aria-hidden />
            Run again
          </button>
        ) : (
          <button type="button" className="artifact-action" onClick={() => setStopped(true)} disabled={!html} title="Removes the preview frame and everything running in it">
            <Square aria-hidden />
            Stop
          </button>
        )}
      </div>
      {/* The line keeps its place whether the network is on or off, so allowing it moves nothing. */}
      <p className="artifact-preview-hint">
        {net
          ? "The network is on for this preview only."
          : needsNet
            ? `This preview uses ${[...(built?.ok ? built.bare : []), ...(built?.ok ? built.external.map((host) => host.replace(/^https?:\/\//, "")) : [])].slice(0, 4).join(", ")}, which needs the network. Until it is allowed, those parts fail.`
            : "No network: apps that use Tailwind classes or icon and chart packages look bare until the network is allowed."}
      </p>
      <div className="artifact-stage">
        {failed && <PreviewProblem title="The preview could not be built" problems={[{ message: failed, line: null }]} />}
        {buildError && <PreviewProblem title="The preview could not be built" problems={[{ message: buildError.message, line: buildError.line }]} />}
        {!built && !failed && <p className="artifact-stage-note">Building the preview…</p>}
        {html && !stopped && (
          <iframe
            key={`${net}-${run}`}
            ref={frame}
            className={ready ? "artifact-frame ready" : "artifact-frame"}
            title={`Preview: ${title}`}
            sandbox="allow-scripts"
            referrerPolicy="no-referrer"
            src={frameSrc(net)}
          />
        )}
        {stopped && <p className="artifact-stage-note">Stopped. Nothing of the preview is running.</p>}
        {frozen && !stopped && (
          <div className="artifact-stall" role="alert">
            <TriangleAlert aria-hidden />
            <span>The preview is not responding.</span>
            <button type="button" className="artifact-action" onClick={() => setStopped(true)}>
              Stop it
            </button>
          </div>
        )}
        {problems.length > 0 && !stopped && <PreviewProblem title="The preview hit an error" problems={problems} floating />}
      </div>
      {lines.length > 0 && (
        <details className="artifact-console">
          <summary>Console ({lines.length})</summary>
          <ol>
            {lines.map((line, index) => (
              <li key={index} data-level={line.level}>
                {line.text}
              </li>
            ))}
          </ol>
        </details>
      )}
    </div>
  );
}

function PreviewProblem({ title, problems, floating = false }: { title: string; problems: Problem[]; floating?: boolean }) {
  return (
    <div className={floating ? "artifact-problem floating" : "artifact-problem"} role="alert">
      <strong>{title}</strong>
      {problems.map((problem, index) => (
        <pre key={index}>
          {problem.line ? `Line ${problem.line}: ` : ""}
          {problem.message}
        </pre>
      ))}
    </div>
  );
}

/** Whatever goes wrong in the preview stays in the preview. */
class PreviewBoundary extends Component<{ children: ReactNode }, { error: string | null }> {
  state = { error: null as string | null };
  static getDerivedStateFromError(error: unknown) {
    return { error: error instanceof Error ? error.message : String(error) };
  }
  componentDidCatch(error: unknown, info: ErrorInfo) {
    console.warn("artifact preview failed", error, info.componentStack);
  }
  render() {
    if (this.state.error) return <PreviewProblem title="The preview failed" problems={[{ message: this.state.error, line: null }]} />;
    return this.props.children;
  }
}

export function ArtifactPreview(props: Props) {
  return (
    <PreviewBoundary>
      <Preview {...props} />
    </PreviewBoundary>
  );
}

export default ArtifactPreview;
