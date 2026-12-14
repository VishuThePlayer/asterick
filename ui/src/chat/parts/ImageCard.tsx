import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ChevronLeft, ChevronRight, Copy, Download, FolderDown, ImagePlus, Layers, MoreHorizontal, PencilLine, RefreshCw, Trash2 } from "lucide-react";
import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { Link } from "react-router";

import { api, imageUrl, type ImageAsk } from "../../api";
import { Popover } from "../../kit/arc/Popover";
import { useChatShared } from "../chatShared";
import { attachImage, fillComposer, setComposerExtras } from "../composerState";
import { isQueuedCard } from "../drawQueue";
import { useRuns } from "../runs";
import type { Part } from "../turns";
import { ACTION_LABELS, failureView, localTime, type ImageAction } from "./imageFailure";
import { ImageDeveloping, ImageFrame } from "./ImageDeveloping";
import { ImageLightbox } from "./ImageLightbox";
import { downloadName, variationPrompt, type ImagePart, type ImageShot } from "./imageReducer";
import { pictureLink } from "./notes";
import { withFolder } from "./saveFlow";
import { useCaptchaCleared } from "./useCaptchaCleared";
import "./image-card.css";

/** When each picture's reveal began, so a card redrawn mid-reveal (the run ending and the log reloading) carries on. */
const reveals = new Map<string, number>();
const TINY_MS = 250;
const FOCUS_MS = 700;

type RevealProps = {
  session: number;
  shot: ImageShot;
  part: ImagePart;
  /** It arrived while this page watched: it develops. A picture read back from the log is simply there. */
  live: boolean;
  small?: boolean;
  active?: boolean;
  onOpen: (shot: ImageShot) => void;
};

/**
 * One picture coming up: the 24 px blur-up at once, the preview decoded off screen (never half painted), then focus
 * pulled over 700 ms while the print darkens to its tones, and the grain last. The frame takes the real ratio meanwhile.
 */
function RevealImage({ session, shot, part, live: watched, small = false, active = false, onOpen }: RevealProps) {
  const reduced = !!useReducedMotion();
  // The run ending redraws the card from the stored log: a reveal begun moments ago carries on rather than snapping.
  const begun = reveals.get(shot.imageId);
  const live = watched || (begun !== undefined && Date.now() - begun < TINY_MS + FOCUS_MS + 400);
  const started = useRef(reveals.get(shot.imageId) ?? (live ? Date.now() : 0));
  if (live && !reveals.has(shot.imageId)) reveals.set(shot.imageId, started.current);
  const [src, setSrc] = useState<string | null>(null);
  const [broken, setBroken] = useState(false);
  const [settled, setSettled] = useState(!live);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let live = true;
    setBroken(false);
    const load = async (url: string) => {
      const image = new Image();
      image.src = url;
      await image.decode();
      return url;
    };
    const preview = imageUrl(session, shot.imageId, "preview");
    load(preview)
      .catch(() => load(imageUrl(session, shot.imageId)))
      .then(
        (url) => live && setSrc(url),
        () => live && setBroken(true),
      );
    return () => {
      live = false;
    };
  }, [session, shot.imageId, attempt]);

  // How far the reveal already is (a redraw mid-reveal starts from there, not from the blur).
  const since = live ? Date.now() - started.current : FOCUS_MS + TINY_MS;
  const progress = Math.min(1, Math.max(0, (since - TINY_MS) / FOCUS_MS));
  useEffect(() => {
    if (!src || settled) return;
    const timer = window.setTimeout(() => setSettled(true), reduced ? 150 : Math.max(0, FOCUS_MS * (1 - progress)) + 50);
    return () => window.clearTimeout(timer);
  }, [src, settled, reduced, progress]);

  const from = reduced
    ? { opacity: 0 }
    : { opacity: progress, filter: `blur(${18 * (1 - progress)}px) saturate(${0.7 + 0.3 * progress}) brightness(${1.06 - 0.06 * progress})`, scale: 1.03 - 0.03 * progress };
  const to = reduced ? { opacity: 1 } : { opacity: 1, filter: "blur(0px) saturate(1) brightness(1)", scale: 1 };
  const showTiny = shot.tiny && !settled;

  return (
    <ImageFrame
      prompt={part.prompt}
      aspect={part.aspect}
      stage="saving"
      state={settled ? "done" : "running"}
      small={small}
      label={part.prompt}
      real={src ? { width: shot.width, height: shot.height } : null}
    >
      {showTiny && (
        <motion.img
          className="img-layer img-tiny"
          src={shot.tiny ?? undefined}
          alt=""
          aria-hidden
          initial={{ opacity: live && since < TINY_MS ? 0 : 1 }}
          animate={{ opacity: 1 }}
          transition={{ duration: reduced ? 0.15 : TINY_MS / 1000 }}
        />
      )}
      {src && (
        <motion.img
          className="img-photo"
          src={src}
          alt={part.prompt}
          layoutId={reduced ? undefined : `img-${shot.imageId}`}
          initial={live ? from : false}
          animate={to}
          transition={{ duration: reduced ? 0.15 : (FOCUS_MS * (1 - progress)) / 1000, ease: [0.22, 1, 0.36, 1] }}
          style={active ? { outline: "2px solid var(--focus)", outlineOffset: -2 } : undefined}
        />
      )}
      {src && (
        <button type="button" className="img-open" aria-label={`Open the picture: ${part.prompt}`} onClick={() => onOpen(shot)} />
      )}
      {broken && (
        <div className="img-overlay">
          <p className="img-overlay-title">The picture could not be loaded.</p>
          <button type="button" className="img-ghost" onClick={() => setAttempt((count) => count + 1)}>
            Try again
          </button>
        </div>
      )}
    </ImageFrame>
  );
}

