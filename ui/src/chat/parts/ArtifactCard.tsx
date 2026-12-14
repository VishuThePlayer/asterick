import { Check, ChevronLeft, ChevronRight, Copy, Download, ExternalLink, FolderDown, MessageSquareCode, PanelRight, Trash2 } from "lucide-react";
import { lazy, Suspense, useLayoutEffect, useRef, useState } from "react";

import { api } from "../../api";
import { useChatShared } from "../chatShared";
import { useRuns } from "../runs";
import { artifactSig, chatIdOf, entryOf, KEPT_MS, kindOf, previewable, zipFiles, type Artifact, type ArtifactKind } from "./artifact";
import { withFolder } from "./saveFlow";
import "./artifact-preview.css";

const ArtifactPreview = lazy(() => import("./ArtifactPreview"));

function download(name: string, data: BlobPart, type: string) {
  const url = URL.createObjectURL(new Blob([data], { type }));
  const link = document.createElement("a");
  link.href = url;
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1_000);
}

const fileName = (path: string) => path.split("/").pop() ?? path;
const KINDS: Record<ArtifactKind, string> = { html: "Page", react: "React", svg: "SVG", markdown: "Document", code: "Code" };

type Props = {
  artifact: Artifact;
  /** When the answer holding it was said: a kept Gemini chat is cleaned up a week after. */
  at?: string | null;
  /** Who answered, for the source badge. */
  model?: string | null;
};

/**
 * The files of one answer as a card: Code (a file list and the code) and, for a page, a component, an SVG or a
 * document, Preview in a sandboxed frame. Copy, Download (.zip for several) and Save to folder, which writes them through
 * write_file after one approval for the batch. A later version in the chat (same title or entry file) shows here as
 * "v2 of 2"; a Gemini Canvas keeps its link back to the chat it was made in for a week.
 */
