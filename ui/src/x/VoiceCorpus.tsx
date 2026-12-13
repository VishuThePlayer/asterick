import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ChevronRight, FolderSearch, Trash2, Upload, X } from "lucide-react";
import { Fragment, useRef, useState } from "react";

import {
  api,
  type ImportScan,
  type ToneProfile,
  type VoiceSource,
  type VoiceSourceName,
} from "../api";
import { ago, count } from "../format";
import { InlineEdit } from "../kit/arc/InlineEdit";
import { Button } from "../ui/Button";
import { Fold } from "../ui/Fold";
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
  x_post:
    "Copied from your stored posts. Posts Asterick wrote or autopilot sent are left out.",
  x_reply: "Copied from your stored replies, with the post each answered.",
  x_dm: "From the X archive: in X, Settings, Your account, Download an archive of your data. Drop the zip in the folder.",
  linkedin:
    "From LinkedIn's Get a copy of your data (messages). Drop the zip or messages.csv in the folder.",
  whatsapp:
    "In each chat, Export chat, without media. Drop the .txt files (or their zips) in the folder.",
};

/** Whose name the export files carry, for the sources that need one. */
const NAME_LABEL: Partial<Record<VoiceSourceName, string>> = {
  whatsapp: "Your name in WhatsApp chats",
  linkedin: "Your name on LinkedIn",
  x_dm: "Your X account id (from account.js)",
};

const LEARNED =
  "Only lines you sent are kept, each with the short line you answered. Keys, tokens and one-time codes are never kept, and neither is anything on the never-mention list. Models in the cloud see short snippets only while learning may leave this machine.";

const TONE: Record<string, string> = {
  x_public: "On X, in public",
  x_dm: "In X chats",
  work: "On LinkedIn",
  casual: "In WhatsApp",
};

/** The server's sentence about a tone, read back into figures for a table. Null when it is not in the shape known here: the sentence is then shown as it is. */
function toneFigures(
  profile: ToneProfile,
): { median: string; shares: string[]; words: string } | null {
  const of = (pattern: RegExp) => pattern.exec(profile.summary)?.[1];
  const median = of(/Median (\d+) characters/);
  const shares = [
    of(/(\d+)% start lowercase/),
    of(/(\d+)% end with a full stop/),
    of(/(\d+)% ask something/),
    of(/(\d+)% have an emoji/),
    of(/(\d+)% run over several lines/),
  ];
  const words = of(/Words he leans on: (.+?)\.?$/);
  if (
    median === undefined ||
    words === undefined ||
    shares.some((share) => share === undefined)
  )
    return null;
  return { median, shares: shares.map((share) => `${share}%`), words };
}

