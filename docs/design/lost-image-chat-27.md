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

## Fable: fix direction

Direction for the implementer. Claims marked (verify) were not checked in code. Order of work: A (soft delete) first, because it alone makes this loss impossible; then B to F; G alongside each.

### A. Soft delete with a trash (do this first)

**Schema (migration 0048, plain `ALTER`s, no rebuild):** `sessions.deleted_at TEXT`, `sessions.purged_at TEXT`, `sessions.deleted_by TEXT`. Use 0048, not 0047: the DB is at 46 and the in-flight Neon branch may take 0047. The runner applies by position (`store/migrations.rs:101-108`, `user_version = index + 1`), so if 0047 is still free at merge time, add a no-op `0047_reserved.sql` (`SELECT 1;`) rather than renumber; if Neon lands 0047 first, nothing changes. Never let two branches ship different SQL at the same index.

**Store:**
- `delete_session` (`store/sessions.rs:168-187`) becomes `UPDATE sessions SET deleted_at = now, deleted_by = ?`. It deletes no messages, no `chat_images`, no `chat_grants` rows. The `x_manager` protection stays.
- `restore_session` clears `deleted_at`. `purge_session` is the only code that removes content: it deletes `messages`, `usage`, `chat_images`, `chat_grants` rows, then sets `purged_at` and **keeps the `sessions` row as a tombstone**. No `DELETE FROM sessions` remains anywhere. Add `CREATE TRIGGER sessions_never_deleted BEFORE DELETE ON sessions BEGIN SELECT RAISE(ABORT, 'sessions are tombstoned, not deleted'); END;` so the rule is the database's, not a convention.
- Every read that lists or opens a chat filters `deleted_at IS NULL` (the list at `sessions.rs:267`, `session_kind`, `session_messages`, `chat_choice`, image lookups). Do it in one helper (`live_session(id) -> Result<Kind, Gone | Unknown>`) so a new route cannot forget. `session_kind` is the gate in `stream_run` (`routes.rs:290`), so a deleted chat can start no turn or draw.

**Images folder: leave it in place, do not move it.** The brief asked for "moved to the trash"; I advise against it. The `deleted_at` flag already hides the pictures (image routes go through the same helper and answer 410), and restore is then one column update with no file operation that can half-fail. A rename on Windows fails when any file is open (a running draw, a response being streamed), which creates a state where the DB says trashed and the folder did not move. `forget_session` (`images.rs:315-317`) is called only from purge. Purge renames `chat-images/<id>` to `chat-images/.purging-<id>` first, then removes it, so a failed removal never leaves half a folder under a live id; a startup sweep removes leftover `.purging-*`.

**Purge:** 30 days after `deleted_at` (config `chat.trash_days`, default 30). Run it at startup and once a day. Before the first purge of a day, take a DB backup if none is newer than 24 h (the investigation found no backup newer than the loss). Purge skips a chat with a running run.

**API:**
- `DELETE /api/sessions/{id}` keeps its path and now soft-deletes, so every existing client, script and stale tab becomes safe at once. It answers 200 `{ deleted_at, purge_at }`.
- `POST /api/sessions/{id}/restore`, `GET /api/sessions/trash`.
- `DELETE /api/trash/{id}` and `DELETE /api/trash` (purge now). These live outside `/api/sessions` on purpose: `check_show_request` (`remote.rs:202-223`) is path-only and allows everything under `SHOW_PREFIXES` (`remote.rs:54`), so a path outside that list is refused for show and phone with no new logic.

**Remote policy. Should Show sessions hard-delete at all? No.** Show may trash and restore (it is the owner at another screen, and both are reversible). Purge is local only. Reason: a show token is the one credential that leaves the machine, this incident's delete came through it, and nobody needs "delete forever" from a phone when the 30-day purge does it. Phone sessions keep whatever they have today (verify `check_phone_request`) and never get purge. Add both `/api/trash` paths to the refused list in the test at `remote.rs:648-680`.

