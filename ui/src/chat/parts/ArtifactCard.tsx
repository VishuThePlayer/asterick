import { Check, Copy, Download, FolderDown } from "lucide-react";
import { useState } from "react";
import { useParams } from "react-router";

import { request } from "../../api";
import { useRuns } from "../runs";
import { entryOf, zipFiles, type Artifact } from "./artifact";
import { PICK_FOLDER } from "./notices";

function download(name: string, data: BlobPart, type: string) {
  const url = URL.createObjectURL(new Blob([data], { type }));
  const link = document.createElement("a");
  link.href = url;
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1_000);
}

const fileName = (path: string) => path.split("/").pop() ?? path;

/**
 * The files of one answer as a card: a file list, the code, Copy, Download (a .zip for several) and Save to folder,
 * which writes them through write_file so the chat's permissions decide. Nothing touches the disk before Save.
 */
export function ArtifactCard({ artifact }: { artifact: Artifact }) {
  const { id } = useParams();
  const session = id ? Number(id) : null;
  const { save } = useRuns();
  const [shown, setShown] = useState(() => entryOf(artifact.files));
  const [copied, setCopied] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const file = artifact.files[shown] ?? artifact.files[0];
  const badge = artifact.source === "canvas" ? "Gemini Canvas" : `${artifact.files.length} ${artifact.files.length === 1 ? "file" : "files"}`;

  const copy = async () => {
    if (!file) return;
    await navigator.clipboard.writeText(file.code);
    setCopied(true);
    setTimeout(() => setCopied(false), 1_500);
  };
  const saveToFolder = async () => {
    if (session === null) return;
    setNote(null);
    // No working folder: the folder chip opens; nothing is picked for him.
    const current = await request<{ workdir: string | null }>(`/api/sessions/${session}/workdir`).catch(() => null);
    if (!current?.workdir) {
      window.dispatchEvent(new CustomEvent(PICK_FOLDER));
      setNote("Pick a working folder, then Save again.");
      return;
    }
    await save(session, artifact.files.map((item) => ({ path: item.path, content: item.code })));
  };

  return (
    <section className="artifact" aria-label={`Artifact: ${artifact.title}`}>
      <header className="artifact-head">
        <span className="artifact-title">{artifact.title}</span>
        <span className="artifact-badge">{badge}</span>
      </header>
      {artifact.unreadable ? (
        <p className="artifact-note">Gemini made this in Canvas, but its code could not be read from the page. Nothing was saved to your PC. Ask for the code as files to get it here.</p>
      ) : (
        <>
          {artifact.partial && <p className="artifact-note">Only the part of the code Gemini's editor showed could be read; it may be incomplete.</p>}
          {artifact.files.length > 1 && (
            <div className="artifact-files" role="tablist" aria-label="Files">
              {artifact.files.map((item, index) => (
                <button key={item.path} type="button" role="tab" aria-selected={index === shown} className="artifact-file" title={item.path} onClick={() => setShown(index)}>
                  {fileName(item.path)}
                </button>
              ))}
            </div>
          )}
          {file && (
            <pre className="artifact-code" aria-label={file.path}>
              <code>{file.code}</code>
            </pre>
          )}
          <div className="artifact-actions">
            <button type="button" className="artifact-action" onClick={() => void copy()} disabled={!file}>
              {copied ? <Check aria-hidden /> : <Copy aria-hidden />}
              {copied ? "Copied" : "Copy"}
            </button>
            <button
              type="button"
              className="artifact-action"
              disabled={!file}
              onClick={() => (artifact.files.length === 1 && file ? download(fileName(file.path), file.code, "text/plain") : download(`${artifact.title.replace(/[^\w.-]+/g, "-") || "artifact"}.zip`, zipFiles(artifact.files).slice().buffer, "application/zip"))}
            >
              <Download aria-hidden />
              {artifact.files.length === 1 ? "Download" : "Download .zip"}
            </button>
            <button type="button" className="artifact-action" disabled={session === null || !artifact.files.length} onClick={() => void saveToFolder()} title="Writes the files into this chat's working folder; you approve each one">
              <FolderDown aria-hidden />
              Save to folder
            </button>
          </div>
          {note && <p className="artifact-note" role="status">{note}</p>}
        </>
      )}
    </section>
  );
}
