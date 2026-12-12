import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Trash2, X } from "lucide-react";
import { useState } from "react";

import { api, type ImportScan, type VoiceSource, type VoiceSourceName } from "../api";
import { ago, count } from "../format";
import { Button } from "../ui/Button";
import { Input } from "../ui/Field";
import { IconButton } from "../ui/IconButton";
import { SkeletonList } from "../ui/Skeleton";
import { Switch } from "../ui/Switch";

const TITLE: Record<VoiceSourceName, string> = {
  x_post: "X posts",
  x_reply: "X replies",
  x_dm: "X chats",
  linkedin: "LinkedIn messages",
  whatsapp: "WhatsApp",
};

const HOW: Record<VoiceSourceName, string> = {
  x_post: "Copied from your stored posts. Posts Asterick wrote or autopilot sent are left out.",
  x_reply: "Copied from your stored replies, with the post each answered.",
  x_dm: "From the X archive: in X, Settings, Your account, Download an archive of your data. Drop the zip in the folder.",
  linkedin: "From LinkedIn's Get a copy of your data (messages). Drop the zip or messages.csv in the folder.",
  whatsapp: "In each chat, Export chat, without media. Drop the .txt files (or their zips) in the folder.",
};

/** Whose name the export files carry, for the sources that need one. */
const NAME_LABEL: Partial<Record<VoiceSourceName, string>> = {
  whatsapp: "Your name in WhatsApp chats",
  linkedin: "Your name on LinkedIn",
  x_dm: "Your X account id (from account.js)",
};

const LEARNED = "Only lines you sent are kept, each with the short line you answered. Keys, tokens and one-time codes are never kept, and neither is anything on the never-mention list. Models in the cloud see short snippets only while learning may leave this machine.";

/** What it learned about how he talks, tone by tone: counted by code from his own lines. */
export function ToneProfiles() {
  const voice = useQuery({ queryKey: ["voice"], queryFn: api.voice, refetchInterval: 60_000 });
  const profiles = voice.data?.profiles ?? [];
  if (profiles.length === 0) return null;
  const TONE: Record<string, string> = { x_public: "On X, in public", x_dm: "In X chats", work: "On LinkedIn", casual: "In WhatsApp" };
  return (
    <section className="learned-section">
      <h3 className="x-sub-title">How you talk</h3>
      <ul className="rule-list">
        {profiles.map((profile) => (
          <li key={profile.tone} className="rule">
            <div className="rule-main">
              <span>{TONE[profile.tone] ?? profile.tone}</span>
              <span className="mono">{profile.summary}</span>
            </div>
          </li>
        ))}
      </ul>
    </section>
  );
}

/** The review page: what is stored per source, a sample, and the switches and deletes. */
export function VoiceReview() {
  const queryClient = useQueryClient();
  const voice = useQuery({ queryKey: ["voice"], queryFn: api.voice, refetchInterval: 30_000 });
  const refresh = () => queryClient.invalidateQueries({ queryKey: ["voice"] });
  const change = useMutation({ mutationFn: (action: () => Promise<unknown>) => action(), onSettled: refresh });
  const act = (action: () => Promise<unknown>) => change.mutate(action);
  const [scan, setScan] = useState<ImportScan | null>(null);
  const upload = useMutation({
    mutationFn: async (files: File[]) => {
      let last: ImportScan = { files: 0, added: 0, waiting: [] };
      for (const file of files) last = await api.uploadVoiceFile(file);
      return last;
    },
    onSuccess: setScan,
    onSettled: refresh,
  });
  const reread = useMutation({ mutationFn: api.scanVoiceFolder, onSuccess: setScan, onSettled: refresh });
  const failure = change.error ?? upload.error ?? reread.error ?? voice.error;
  const data = voice.data;

  return (
    <>
      <section className="learned-section">
        <h3 className="x-sub-title">Voice sources</h3>
        <p className="quiet">{LEARNED}</p>
        <p className="quiet">The writers are shown your X lines first. Once there are {X_LINES_FIRST} of them, lines from chats are kept but not used.</p>
        {voice.isLoading && <SkeletonList />}
        {data && (
          <>
            <p className="quiet">
              Import folder: <span className="mono">{data.folder}</span>. Drop a file there and press Read the folder now; a file is never read twice.
            </p>
            <div className="reply-form">
              <input
                type="file"
                multiple
                aria-label="Upload an export"
                accept=".txt,.zip,.csv,.js"
                onChange={(event) => {
                  const files = Array.from(event.target.files ?? []);
                  event.target.value = "";
                  if (files.length > 0) upload.mutate(files);
                }}
              />
              <Button loading={reread.isPending} onClick={() => reread.mutate()}>
                Read the folder now
              </Button>
            </div>
            {upload.isPending && <p className="mono">Uploading and reading…</p>}
            {scan && (
              <p className="mono">
                Read {scan.files} file{scan.files === 1 ? "" : "s"}, kept {scan.added} new line{scan.added === 1 ? "" : "s"}.
                {scan.waiting.map((line) => ` ${line}.`)}
              </p>
            )}
          </>
        )}
        {failure && <p className="error">{failure.message}</p>}
      </section>

      {data?.sources.map((source) => <SourceCard key={source.source} source={source} inUse={linesInUse(source, data.sources)} act={act} />)}
    </>
  );
}

