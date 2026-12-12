import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Trash2, X } from "lucide-react";
import { useState } from "react";

import { api, type ImportScan, type VoiceSource, type VoiceSourceName } from "../api";
import { ago } from "../format";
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
      <h2 className="section-title">How you talk</h2>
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
  const check = useMutation({ mutationFn: api.checkVoice, onSettled: refresh });
  const failure = change.error ?? upload.error ?? reread.error ?? check.error ?? voice.error;
  const data = voice.data;

  return (
    <>
      <section className="learned-section">
        <h2 className="section-title">How you talk</h2>
        <p className="quiet">{LEARNED}</p>
        {voice.isLoading && <SkeletonList />}
        {data && (
          <>
            <p className="quiet">
              Import folder: <span className="mono">{data.folder}</span>. A file dropped there is read within ten minutes, and never twice.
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

      {data?.sources.map((source) => <SourceCard key={source.source} source={source} act={act} />)}

      <section className="learned-section">
        <h2 className="section-title">Can a judge tell your lines from its drafts?</h2>
        <p className="quiet">A model is shown a line you wrote beside a line Asterick wrote and picks the one a person typed. Near 50% means the drafts sound like you.</p>
        <Button loading={check.isPending} onClick={() => check.mutate()}>
          Run the check
        </Button>
        {check.data && <p className="mono">{check.data.note}</p>}
        {!check.data && data?.check?.note && (
          <p className="mono">
            {ago(data.check.at)}: {data.check.note}
          </p>
        )}
      </section>
    </>
  );
}

function SourceCard({ source, act }: { source: VoiceSource; act: (action: () => Promise<unknown>) => void }) {
  const [name, setName] = useState(source.own_name ?? "");
  const nameLabel = NAME_LABEL[source.source];
  return (
    <section className="learned-section">
      <div className="loop-line">
        <Switch checked={source.enabled} label={`Use ${TITLE[source.source]}`} onChange={(on) => act(() => api.setVoiceSource(source.source, on))} />
        <h2 className="section-title">{TITLE[source.source]}</h2>
        <span className="mono">
          {source.lines} line{source.lines === 1 ? "" : "s"}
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