export function ArtifactCard({ artifact, at = null, model = null }: Props) {
  const shared = useChatShared();
  const { save } = useRuns();
  const history = shared.artifacts.get(artifactSig(artifact));
  const versions = history?.versions ?? [artifact];
  const own = history?.index ?? 0;
  const [picked, setPicked] = useState(own);
  const shownIndex = Math.min(picked, versions.length - 1);
  const shown = versions[shownIndex] ?? artifact;
  const kind = kindOf(shown.files);
  const canPreview = previewable(kind) && !shown.unreadable && shown.files.length > 0;
  const [tab, setTab] = useState<"code" | "preview">("code");
  const [file, setFile] = useState(() => entryOf(shown.files));
  const [copied, setCopied] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const [forgotten, setForgotten] = useState(false);
  const current = shown.files[Math.min(file, shown.files.length - 1)] ?? shown.files[0];
  const session = shared.session;
  const newest = versions.length - 1;
  const group = history?.group ?? 0;

  const keptGone = shown.openUrl !== null && at !== null && Date.now() - new Date(at).getTime() > KEPT_MS;
  const badge = shown.source === "canvas" ? "Gemini Canvas" : model ? model.split(":").pop() : `${shown.files.length} ${shown.files.length === 1 ? "file" : "files"}`;

  const copy = async () => {
    if (!current) return;
    try {
      await navigator.clipboard.writeText(current.code);
      setCopied(true);
      setTimeout(() => setCopied(false), 1_500);
    } catch {
      setNote("The clipboard refused the copy; select the code and copy it by hand.");
    }
  };
  const saveToFolder = async () => {
    if (session === null) return;
    setNote(null);
    try {
      await withFolder(
        session,
        () => save(session, shown.files.map((item) => ({ path: item.path, content: item.code })), shown.partial),
        (waiting) => setNote(waiting ? "Pick a working folder; the files are saved as soon as you do." : null),
      );
    } catch (error) {
      setNote(error instanceof Error ? error.message : String(error));
    }
  };
  const forget = async () => {
    const chat = shown.openUrl ? chatIdOf(shown.openUrl) : null;
    if (!chat) return;
    try {
      await api.forgetKept(chat);
      setForgotten(true);
    } catch (error) {
      setNote(error instanceof Error ? error.message : String(error));
    }
  };
  const pick = (index: number) => {
    setPicked(index);
    setFile(entryOf(versions[index]?.files ?? []));
  };
  const askForCode = () => {
    const path = shown.files[0]?.path ?? `${shown.title.replace(/[^\w.-]+/g, "") || "App"}.jsx`;
    shared.ask(`Please give me the complete code of that Canvas as fenced files with title="${path}".`);
  };

  // Still being written: the same card, its code tailing in a fixed window, nothing to act on until the fence closes.
  if (artifact.writing) return <WritingCard artifact={artifact} />;

  const geminiLink =
    shown.openUrl && !forgotten ? (
      keptGone ? (
        <span className="artifact-note">The Gemini chat this came from was cleaned up after a week.</span>
      ) : (
        <>
          <a className="artifact-action" href={shown.openUrl} target="_blank" rel="noreferrer noopener">
            <ExternalLink aria-hidden />
            Open in Gemini
          </a>
          <button type="button" className="artifact-action quiet" onClick={() => void forget()} title="Deletes the kept Gemini chat; the files here stay">
            <Trash2 aria-hidden />
            Forget this chat
          </button>
        </>
      )
    ) : null;

  return (
    <section className="artifact" id={`artifact-g${group}-v${own + 1}`} aria-label={`Artifact: ${shown.title}`}>
      <header className="artifact-head">
        <span className="artifact-title">{shown.title}</span>
        <span className="artifact-kind">{KINDS[kind]}</span>
        <span className="artifact-badge">{badge}</span>
        {versions.length > 1 && (
          <span className="artifact-versions" role="group" aria-label="Versions">
            <button type="button" aria-label="Earlier version" disabled={shownIndex === 0} onClick={() => pick(shownIndex - 1)}>
              <ChevronLeft aria-hidden />
            </button>
            <span aria-live="polite">
              v{shownIndex + 1} of {versions.length}
            </span>
            <button type="button" aria-label="Later version" disabled={shownIndex === newest} onClick={() => pick(shownIndex + 1)}>
              <ChevronRight aria-hidden />
            </button>
          </span>
        )}
      </header>
      {own < newest && (
        <p className="artifact-note">
          <a className="link" href={`#artifact-g${group}-v${newest + 1}`} onClick={(event) => { event.preventDefault(); document.getElementById(`artifact-g${group}-v${newest + 1}`)?.scrollIntoView({ behavior: "smooth", block: "center" }); }}>
            Updated later: v{newest + 1}
          </a>
        </p>
      )}
      {shown.unreadable ? (
        <>
          <p className="artifact-note">Gemini made this in Canvas, but its code could not be read from the page. Nothing was saved to your PC.</p>
          <div className="artifact-actions">
            {geminiLink}
            <button type="button" className="artifact-action" disabled={shared.running || session === null} onClick={askForCode}>
              <MessageSquareCode aria-hidden />
              Ask for the code
            </button>
          </div>
        </>
      ) : (
        <>
          {shown.partial && <p className="artifact-note">Only the part of the code Gemini's editor showed could be read; it may be incomplete.</p>}
          {canPreview && (
            <div className="artifact-tabs" role="tablist" aria-label="View">
              <button type="button" role="tab" aria-selected={tab === "code"} onClick={() => setTab("code")}>
                Code
              </button>
              <button type="button" role="tab" aria-selected={tab === "preview"} onClick={() => setTab("preview")}>
                Preview
              </button>
            </div>
          )}
          {tab === "preview" && canPreview ? (
            <Suspense fallback={<p className="artifact-stage-note">Loading the preview…</p>}>
              <ArtifactPreview files={shown.files} title={shown.title} />
            </Suspense>
          ) : (
            <div className={shown.files.length > 1 ? "artifact-body split" : "artifact-body"}>
              {shown.files.length > 1 && (
                <div className="artifact-files" role="tablist" aria-label="Files" aria-orientation="vertical">
                  {shown.files.map((item, index) => (
                    <button key={item.path} type="button" role="tab" aria-selected={item === current} className="artifact-file" title={item.path} onClick={() => setFile(index)}>
                      {fileName(item.path)}
                    </button>
                  ))}
                </div>
              )}
              {current && (
                <pre className="artifact-code" aria-label={current.path} tabIndex={0}>
                  <code>{current.code}</code>
                </pre>
              )}
            </div>
          )}
          <div className="artifact-actions">
            <button type="button" className="artifact-action" disabled={session === null || !shown.files.length || shared.running} onClick={() => void saveToFolder()} title="Writes the files into this chat's working folder after you approve them, all in one card">
              <FolderDown aria-hidden />
              Save to folder
            </button>
            <button type="button" className="artifact-action" onClick={() => void copy()} disabled={!current}>
              {copied ? <Check aria-hidden /> : <Copy aria-hidden />}
              {copied ? "Copied" : "Copy"}
            </button>
            <button
              type="button"
              className="artifact-action"
              disabled={!current}
              onClick={() =>
                shown.files.length === 1 && current
                  ? download(fileName(current.path), current.code, "text/plain")
                  : download(`${shown.title.replace(/[^\w.-]+/g, "-") || "artifact"}.zip`, zipFiles(shown.files).slice().buffer, "application/zip")
              }
            >
              <Download aria-hidden />
              {shown.files.length === 1 ? "Download" : "Download .zip"}
            </button>
            {canPreview && (
              <button type="button" className="artifact-action" onClick={() => shared.openPane(shown)} title="A larger preview beside the chat">
                <PanelRight aria-hidden />
                Open in side pane
              </button>
            )}
            {geminiLink}
          </div>
        </>
      )}
      {note && (
        <p className="artifact-note" role="status">
          {note}
        </p>
      )}
    </section>
  );
}

/** The artifact while its last file is written: "Writing App.jsx", the line count, and the code growing in a fixed window. */
function WritingCard({ artifact }: { artifact: Artifact }) {
  const file = artifact.files.at(-1);
  const tail = useRef<HTMLPreElement>(null);
  const lines = file ? file.code.split("\n").length : 0;
  useLayoutEffect(() => {
    const box = tail.current;
    if (box) box.scrollTop = box.scrollHeight;
  }, [file?.code]);
  return (
    <section className="artifact artifact-writing" aria-label={`Writing ${file?.path ?? artifact.title}`} aria-busy="true">
      <header className="artifact-head">
        <span className="artifact-title">Writing {file ? fileName(file.path) : artifact.title}</span>
        <span className="artifact-badge">{lines} {lines === 1 ? "line" : "lines"}</span>
      </header>
      <div className="artifact-body">
        <pre ref={tail} className="artifact-code artifact-code-writing" aria-label={file?.path} tabIndex={0}>
          <code>{file?.code ?? ""}</code>
        </pre>
      </div>
    </section>
  );
}
