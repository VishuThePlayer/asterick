import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ChevronDown, ChevronRight, FolderOpen } from "lucide-react";
import { motion } from "motion/react";
import { useEffect, useRef, useState } from "react";

import { request } from "../../api";
import { Popover, popoverRow } from "../../kit/arc/Popover";
import { Switch } from "../../kit/arc/Switch";
import { FOLDER_PICKED, PICK_FOLDER } from "../parts/notices";
import "../parts/permission.css";
import type { ChipProps } from "./index";

type Folder = { name: string; path: string };
/** `exists` is false when the folder was picked and has since been deleted. */
type Workdir = { workdir: string | null; exists?: boolean; root: string; folders: Folder[] };
/** One level of the folder browser, at any depth under the clone root. */
type FolderList = { root: string; under: string; parent: string | null; pickable: boolean; folders: Folder[] };
/** The git worktree a chat works in: never merged, never pushed. */
type Copy = { branch: string; path: string; files_changed: number };

const key = (session: number) => ["chat-workdir", session];
const listing = (under: string | null) =>
  request<FolderList>(`/api/chat/folders${under ? `?under=${encodeURIComponent(under)}` : ""}`);

function folderName(path: string): string {
  return path.split(/[\\/]/).filter(Boolean).pop() ?? path;
}

/**
 * The folder this chat's file tools read: any folder under the clone root, or none. Before the
 * chat exists the pick is held by the page (`workdir`, `onWorkdir`) and saved with the first message.
 */