**UI:**
- Sidebar (`ui/src/shell/Sidebar.tsx:209-239`): remove the in-place "Delete?" confirm. It is a mis-tap trap: the confirm button appears autofocused exactly where the trash icon was, so a double tap deletes, and on touch `:hover` sticks after a tap so the trash icon stays shown. One click now trashes, and a toast says `Chat "<title>" moved to Trash. Undo` for 10 s. Undo calls restore and navigates back if he was on that chat. Confirmation is only worth its friction for irreversible actions; this one is now reversible.
- On touch widths, put delete behind a row menu (long-press or "..."), not a bare icon at the row's edge.
- Trash view (`/trash`, linked at the foot of the recent list, shown only when non-empty): title, deleted when, by whom (this laptop / show / phone), "purged in N days", Restore. "Delete forever" and "Empty trash" appear only on the local machine and keep a real confirm.

### B. Ids never reused: AUTOINCREMENT, not UUID

**Pick: `INTEGER PRIMARY KEY AUTOINCREMENT`.** A UUID/ulid would change `SessionId(i64)` in every crate, every `Path<SessionId>` route, `/c/<id>` and its `/^\d+$/` check (`ChatPage.tsx:131`), `Record<number, Live>` in `runs.tsx`, the `chat-images/<id>/` folder names, the "Chat 27" fallback title, the audit lines, and the job engine. That is a large change to fix a property SQLite gives with one keyword, and unguessable ids buy nothing here (access is gated by the token, not the id). Short numeric ids are also what the owner reads aloud and what logs show.

After A, ids already stop reusing in practice (rows are tombstoned and the trigger forbids deletes). AUTOINCREMENT is the second lock, and it also covers a restored backup or a manual `sqlite3` delete. Ship it as its own migration (0049) after A is live, because it is the only risky step here.

**The rebuild is dangerous with this runner. Read this before writing it.** `Store::init` sets `foreign_keys = ON` before `migrations::apply` (`store/mod.rs:167-168`), and each migration runs inside a transaction, where `PRAGMA foreign_keys` is a no-op. `DROP TABLE sessions` with foreign keys on performs an implicit `DELETE FROM sessions`, which **fires `ON DELETE CASCADE` and would empty `chat_images` (0046:5) and `chat_grants` (0043:4)**, and then fails on `messages`/`usage` (0001:8,16, no cascade). So:
1. Give the runner a per-migration "rebuild" mark (e.g. a `-- pragma: foreign_keys=off` first line, or a parallel const list). For a marked migration: `PRAGMA foreign_keys = OFF` before `BEGIN`; run the SQL; run `PRAGMA foreign_key_check` inside the transaction and roll back if it returns any row; commit; `PRAGMA foreign_keys = ON`. Assert the pragma really reads 0 before the SQL runs.
2. The SQL follows SQLite's documented 12-step order: `CREATE TABLE sessions_new (id INTEGER PRIMARY KEY AUTOINCREMENT, ...)` with **every** current column (0001, 0006 kind, 0041 model/thinking/private, 0042 workdir, 0044 mode, 0046 build, 0048 deleted_at/purged_at/deleted_by; take the list from `.schema sessions` on the live DB, not from memory); `INSERT INTO sessions_new SELECT` with named columns; `DROP TABLE sessions`; `ALTER TABLE sessions_new RENAME TO sessions`; recreate `one_x_manager` (0006:4) and the `sessions_never_deleted` trigger, which the drop removes. Child tables keep referring to `sessions` by name; with foreign keys off the rename does not rewrite them.
3. Seed the counter above every id ever handed out, not only the surviving max (the max is 26 while 27 was issued three times): `UPDATE sqlite_sequence SET seq = MAX(seq, 99) WHERE name = 'sessions'` so the next chat is 100 and every old id in a tab, script or log is retired for good. First confirm no id >= 100 was ever issued (live DB and `jobs/data/remote-audit.jsonl`); otherwise use the next round hundred.
4. The server takes a file copy of the DB to `data/backups/pre-0049-<ts>.sqlite` before applying a rebuild migration, and refuses to start if the copy fails.

### C. A running turn or draw blocks delete

`LiveRuns` already knows (`crates/server/src/live.rs:84-96` refuses a second run with `Busy`). Add `is_running(session)` and have the delete handler (`routes.rs:649-659`) answer 409 `{ code: "busy", what: "drawing" | "answering" }`. Refuse, do not defer: a deferred delete is an action that fires later with nobody watching, which is the kind of surprise this document is about.

UI: the row's delete is disabled while that chat runs (the sidebar already gets `RunNotice`s through `serverEvents`), with the reason as its label: "Drawing a picture. Stop it to delete this chat." Offer an explicit "Stop and delete", which calls `/stop`, waits for the run-ended notice, then deletes. A 409 that still arrives (another device started a run) shows the same sentence in a toast.

