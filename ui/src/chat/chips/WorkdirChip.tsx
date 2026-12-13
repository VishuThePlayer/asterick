import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ChevronDown, FolderOpen } from "lucide-react";
import { motion } from "motion/react";
import { useRef, useState } from "react";

import { request } from "../../api";
import { Popover, popoverRow } from "../../kit/arc/Popover";
import { Switch } from "../../kit/arc/Switch";
import "../parts/permission.css";
import type { ChipProps } from "./index";

type Folder = { name: string; path: string };
type Workdir = { workdir: string | null; root: string; folders: Folder[] };
/** The git worktree a chat works in: never merged, never pushed. */
type Copy = { branch: string; path: string; files_changed: number };

const key = (session: number) => ["chat-workdir", session];

function folderName(path: string): string {
  return path.split(/[\\/]/).filter(Boolean).pop() ?? path;
}

/** The folder this chat's file tools read: picked from the project folders, or none. */
export function WorkdirChip({ session, disabled }: ChipProps) {
  const chip = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const queryClient = useQueryClient();
  const current = useQuery({
    queryKey: key(session ?? 0),
    queryFn: () => request<Workdir>(`/api/sessions/${session}/workdir`),
    enabled: session !== null,
  });
  const pick = useMutation({
    mutationFn: (workdir: string | null) =>
      request<Workdir>(`/api/sessions/${session}/workdir`, { method: "PUT", body: JSON.stringify({ workdir }) }),
    onSuccess: (data) => {
      queryClient.setQueryData(key(session ?? 0), data);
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

  const workdir = current.data?.workdir ?? null;
  const inCopy = workdir !== null && copy.data != null;
  const name = workdir ? folderName(workdir) : "No folder";
  const title = session === null ? "Send a message first, then pick the folder its file tools read" : (workdir ?? "Pick a folder for this chat's file tools to read");

  return (
    <>
      <button
        ref={chip}
        type="button"
        className="choice-chip"
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-label={`Working folder: ${name}`}
        title={title}
        disabled={disabled || session === null}
        onClick={() => setOpen((was) => !was)}
      >
        <FolderOpen aria-hidden />
        <span>{inCopy && copy.data ? `${name} (${copy.data.branch})` : name}</span>
        <ChevronDown aria-hidden />
      </button>
      <Popover open={open} onClose={() => setOpen(false)} anchor={chip} label="Pick a working folder" className="choice-panel">
        <div className="choice-rows">
          {current.isLoading && <p className="choice-note">Reading the folders…</p>}
          {current.error && <p className="choice-note error">Could not read the folders: {current.error.message}</p>}
          {pick.error && <p className="choice-note error">{pick.error.message}</p>}
          <motion.button variants={popoverRow} type="button" className="choice-row" aria-pressed={workdir === null} disabled={pick.isPending} onClick={() => pick.mutate(null)}>
            <span className="choice-row-name">No folder</span>
            <span className="choice-row-line">The chat reads no files</span>
          </motion.button>
          {(current.data?.folders ?? []).map((folder) => (
            <motion.button
              key={folder.path}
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
          ))}
          {current.data && current.data.folders.length === 0 && <p className="choice-note">No folders in {current.data.root}</p>}
          {workdir !== null && (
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