type ActionProps = { icon: ReactNode; label: string; onClick?: () => void; href?: string; download?: string; disabled?: boolean; labelled?: boolean; expanded?: boolean };

/** An action: the first two keep their label; the rest show it on hover and focus. */
function Action({ icon, label, onClick, href, download, disabled, labelled = false, expanded }: ActionProps) {
  const className = labelled ? "img-action" : "img-action icon";
  const body = (
    <>
      {icon}
      <span className="img-action-label">{label}</span>
    </>
  );
  if (href)
    return (
      <a className={className} href={href} download={download} aria-label={labelled ? undefined : label}>
        {body}
      </a>
    );
  return (
    <button type="button" className={className} onClick={onClick} disabled={disabled} aria-label={labelled ? undefined : label} aria-expanded={expanded}>
      {body}
    </button>
  );
}

/** What a failure shows, inside the frame at the frame's size, with its own buttons. */
function FailureOverlay({ part, onAction, queuedFor, cleared, openLabel }: { part: ImagePart; onAction: (action: ImageAction) => void; queuedFor: string | null; cleared: boolean; openLabel: string }) {
  if (!part.failure) return null;
  const view = failureView(part.failure, part.startedAt, cleared);
  const label = (action: ImageAction) => (action === "try_at" ? `Try at ${localTime(part.failure?.retryAt ?? null) ?? "then"}` : action === "open_gemini" ? openLabel : ACTION_LABELS[action]);
  return (
    <motion.div className="img-overlay" role="alert" initial={{ opacity: 0 }} animate={{ opacity: 1 }} transition={{ duration: 0.3, delay: 0.15 }}>
      <p className="img-overlay-title">{view.title}</p>
      {view.quote && <blockquote>{view.quote}</blockquote>}
      {view.body && <p className="img-overlay-body">{view.body}</p>}
      {queuedFor ? (
        <p className="img-overlay-body">Queued for {queuedFor}. Keep this chat open.</p>
      ) : (
        <div className="img-actions">
          {view.actions.map((action) =>
            action === "settings" ? (
              <Link key={action} className="img-action" to="/settings#system">
                {ACTION_LABELS.settings}
              </Link>
            ) : (
              <button key={action} type="button" className="img-action" onClick={() => onAction(action)}>
                {label(action)}
              </button>
            ),
          )}
        </div>
      )}
    </motion.div>
  );
}

/**
 * A picture in the chat, from the Image chip, the generate_image tool or an answer. While it is made it develops in a
 * frame at the asked ratio with the true stage; when it lands it comes into focus; then it can be opened, downloaded,
 * saved, regenerated (as the next version of this card), varied, edited, or used in the next message.
 */
