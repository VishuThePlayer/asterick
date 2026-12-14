# Lost image chat 27 (2026-12-14)

## Timeline (UTC; IST = +5:30)
Source: server log (`asterick::remote` "show mode session made a change") and `jobs/data/remote-audit.jsonl`. Both only record requests that came through phone/show access. Direct 127.0.0.1 calls (test scripts) are not logged anywhere.

- 09:38:34 first chat 27: owner (show session `fbda164b`, IP 116.74.252.217) POST /api/sessions, then /27/messages. It was later deleted by another agent's cleanup (id 27 gone, then reused).
- 11:10:49 owner POST /api/sessions, which returned 27 again. This is a REUSED id, not a reuse of a chat.
- 11:10:50 owner POST /27/messages (a text message).
- 11:12:07 owner PUT /27/choice. 11:12:09 owner POST /27/images (draw started).
- 11:13:17 **DELETE /api/sessions/27, with the owner's show-session token and IP**, 68 s after the draw started. Nothing in the logs shows any other client using that session. It matches the sidebar trash button (two clicks: trash, then "Delete?"), the only DELETE of a session in the UI (`ui/src/shell/Sidebar.tsx:212-232`).
- ~11:10-11:15 and ~11:35: the neon_check scripts ran from localhost. They would have got id 27 again after 11:13:17, which explains "created+deleted session 27". They did not delete the owner's chat unless they ran before 11:13:17; they were unlogged, so that cannot be excluded for the first dry run. A POST /api/sessions that returns 27 while the owner's 27 still existed is impossible, so the dry run's create came after 11:13:17. The first run's delete targeted its own id.
- Conclusion: the owner's chat 27 was deleted by a request from his own show session. Whether it was an intentional click, a mis-tap on a phone/narrow layout, or something else cannot be proven from the logs. No server-side or script cause is visible for this deletion. (The earlier 09:38 chat 27 was killed by an agent's cleanup, which is the real collision.)

## Root causes
1. Ids are reused. `crates/core/migrations/0001_sessions.sql:2` is `id INTEGER PRIMARY KEY` with no AUTOINCREMENT, and there is no `sqlite_sequence` table. Deleting the max id makes the next `INSERT` (`crates/core/src/store/sessions.rs:29-33`) return the same id. So a test script that does create then delete-by-returned-id can hit an id a person has open, and a stale tab/URL `/c/27` silently points at a different chat.
2. `POST /api/sessions` (`crates/server/src/routes.rs:145`) always inserts a new row. It never returns an existing or empty session. The UI does not reuse empty sessions either: `ui/src/chat/ChatPage.tsx:48-49` creates one on every first send, and `components/CommandPalette.tsx:38` too. No empty-session pruning exists on the server (grep for prune/delete_session finds only the route and tests).
3. Delete is hard and immediate. `store/sessions.rs:168-187` deletes messages and the session row. `chat_images` rows go via ON DELETE CASCADE (`migrations/*chat_images*.sql`, session_id FK). `routes.rs:649-659` then calls `images.forget_session` (`crates/core/src/images.rs:315-317`) which does `remove_dir_all` on `data/chat-images/<id>/`. It is intended ("Its pictures go with it"), but there is no trash, undo or soft delete. The UI only guards it with a two-click confirm.
4. Delete during a running draw is not blocked. A draw 68 s in is deleted with no check, so the folder and rows vanish under the running job (the job's `create_dir_all` at `images.rs:728` may even recreate an orphan folder; no `data/chat-images/27` exists now, so that did not happen here).
5. Delete errors in UI: if a page is open on a deleted session, `ChatPage.tsx:211-213` shows "Could not read this conversation: ..." (a 404 from the messages route). It is not a graceful "this chat was deleted" state. If the owner deleted it himself, the sidebar `onSuccess` navigates to `/` (`Sidebar.tsx:214-217`) and the chat just disappears.

## What the owner saw
He started a text message, switched to images, a draw began, then the chat vanished and he was sent to "/" (if he clicked trash) or saw "Could not read this conversation" (if deleted from another tab/device). New chats after that got id 27 again, so the sidebar could show a "Chat 27" that is a different conversation.

## Recovery
Not recoverable. No backup contains it: the newest backup, `data/backups/pre-polish-20261214-155036.sqlite` (15:50 local = 10:20 UTC), has max session id 26 (14 sessions), and is before 11:10 UTC anyway. Nothing was backed up after 11:13 UTC. `data/chat-images/` has only `26/`; the 27 folder was removed with `remove_dir_all` (permanent, not the recycle bin). Pre-0046 backups lack the `chat_images` table entirely. The only trace is the prompt text in the server log, if any was logged (it was not in the grepped lines).

## Recommended fixes
1. Make ids never reuse: migration to `INTEGER PRIMARY KEY AUTOINCREMENT` (recreate table), or keep a high-water mark.
2. Soft-delete chats (a `deleted_at` column, hidden from the list, purge after N days) and move the image folder to a trash folder instead of `remove_dir_all`. Add an "Undo" toast on delete.
3. Refuse (409) or confirm when deleting a chat with a draw/ask running.
4. Log DELETE of sessions on the local path too (include the caller), and add an audit line on image folder removal.
5. Handle 404 on a session page with a clear "This chat was deleted" and a link home; route stale `/c/<id>` away.
6. Test scripts must create/delete only ids they own, ideally against a throwaway DB, never the live id space; do not create-then-delete the max id while the owner is active.
