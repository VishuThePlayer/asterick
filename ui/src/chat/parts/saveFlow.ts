// Save to folder needs a working folder: with none, the folder chip's picker opens (he picks; nothing is picked for
// him) and the save carries on by itself once he has picked one.
import { ApiError, request } from "../../api";
import { FOLDER_PICKED, PICK_FOLDER } from "./notices";

/** How long a save waits for him to pick a folder before it lets go. */
const PATIENCE_MS = 10 * 60 * 1000;

/**
 * Runs `save` when the chat has a working folder; otherwise opens the picker and runs it after the pick. A save the
 * server answers with 409 `no_workdir` (the folder was cleared meanwhile) opens the picker again.
 * `waiting` is told while the picker is open, so the card can say so.
 */
export async function withFolder(session: number, save: () => Promise<void>, waiting: (on: boolean) => void): Promise<void> {
  const current = await request<{ workdir: string | null }>(`/api/sessions/${session}/workdir`).catch(() => null);
  if (current?.workdir) {
    try {
      await save();
      return;
    } catch (error) {
      if (!(error instanceof ApiError && error.code === "no_workdir")) throw error;
    }
  }
  waiting(true);
  const picked = await new Promise<boolean>((resolve) => {
    const done = (ok: boolean) => {
      window.removeEventListener(FOLDER_PICKED, onPicked);
      window.clearTimeout(timer);
      resolve(ok);
    };
    const onPicked = (event: Event) => {
      if ((event as CustomEvent<{ session: number }>).detail?.session === session) done(true);
    };
    const timer = window.setTimeout(() => done(false), PATIENCE_MS);
    window.addEventListener(FOLDER_PICKED, onPicked);
    window.dispatchEvent(new CustomEvent(PICK_FOLDER));
  });
  waiting(false);
  if (picked) await save();
}