/** What it learned about how he talks, tone by tone: counted by code from his own lines. */
export function ToneProfiles() {
  const voice = useQuery({
    queryKey: ["voice"],
    queryFn: api.voice,
    refetchInterval: 60_000,
  });
  const profiles = voice.data?.profiles ?? [];
  if (profiles.length === 0) return null;
  const rows = profiles.map((profile) => ({
    profile,
    figures: toneFigures(profile),
  }));
  const tabular = rows.every((row) => row.figures !== null);
  return (
    <section className="setup-part" aria-labelledby="setup-tones">
      <h3 id="setup-tones" className="x-sub-title">
        How you talk
        <span className="x-sub-note">counted from your own lines</span>
      </h3>
      <div className="setup-table-wrap">
        <table className="setup-table" aria-labelledby="setup-tones">
          <thead>
            <tr>
              <th scope="col">Where</th>
              <th scope="col" className="num">
                Lines
              </th>
              {tabular ? (
                <>
                  <th
                    scope="col"
                    className="num"
                    title="Median length of a line, in characters"
                  >
                    Median
                  </th>
                  <th
                    scope="col"
                    className="num"
                    title="Lines that start with a lowercase letter"
                  >
                    Lowercase
                  </th>
                  <th
                    scope="col"
                    className="num"
                    title="Lines that end with a full stop"
                  >
                    Full stop
                  </th>
                  <th
                    scope="col"
                    className="num"
                    title="Lines that ask something"
                  >
                    Asks
                  </th>
                  <th scope="col" className="num" title="Lines with an emoji">
                    Emoji
                  </th>
                  <th
                    scope="col"
                    className="num"
                    title="Lines that run over several lines"
                  >
                    Multi-line
                  </th>
                </>
              ) : (
                <th scope="col">What was counted</th>
              )}
            </tr>
          </thead>
          <tbody>
            {rows.map(({ profile, figures }) => (
              <Fragment key={profile.tone}>
                <tr
                  className={tabular ? "setup-opens" : undefined}
                  data-open={tabular || undefined}
                >
                  <td>{TONE[profile.tone] ?? profile.tone}</td>
                  <td className="num">
                    {profile.lines.toLocaleString("en-US")}
                  </td>
                  {tabular && figures ? (
                    <>
                      <td className="num">{figures.median}</td>
                      {figures.shares.map((share, index) => (
                        <td key={index} className="num">
                          {share}
                        </td>
                      ))}
                    </>
                  ) : (
                    <td className="grow wrap">
                      {profile.summary
                        .replace(/^\d+ lines\.\s*/, "")
                        .replace("Words he leans on", "Words you lean on")}
                    </td>
                  )}
                </tr>
                {tabular && figures && (
                  <tr className="setup-detail tone-words">
                    <td colSpan={8}>Words you lean on: {figures.words}</td>
                  </tr>
                )}
              </Fragment>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}

/** The review page: what is stored per source, a sample, and the switches and deletes. */
export function VoiceReview() {
  const queryClient = useQueryClient();
  const voice = useQuery({
    queryKey: ["voice"],
    queryFn: api.voice,
    refetchInterval: 30_000,
  });
  const refresh = () => queryClient.invalidateQueries({ queryKey: ["voice"] });
  const change = useMutation({
    mutationFn: (action: () => Promise<unknown>) => action(),
    onSettled: refresh,
  });
  const picker = useRef<HTMLInputElement>(null);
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
  const reread = useMutation({
    mutationFn: api.scanVoiceFolder,
    onSuccess: setScan,
    onSettled: refresh,
  });
  const failure = change.error ?? upload.error ?? reread.error ?? voice.error;
  const data = voice.data;

  return (
    <section className="setup-part" aria-labelledby="setup-sources">
      <div className="setup-part-head">
        <h3 id="setup-sources" className="x-sub-title">
          Voice sources
        </h3>
        {data && (
          <div className="setup-add voice-import">
            <input
              ref={picker}
              type="file"
              multiple
              hidden
              aria-label="Upload an export"
              accept=".txt,.zip,.csv,.js"
              onChange={(event) => {
                const files = Array.from(event.target.files ?? []);
                event.target.value = "";
                if (files.length > 0) upload.mutate(files);
              }}
            />
            <Button
              icon={Upload}
              loading={upload.isPending}
              onClick={() => picker.current?.click()}
            >
              Upload an export
            </Button>
            <Button
              icon={FolderSearch}
              loading={reread.isPending}
              onClick={() => reread.mutate()}
            >
              Read the folder now
            </Button>
          </div>
        )}
      </div>
      <p className="setup-about">
        {LEARNED} The writers are shown your X lines first: once there are{" "}
        {X_LINES_FIRST} of them, lines from chats are kept but not used.
        {data && (
          <>
            {" "}
            Import folder: <code>{data.folder}</code>. Drop a file there and
            press Read the folder now; a file is never read twice.
          </>
        )}
      </p>
      {upload.isPending && (
        <p className="setup-about" role="status">
          Uploading and reading…
        </p>
      )}
      {scan && !upload.isPending && (
        <p className="setup-about" role="status">
          Read {scan.files} file{scan.files === 1 ? "" : "s"}, kept {scan.added}{" "}
          new line{scan.added === 1 ? "" : "s"}.
          {scan.waiting.map((line) => ` ${line}.`)}
        </p>
      )}
      {failure && (
        <p className="error" role="alert">
          {failure.message}
        </p>
      )}
      {voice.isLoading && <SkeletonList rows={5} height={36} />}
      {data && (
        <div className="setup-table-wrap">
          <table className="setup-table" aria-labelledby="setup-sources">
            <thead>
              <tr>
                <th scope="col">Source</th>
                <th scope="col" className="num">
                  Lines
                </th>
                <th scope="col" className="num">
                  In use
                </th>
                <th scope="col" className="num">
                  Last read
                </th>
                <th scope="col" className="act">
                  <span className="sr-only">Delete</span>
                </th>
                <th scope="col" className="ctl">
                  Use
                </th>
              </tr>
            </thead>
            <tbody>
              {data.sources.map((source) => (
                <SourceRows
                  key={source.source}
                  source={source}
                  inUse={linesInUse(source, data.sources)}
                  act={(action) => change.mutate(action)}
                  save={(action) => change.mutateAsync(action)}
                />
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

/** From this many X lines up, the writers are shown X lines only. */
const X_LINES_FIRST = 12;
const X_SOURCES: VoiceSourceName[] = ["x_post", "x_reply"];

/** How many of a source's lines the writers are shown: the server's count, or the X-lines-first rule worked out here. */
function linesInUse(
  source: VoiceSource,
  all: VoiceSource[],
): { lines: number; why: string } {
  if (source.in_use !== undefined)
    return { lines: source.in_use, why: "Counted by the server" };
  if (!source.enabled) return { lines: 0, why: "This source is switched off" };
  if (X_SOURCES.includes(source.source))
    return { lines: source.lines, why: "X lines are always used" };
  const xLines = all
    .filter((one) => one.enabled && X_SOURCES.includes(one.source))
    .reduce((sum, one) => sum + one.lines, 0);
  return xLines >= X_LINES_FIRST
    ? {
        lines: 0,
        why: `Not used while there are ${X_LINES_FIRST} or more X lines (there are ${xLines})`,
      }
    : {
        lines: source.lines,
        why: `Used until there are ${X_LINES_FIRST} X lines (there are ${xLines})`,
      };
}

type SourceProps = {
  source: VoiceSource;
  inUse: { lines: number; why: string };
  act: (action: () => Promise<unknown>) => void;
  save: (action: () => Promise<unknown>) => Promise<unknown>;
};

/** One source: a row of figures with its switch, and behind the name how it is imported, whose name its files carry, and a sample of what is kept. */
function SourceRows({ source, inUse, act, save }: SourceProps) {
  const [open, setOpen] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const nameLabel = NAME_LABEL[source.source];
  const id = `voice-source-${source.source}`;
  return (
    <Fragment>
      <tr
        className="setup-opens"
        data-open={open || undefined}
        data-off={!source.enabled || undefined}
      >
        <td>
          <button
            type="button"
            className="setup-disclose"
            aria-expanded={open}
            aria-controls={id}
            onClick={() => setOpen(!open)}
          >
            <ChevronRight aria-hidden="true" />
            {TITLE[source.source]}
          </button>
        </td>
        <td className="num">{source.lines.toLocaleString("en-US")}</td>
        <td
          className="num"
          title={inUse.why}
          data-on={inUse.lines > 0 || undefined}
        >
          {inUse.lines > 0 ? inUse.lines.toLocaleString("en-US") : "none"}
        </td>
        <td className="num">
          {source.last_run_at
            ? `${ago(source.last_run_at)}${source.last_added === null ? "" : `, +${count(source.last_added)}`}`
            : ""}
        </td>
        <td className="act">
          {source.lines > 0 && (
            <span
              className="setup-row-actions"
              data-open={confirming || undefined}
            >
              {confirming ? (
                <Button
                  size="sm"
                  variant="danger"
                  autoFocus
                  onBlur={() => setConfirming(false)}
                  onClick={() => (
                    setConfirming(false),
                    act(() => api.deleteVoiceSource(source.source))
                  )}
                >
                  Delete all {count(source.lines)} lines?
                </Button>
              ) : (
                <IconButton
                  icon={Trash2}
                  size="sm"
                  label="Delete every line from this source and switch it off"
                  onClick={() => setConfirming(true)}
                />
              )}
            </span>
          )}
        </td>
        <td className="ctl">
          <Switch
            checked={source.enabled}
            label={`Use ${TITLE[source.source]}`}
            onChange={(on) => act(() => api.setVoiceSource(source.source, on))}
          />
        </td>
      </tr>
      <tr className="setup-detail">
        <td colSpan={6}>
          <Fold open={open} id={id}>
            <div className="voice-inside">
              <p>
                {HOW[source.source]}
                {source.note && (
                  <span className="voice-note"> Last: {source.note}.</span>
                )}
              </p>
              {nameLabel && (
                <div className="voice-name">
                  <span>{nameLabel}</span>
                  <InlineEdit
                    value={source.own_name ?? ""}
                    label={nameLabel}
                    placeholder="Not set"
                    onSave={(name) =>
                      save(() => api.setVoiceName(source.source, name))
                    }
                  />
                </div>
              )}
              {source.sample.length > 0 && (
                <ul
                  className="voice-sample"
                  aria-label={`A sample of ${TITLE[source.source]}`}
                >
                  {source.sample.map((line) => (
                    <li key={line.id}>
                      <span className="voice-line">
                        {line.text}
                        {line.context && (
                          <span className="voice-context">
                            answering: {line.context}
                          </span>
                        )}
                      </span>
                      <IconButton
                        icon={X}
                        size="sm"
                        label="Delete this line"
                        onClick={() => act(() => api.deleteVoiceLine(line.id))}
                      />
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </Fold>
        </td>
      </tr>
    </Fragment>
  );
}