export function WorkdirChip({ session, disabled, workdir: draft = null, onWorkdir }: ChipProps) {
  const chip = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const [under, setUnder] = useState<string | null>(null);
  const [typed, setTyped] = useState("");
  const queryClient = useQueryClient();
  const current = useQuery({
    queryKey: key(session ?? 0),
    queryFn: () => request<Workdir>(`/api/sessions/${session}/workdir`),
    enabled: session !== null,
  });
  const browse = useQuery({ queryKey: ["chat-folders", under], queryFn: () => listing(under), enabled: open });
  const pick = useMutation({
    mutationFn: async (path: string | null) => {
      if (session !== null) {
        const data = await request<Workdir>(`/api/sessions/${session}/workdir`, { method: "PUT", body: JSON.stringify({ workdir: path }) });
        queryClient.setQueryData(key(session), data);
        // A Save to folder that waited for a folder carries on.
        if (path !== null) window.dispatchEvent(new CustomEvent(FOLDER_PICKED, { detail: { session } }));
        return;
      }
      // No chat yet: the server checks the folder now, and again when the first message saves it.
      if (path !== null) {
        const checked = await listing(path);
        if (!checked.pickable) throw new Error(`Pick a folder under ${checked.root}`);
        path = checked.under;
      }
      onWorkdir?.(path);
    },
    onSuccess: () => {
      setTyped("");
      setOpen(false);
    },
  });

  const copy = useQuery({
    queryKey: ["chat-copy", session ?? 0, current.data?.workdir ?? null],
    queryFn: () => request<Copy | null>(`/api/sessions/${session}/copy`),
    enabled: session !== null && current.data?.workdir != null,
    refetchInterval: open ? 15_000 : false,
  });
  const makeCopy = useMutation({
    mutationFn: () => request<Copy>(`/api/sessions/${session}/copy`, { method: "POST" }),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: key(session ?? 0) });
    },
  });
  const openCopy = useMutation({ mutationFn: () => request(`/api/sessions/${session}/copy/open`, { method: "POST" }) });

  // The inline "Pick a folder" action opens this picker; it never picks for him.
  useEffect(() => {
    const show = () => {
      if (!disabled) setOpen(true);
    };
    window.addEventListener(PICK_FOLDER, show);
    return () => window.removeEventListener(PICK_FOLDER, show);
  }, [disabled]);

  const workdir = session === null ? draft : (current.data?.workdir ?? null);
  const gone = session !== null && workdir !== null && current.data?.exists === false;
  const inCopy = workdir !== null && copy.data != null;
  const name = workdir ? `${folderName(workdir)}${gone ? " (missing)" : ""}` : "No folder";
  const title = gone ? `The working folder ${workdir} no longer exists. Pick another.` : (workdir ?? "Pick a folder for this chat's file tools to read");
  const list = browse.data;

  return (
    <>
      <button
        ref={chip}
        type="button"
        className={gone ? "choice-chip choice-chip-warn" : "choice-chip"}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-label={`Working folder: ${name}`}
        title={title}
        disabled={disabled || (session === null && !onWorkdir)}
        onClick={() => setOpen((was) => !was)}
      >
        <FolderOpen aria-hidden />
        <span>{inCopy && copy.data ? `${name} (${copy.data.branch})` : name}</span>
        <ChevronDown aria-hidden />
      </button>
      <Popover open={open} onClose={() => setOpen(false)} anchor={chip} label="Pick a working folder" className="choice-panel">
        <div className="choice-rows">
          {browse.isLoading && <p className="choice-note">Reading the folders…</p>}
          {browse.error && <p className="choice-note error">Could not read the folders: {browse.error.message}</p>}
          {pick.error && <p className="choice-note error">{pick.error.message}</p>}
          <motion.button variants={popoverRow} type="button" className="choice-row" aria-pressed={workdir === null} disabled={pick.isPending} onClick={() => pick.mutate(null)}>
            <span className="choice-row-name">No folder</span>
            <span className="choice-row-line">The chat reads no files</span>
          </motion.button>
          {list && (list.pickable || list.parent !== null) && (
            <div className="choice-row-wrap">
              <motion.button
                variants={popoverRow}
                type="button"
                className="choice-row"
                aria-pressed={workdir !== null && workdir.toLowerCase() === list.under.toLowerCase()}
                disabled={pick.isPending || !list.pickable}
                onClick={() => pick.mutate(list.under)}
              >
                <span className="choice-row-name">Use {folderName(list.under)}</span>
                <span className="choice-row-line">{list.under}</span>
              </motion.button>
              <button type="button" className="choice-cap-edit" title="Up one folder" onClick={() => setUnder(list.parent)}>
                Up
              </button>
            </div>
          )}
          {(list?.folders ?? []).map((folder) => (
            <div key={folder.path} className="choice-row-wrap">
              <motion.button
                variants={popoverRow}
                type="button"
                className="choice-row"
                aria-pressed={workdir !== null && workdir.toLowerCase() === folder.path.toLowerCase()}
                disabled={pick.isPending}
                onClick={() => pick.mutate(folder.path)}
              >
                <span className="choice-row-name">{folder.name}</span>
                <span className="choice-row-line">{folder.path}</span>
              </motion.button>
              <button type="button" className="choice-cap-edit" title={`Show the folders inside ${folder.name}`} aria-label={`Open ${folder.name}`} onClick={() => setUnder(folder.path)}>
                <ChevronRight aria-hidden />
              </button>
            </div>
          ))}
          {list && list.folders.length === 0 && <p className="choice-note">No folders in {list.under}</p>}
          <form
            className="choice-cap-form"
            onSubmit={(event) => {
              event.preventDefault();
              if (typed.trim()) pick.mutate(typed.trim());
            }}
          >
            <input
              type="text"
              value={typed}
              aria-label="Folder path"
              placeholder={list ? `A folder under ${list.root}` : "A folder path"}
              style={{ flex: 1, width: "auto" }}
              onChange={(event) => setTyped(event.target.value)}
            />
            <button type="submit" className="choice-cap-edit" disabled={pick.isPending || !typed.trim()}>
              Use
            </button>
          </form>
          {session !== null && workdir !== null && (
            <div className="copy-switch">
              <Switch
                checked={inCopy}
                busy={makeCopy.isPending}
                disabled={inCopy || copy.isLoading}
                label="Work in a copy"
                title={inCopy ? "Pick another folder to leave the copy; its branch stays" : "A git worktree next to this folder, on a new branch chat/…; never merged, never pushed"}
                onCheckedChange={(on) => on && makeCopy.mutate()}
              />
              {makeCopy.error && <p className="choice-note error">{makeCopy.error.message}</p>}
              {copy.data && (
                <div className="grant-row">
                  <span>
                    branch {copy.data.branch}, {copy.data.files_changed} {copy.data.files_changed === 1 ? "file" : "files"} changed
                  </span>
                  <button type="button" disabled={openCopy.isPending} onClick={() => openCopy.mutate()}>
                    Open folder
                  </button>
                </div>
              )}
              {openCopy.error && <p className="choice-note error">{openCopy.error.message}</p>}
            </div>
          )}
        </div>
      </Popover>
    </>
  );
}