The check and the delete are not atomic with `start`, and they do not need to be: after A, a run that slips in writes its message and picture into a trashed chat, and restore shows them. Nothing is lost or orphaned. Purge is the one path that must hold the check strictly (it skips running chats).

### D. "This chat was deleted" state

Server: opening a trashed chat answers **410** `{ code: "deleted", title, deleted_at, purge_at }`; a purged tombstone answers 410 `{ code: "purged", deleted_at }`; an id never issued answers 404. `ApiError` has no `Gone` yet (`error.rs:35` has `Conflict`); add it.

UI (`ChatPage.tsx:205-216`): branch on the code before the generic error. Deleted: "This chat was moved to Trash on <date>. It is kept until <date>." with **Restore** and "Start a new chat". Purged: "This chat was deleted and can no longer be restored." 404: the existing "There is no conversation at this address". Keep "Could not read this conversation ... Try again" for real failures only (network, 5xx). When a `session_deleted` event arrives for the open chat from another tab or device, switch to this state at once instead of waiting for the next failed fetch. Because ids no longer reuse, a stale `/c/27` can only ever show its own chat or this state.

### E. Audit every delete, local too

Today only remote changes are recorded (the job engine's `remote-audit.jsonl`, via `verify`'s `action`, `remote.rs:299-316`), and `guard` returns early for local callers (`remote.rs:325-327`), so a localhost delete leaves no trace. That is why the scripts could not be ruled out.

- A table `chat_audit (at, session_id, action, caller, caller_id, ip, user_agent, title, messages, images, running)` with **no foreign key** to `sessions`, so it outlives purge. Actions: `create`, `trash`, `restore`, `purge`, `purge_auto`, `folder_removed`. A table rather than a file so it is in the backups and can be joined.
- `guard` puts a `Caller { Local | Show(session) | Phone(session) }` into request extensions; handlers read it. Record `User-Agent` too: it is what tells a browser from `python-requests`/`curl`.
- Write the row in the same transaction as the change, and also `tracing::info!` it. Also log `create`, which would have settled "who made 27" in one query.
- Scripts and agents send `X-Asterick-Caller: <script name>`; record it. Do not trust it for permissions, only for the trail.

### F. The image path: what "something weird" could have been

Known from the log: text message at 11:10:50; a `PUT /choice` at 11:12:07; the draw at 11:12:09; delete at 11:13:17. `ChipRow` is disabled while a run is live (`ChatPage.tsx:282`), so the PUT means the client saw no running turn at 11:12:07: the text turn had ended or errored. The audit records requests, not their status, so **we do not know that the draw was accepted**. First step for the implementer: read the server log for session 27 between 11:10 and 11:14 UTC ("agent run failed", any 409) and ask the owner which of these he saw. Ranked by how well they fit:

1. **The draw looked stuck.** The card's stage only moves forward (`images.rs:609-625`) and depends on Comma's `progress` poll; if that returns nothing the card sits on "sending"/"queued". The schema comment says a draw is "usually about 40 s" (0046); he deleted at 68 s. *Fix:* the card always shows an elapsed clock and, past the usual time, "Taking longer than usual (usually about 40 s)"; a server heartbeat event every few seconds so "no stage news" and "connection dead" look different; at the deadline a typed failure with Try again. Log every stage with session and call id (there is no server trace of this draw's stages today).
2. **The stream dropped on the phone and the card turned into an error while the server kept drawing.** A run belongs to the server (`routes.rs:303`), but a broken SSE stream lands in `catch` and shows the raw error (`runs.tsx:112-113`). "Try again" (`ChatPage.tsx:250`) then starts a second draw: a 409 while the first runs, or a **duplicate picture** after it. *Fix:* on a stream error that was not an abort, call `attach(session)` and resume from `/live` before showing anything; show the error only when `/live` answers 204 and the transcript has no result. Give each draw a client-made request id; the server answers a repeat of the same id by attaching to the existing run.
3. **A refusal he could not read.** The draw is refused for a locked chat (`neon.rs:227-233`) or with no image route (`neon.rs:220-226`) only after he sends. The PUT two seconds before the draw fits "unlock, then draw". *Fix:* the Image chip is disabled with its reason before sending; 409s carry a `code` and render as a sentence with an action, never as a raw string.
4. **Two runs on one chat in the client.** `run()` (`runs.tsx:70-73`) overwrites `aborts[session]` and replaces `live[session]` without checking for a run in flight. When the second request gets `Busy`, its `finally` deletes the first run's abort handle (`runs.tsx:115`) and the first stream keeps writing its parts into the error card. The composer mostly prevents this, but `attach` from another tab's run and Try again do not go through it. *Fix:* `run()` returns early if `aborts.current.has(session)` (as `attach` already does at `runs.tsx:148`), `finally` removes only its own controller, and updates carry a run token so a stale stream cannot write into a newer card.
5. **The card vanished.** At stream end the live card is removed after refetch (`runs.tsx:120-129`). If the messages refetch fails, or the transcript does not yet hold the picture, the card disappears and nothing replaces it. *Fix:* remove the live card only when the refetched transcript contains that call id; otherwise keep it with "Saved, reloading".
6. **The chat list jumped under his finger.** The list is `ORDER BY s.id DESC` (`sessions.rs:267`), so it never reorders on activity, but every chat created elsewhere inserts a row at the top and shifts the rest down by one. The neon_check scripts were creating chats in exactly these minutes. A tap aimed at his chat's row could land on its neighbour or on a trash icon. *Fix:* A removes the damage. Also: sessions made with `X-Asterick-Caller` are marked `kind = 'test'` (or `hidden`) and never appear in the sidebar, and test scripts run against a throwaway DB.
7. **A new chat made two sessions.** Not here (one `POST /api/sessions` at 11:10:49), and `start.isPending` blocks a double send (`ChatPage.tsx:77`). But `NewChat` makes the session, then the choice, then the workdir, then the send, as separate calls (`ChatPage.tsx:47-57`): a failure after the first leaves an empty chat and a retry makes a second. *Fix:* `POST /api/sessions` accepts the choice, the workdir and an `Idempotency-Key`; a repeat with the same key returns the same id.
8. **After the delete, the draw kept running.** Nothing stopped it. With hard delete its writes hit a missing session (FK failure, or `create_dir_all` at `images.rs:728` making an orphan folder), and with id reuse a late result could have been written into the *next* chat 27, which a script created seconds later. Look for "agent run failed" for session 27 after 11:13:17. *Fix:* C and B make it impossible; "Stop and delete" stops Comma's work too.

### G. Tests

- **Store:** trash hides a chat from the list and from every read helper and keeps its rows; restore brings back messages, images and grants unchanged; purge empties the children, keeps the tombstone and sets `purged_at`; `DELETE FROM sessions` fails on the trigger; `x_manager` still cannot be trashed.
- **Ids:** create, trash, purge the newest chat, create again: the id is new. Same after the 0049 rebuild.
- **Migration 0049** (pattern: `at_version_17` in `store/migrations.rs:117`): build a DB at 48 with sessions, messages, usage, `chat_images`, `chat_grants` and an `x_manager` row; apply; assert every child row count is unchanged (this is the test that catches the cascade), the column set of `sessions` equals the one before, `one_x_manager` and the trigger exist, `foreign_key_check` is empty, `foreign_keys` reads 1 afterwards, and the next id is >= 100. A second test: a migration whose `foreign_key_check` fails rolls back and leaves `user_version` unchanged.
- **Server** (`app_tests.rs`): DELETE then GET messages is 410 `deleted`; restore then GET is 200 with the same messages and a picture still served; DELETE during a live run is 409 `busy` and the chat is intact; a draw or message on a trashed chat is refused; `/api/trash/*` from a show token and a phone token is refused, and show may trash and restore (`remote.rs` table test); each of trash/restore/purge writes one `chat_audit` row with the right caller, for a local caller too; the image folder exists after trash and is gone after purge; purge skips a running chat.
- **Images:** a draw whose chat is trashed mid-way finishes without an error and its picture shows after restore; no folder is left for a purged id.
- **UI** (component tests): one click trashes and shows the Undo toast, Undo restores and returns to the chat; delete is disabled with its reason while the chat runs; 410 `deleted` renders the Restore state and 410 `purged`, 404 and a network error each render their own text; `run()` called twice for one session keeps the first card; a dropped stream re-attaches instead of showing an error; the live card stays until the transcript holds its call id.
- **End to end, once, by hand on the phone layout:** draw, trash mid-draw (blocked), stop, trash, undo, and confirm the picture is there.