/** From this many X lines up, the writers are shown X lines only. */
const X_LINES_FIRST = 12;
const X_SOURCES: VoiceSourceName[] = ["x_post", "x_reply"];

/** How many of a source's lines the writers are shown: the server's count, or the X-lines-first rule worked out here. */
function linesInUse(source: VoiceSource, all: VoiceSource[]): { lines: number; why: string } {
  if (source.in_use !== undefined) return { lines: source.in_use, why: "Counted by the server" };
  if (!source.enabled) return { lines: 0, why: "This source is switched off" };
  if (X_SOURCES.includes(source.source)) return { lines: source.lines, why: "X lines are always used" };
  const xLines = all.filter((one) => one.enabled && X_SOURCES.includes(one.source)).reduce((sum, one) => sum + one.lines, 0);
  return xLines >= X_LINES_FIRST
    ? { lines: 0, why: `Not used while there are ${X_LINES_FIRST} or more X lines (there are ${xLines})` }
    : { lines: source.lines, why: `Used until there are ${X_LINES_FIRST} X lines (there are ${xLines})` };
}

function SourceCard({ source, inUse, act }: { source: VoiceSource; inUse: { lines: number; why: string }; act: (action: () => Promise<unknown>) => void }) {
  const [name, setName] = useState(source.own_name ?? "");
  const nameLabel = NAME_LABEL[source.source];
  return (
    <section className="learned-section">
      <div className="loop-line">
        <Switch checked={source.enabled} label={`Use ${TITLE[source.source]}`} onChange={(on) => act(() => api.setVoiceSource(source.source, on))} />
        <h4 className="voice-source-title">{TITLE[source.source]}</h4>
        <span className="mono" title={inUse.why}>
          {count(source.lines)} line{source.lines === 1 ? "" : "s"} · <strong className={inUse.lines > 0 ? "in-use" : undefined}>{inUse.lines > 0 ? `${count(inUse.lines)} in use` : "none in use"}</strong>
          {source.last_run_at ? ` · last read ${ago(source.last_run_at)}${source.last_added === null ? "" : `, +${source.last_added}`}` : ""}
        </span>
        {source.lines > 0 && (
          <IconButton
            icon={Trash2}
            size="sm"
            label="Delete every line from this source and switch it off"
            onClick={() => {
              if (window.confirm(`Delete all ${source.lines} lines from ${TITLE[source.source]}? It will be switched off.`)) act(() => api.deleteVoiceSource(source.source));
            }}
          />
        )}
      </div>
      <p className="quiet">{HOW[source.source]}</p>
      {nameLabel && (
        <form
          className="reply-form"
          onSubmit={(event) => {
            event.preventDefault();
            act(() => api.setVoiceName(source.source, name));
          }}
        >
          <Input aria-label={nameLabel} placeholder={nameLabel} value={name} onChange={(event) => setName(event.target.value)} />
          <Button type="submit" disabled={name.trim() === (source.own_name ?? "")}>
            Save
          </Button>
        </form>
      )}
      {source.note && <span className="mono muted">{source.note}</span>}
      {source.sample.length > 0 && (
        <ul className="author-list">
          {source.sample.map((line) => (
            <li key={line.id} className="author-row">
              <div className="author-main">
                <span>{line.text}</span>
                {line.context && <span className="mono muted">answering: {line.context}</span>}
              </div>
              <IconButton icon={X} size="sm" label="Delete this line" onClick={() => act(() => api.deleteVoiceLine(line.id))} />
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