export function ImageCard({ part: given }: { part: Part }) {
  const shared = useChatShared();
  const runs = useRuns();
  const queryClient = useQueryClient();
  const session = shared.session;
  const history = given.kind === "image" ? shared.images.get(given.id) : undefined;
  const versions = history?.versions ?? (given.kind === "image" ? [given] : []);
  const own = history?.index ?? 0;
  const [picked, setPicked] = useState<number | null>(null);
  const shownIndex = Math.min(picked ?? own, versions.length - 1);
  let part = versions[shownIndex] ?? (given.kind === "image" ? given : null);
  const [active, setActive] = useState(0);
  const [open, setOpen] = useState<string | null>(null);
  const [editing, setEditing] = useState(false);
  const [edit, setEdit] = useState("");
  const [menu, setMenu] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const [cancelling, setCancelling] = useState(false);
  const [dismissed, setDismissed] = useState(false);
  const [queuedFor, setQueuedFor] = useState<string | null>(null);
  const [deleted, setDeleted] = useState<string[]>([]);
  const sawRunning = useRef(given.kind === "image" && given.status === "running");
  const more = useRef<HTMLButtonElement>(null);
  const opener = useRef<HTMLElement | null>(null);
  if (given.kind === "image" && given.status === "running") sawRunning.current = true;

  const captcha = part?.status === "failed" && (part.failure?.code === "captcha" || part.failure?.code === "captcha_paused");
  const cleared = useCaptchaCleared(captcha);
  const listed = useQuery({ queryKey: ["chat-images", session], queryFn: () => api.chatImages(session as number), enabled: session !== null && part?.status === "done", retry: false, staleTime: 30_000 });

  // A quota with a time to try again at: queued once, while this chat stays open.
  // The card redraws often: the timer is armed once per queue, with the latest card and chat read when it fires.
  const latest = useRef({ part, draw: shared.draw });
  latest.current = { part, draw: shared.draw };
  const retryAt = part?.failure?.retryAt ?? null;
  useEffect(() => {
    if (!queuedFor || !retryAt) return;
    const wait = Math.max(0, new Date(retryAt).getTime() - Date.now());
    const timer = window.setTimeout(() => {
      setQueuedFor(null);
      const { part: queued, draw: redraw } = latest.current;
      if (queued) redraw(askOf(queued));
    }, wait);
    return () => window.clearTimeout(timer);
  }, [queuedFor, retryAt]);

  useEffect(() => {
    if (given.kind === "image" && given.status !== "running") setCancelling(false);
  }, [given]);

  if (!part || part.kind !== "image") return null;
  if (dismissed) return <p className="img-deleted">Picture request dismissed.</p>;

  const known = listed.isSuccess ? new Set(listed.data.map((row) => row.id)) : null;
  const gone = (id: string) => deleted.includes(id) || (known !== null && !known.has(id));
  // A picture from an answer is stored by id alone: its size and prompt come from the chat's picture list.
  const rows = new Map((listed.data ?? []).map((row) => [row.id, row]));
  const shots = part.images
    .filter((shot) => !gone(shot.imageId))
    .map((shot) => {
      const row = rows.get(shot.imageId);
      return row && (!shot.width || !shot.height) ? { ...shot, width: row.width, height: row.height } : shot;
    });
  const firstRow = rows.get(part.images[0]?.imageId ?? "");
  if (part.source === "answer" && firstRow && (!part.prompt || part.aspect === "1:1")) part = { ...part, prompt: part.prompt || firstRow.prompt, aspect: firstRow.aspect || part.aspect };
  const removed = part.images.length - shots.length;
  const current = shots[Math.min(active, shots.length - 1)];
  const models = new Map((listed.data ?? []).map((row) => [row.id, row.model]));
  // "Open Gemini" follows the site that drew it: AI Studio's pictures open AI Studio.
  const siteLink = pictureLink(part.failure?.model ?? models.get(part.images[0]?.imageId ?? "") ?? null, part.failure?.chatUrl ?? null);
  // Drawing while the chat runs is fine: the request waits its turn, shown at once as "Queued, 1 ahead".
  // Saving needs the run, so it waits for the chat.
  const busy = session === null;
  const saving = shared.running || session === null;

  const draw = (ask: ImageAsk) => {
    setNote(null);
    shared.draw(ask);
  };
  // Drawn in place of the failed call: the server does not store the ask a second time.
  const again = () => draw({ ...askOf(part), again: true });
  const onAction = (action: ImageAction) => {
    switch (action) {
      case "edit_prompt":
        setComposerExtras(session, { image: true, aspect: part.aspect });
        fillComposer(session, part.prompt);
        return;
      case "try_at":
        setQueuedFor(localTime(part.failure?.retryAt ?? null));
        return;
      case "dismiss":
        setDismissed(true);
        return;
      case "open_tab":
      case "open_gemini":
        window.open(siteLink.href, "_blank", "noopener,noreferrer");
        return;
      case "settings":
        return;
      default:
        again();
    }
  };
  const openLightbox = (shot: ImageShot) => {
    opener.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    setActive(Math.max(0, shots.findIndex((item) => item.imageId === shot.imageId)));
    setOpen(shot.imageId);
  };
  const closeLightbox = () => {
    setOpen(null);
    // The focus goes back to the card it came from.
    window.setTimeout(() => opener.current?.focus(), 0);
  };
  const saveToFolder = async () => {
    if (session === null || !current) return;
    try {
      await withFolder(session, () => runs.saveImage(session, current.imageId), (waiting) => setNote(waiting ? "Pick a working folder; the picture is saved as soon as you do." : null));
    } catch (error) {
      setNote(error instanceof Error ? error.message : String(error));
    }
  };
  const remove = async () => {
    setMenu(false);
    if (session === null || !current) return;
    try {
      await api.deleteImage(session, current.imageId);
      setDeleted((was) => [...was, current.imageId]);
      await queryClient.invalidateQueries({ queryKey: ["chat-images", session] });
    } catch (error) {
      setNote(error instanceof Error ? error.message : String(error));
    }
  };
  const copyPrompt = async () => {
    setMenu(false);
    try {
      await navigator.clipboard.writeText(part.prompt);
      setNote("Prompt copied.");
    } catch {
      setNote("The clipboard refused the copy.");
    }
  };

  const extra = part.count === 1 && shots.length > 1;
  const live = sawRunning.current;
  const failedState = part.failure && failureView(part.failure, null, cleared).paused ? "paused" : "failed";

  return (
    <section className="image-card" aria-label={`Picture: ${part.prompt}`}>
      <p className="image-card-prompt" title={part.prompt}>
        {part.prompt || (part.source === "answer" ? "Drawn by Gemini in this answer" : "")}
      </p>
      {part.fromImage && <p className="image-card-parent">Edited from {part.fromImage}</p>}
      {part.status === "running" && session !== null && (
        <ImageDeveloping
          part={part}
          cancelling={cancelling}
          onCancel={() => {
            // A request still waiting its turn leaves the line; one being drawn is stopped.
            if (isQueuedCard(part.id)) return runs.unqueue(session, part.id);
            setCancelling(true);
            runs.stop(session);
          }}
        />
      )}
      {/* A picture that was not made is a one-line slip: no empty box the size of the picture. */}
      {part.status === "failed" && (
        <div className="img-failed-slip" data-state={failedState} role="group" aria-label={`Picture not made: ${part.prompt}`}>
          <FailureOverlay part={part} onAction={onAction} queuedFor={queuedFor} cleared={cleared} openLabel={siteLink.label} />
        </div>
      )}
      {part.status === "done" && session !== null && (
        <>
          {shots.length > 0 && (
            <div className="image-grid">
              {(extra ? shots.slice(Math.min(active, shots.length - 1), Math.min(active, shots.length - 1) + 1) : shots).map((shot) => (
                <RevealImage key={shot.imageId} session={session} shot={shot} part={part} live={live} active={!extra && shots.length > 1 && shot === current} onOpen={openLightbox} />
              ))}
              {part.missing.map((miss, index) => (
                <ImageFrame key={`missing-${index}`} prompt={part.prompt} aspect={part.aspect} stage="saving" state="failed" small label="A picture that did not come">
                  <div className="img-overlay">
                    <p className="img-overlay-title">{miss.message || "This one did not come."}</p>
                    <button type="button" className="img-ghost" disabled={busy} onClick={() => draw({ prompt: part.prompt, aspect: part.aspect, count: 1, ...(part.fromImage ? { from_image: part.fromImage } : {}) })}>
                      Try this one again
                    </button>
                  </div>
                </ImageFrame>
              ))}
            </div>
          )}
          {extra && (
            <div className="img-strip" role="tablist" aria-label="Pictures">
              {shots.map((shot, index) => (
                <button key={shot.imageId} type="button" role="tab" aria-current={index === active} aria-label={`Picture ${index + 1}`} onClick={() => setActive(index)}>
                  <img src={imageUrl(session, shot.imageId, "preview")} alt="" />
                </button>
              ))}
            </div>
          )}
          {removed > 0 && <p className="img-deleted">{removed === 1 ? "Picture deleted." : `${removed} pictures deleted.`}</p>}
          {current && (
            <motion.div className="img-actions" initial={live ? { opacity: 0 } : false} animate={{ opacity: 1 }} transition={{ duration: 0.15, delay: live ? 0.9 : 0 }}>
              <Action labelled icon={<Download aria-hidden />} label="Download" href={imageUrl(session, current.imageId)} download={downloadName(part.prompt, current.imageId, listed.data?.find((row) => row.id === current.imageId)?.mime)} />
              <Action labelled icon={<FolderDown aria-hidden />} label="Save to folder" onClick={() => void saveToFolder()} disabled={saving} />
              <Action icon={<RefreshCw aria-hidden />} label="Regenerate" onClick={() => draw({ ...askOf(part), version_of: versions[0]?.id ?? part.id })} disabled={busy} />
              <Action icon={<Layers aria-hidden />} label="Variations" onClick={() => draw({ prompt: variationPrompt(part.prompt), aspect: part.aspect, count: 2, from_image: current.imageId })} disabled={busy} />
              <Action icon={<PencilLine aria-hidden />} label="Edit" onClick={() => setEditing((was) => !was)} disabled={busy} expanded={editing} />
              <Action icon={<ImagePlus aria-hidden />} label="Use in next message" onClick={() => { attachImage(session, current.imageId); setNote("Attached to your next message."); }} />
              <button ref={more} type="button" className="img-action icon" aria-label="More" aria-haspopup="menu" aria-expanded={menu} onClick={() => setMenu((was) => !was)}>
                <MoreHorizontal aria-hidden />
                <span className="img-action-label">More</span>
              </button>
              {versions.length > 1 && (
                <span className="img-versions" role="group" aria-label="Versions">
                  <button type="button" aria-label="Earlier version" disabled={shownIndex === 0} onClick={() => setPicked(shownIndex - 1)}>
                    <ChevronLeft aria-hidden />
                  </button>
                  <span aria-live="polite">
                    {shownIndex + 1} / {versions.length}
                  </span>
                  <button type="button" aria-label="Later version" disabled={shownIndex === versions.length - 1} onClick={() => setPicked(shownIndex + 1)}>
                    <ChevronRight aria-hidden />
                  </button>
                </span>
              )}
              <Popover open={menu} onClose={() => setMenu(false)} anchor={more} label="More" className="choice-panel">
                <div className="img-menu" role="menu">
                  <button type="button" role="menuitem" onClick={() => void copyPrompt()}>
                    <Copy aria-hidden />
                    Copy prompt
                  </button>
                  <button type="button" role="menuitem" className="danger" onClick={() => void remove()}>
                    <Trash2 aria-hidden />
                    Delete
                  </button>
                </div>
              </Popover>
            </motion.div>
          )}
          <AnimatePresence>
            {editing && current && (
              <motion.form
                className="img-edit"
                initial={{ opacity: 0, height: 0 }}
                animate={{ opacity: 1, height: "auto" }}
                exit={{ opacity: 0, height: 0 }}
                onSubmit={(event) => {
                  event.preventDefault();
                  const change = edit.trim();
                  if (!change) return;
                  draw({ prompt: change, aspect: part.aspect, from_image: current.imageId });
                  setEdit("");
                  setEditing(false);
                }}
              >
                <input autoFocus aria-label="Describe the change" placeholder="Describe the change" value={edit} onChange={(event) => setEdit(event.target.value)} onKeyDown={(event) => event.key === "Escape" && setEditing(false)} />
                <button type="submit" className="img-ghost" disabled={!edit.trim() || busy}>
                  Edit
                </button>
              </motion.form>
            )}
          </AnimatePresence>
        </>
      )}
      {own < versions.length - 1 && picked === null && <p className="img-note">A newer version of this picture is further down ({versions.length} in all).</p>}
      {note && (
        <p className="img-note" role="status">
          {note}
        </p>
      )}
      <AnimatePresence>
        {open && session !== null && <ImageLightbox key="lightbox" session={session} gallery={shared.gallery.length ? shared.gallery : shots.map((shot) => ({ shot, part }))} start={open} models={models} onClose={closeLightbox} />}
      </AnimatePresence>
    </section>
  );
}

/** The same request again: prompt, ratio, count and the picture it worked from. */
function askOf(part: ImagePart): ImageAsk {
  return { prompt: part.prompt, aspect: part.aspect, count: part.count, ...(part.fromImage ? { from_image: part.fromImage } : {}) };
}
