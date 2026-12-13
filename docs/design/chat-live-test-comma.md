# Chat live test through Comma: blocked at step 1

Date: 2026-12-14. App: http://127.0.0.1:8790 (main 77b1e30). Driver: Comma `/v1/comma/call` only.

## Result: the run could not send a single chat message, so steps 2-14 were NOT RUN

| Step | Result | Evidence |
|---|---|---|
| Prep (scratch repo `C:\coding\_scratch\tally`, commit) | PASS | repo created, commit a0a3998, files hashed |
| 1a Open chat, pick Claude Sonnet | PASS | model chip opened, "Claude Sonnet Available" clicked, chip read "Model: Claude Sonnet" |
| 1b Thinking Low | PASS | Thinking radios were disabled under Auto, enabled after Sonnet; Low read back `[checked]` |
| 1c Working-folder chip to `C:\coding\_scratch\tally` | FAIL (not possible) | see bugs 1 and 2 |
| 2-14 | NOT RUN | Comma refuses to type into the chat box or press Send |

Nothing on disk or in the app changed: no model calls, no sessions created, no settings touched.

## Blockers and Comma gaps

1. Comma gap: `type {tab, ref:"<Message textarea>", text}` returns `Refused: "Message How can I help you today?" is a message box. Outside callers do not type into chats, replies or comments; use x_compose for an X post.` `form_input` on the same ref returns the same refusal. This is a deliberate guard in comma/lib/tools.ts (`pageMessageBox`), so a Comma-driven chat test cannot work as specified. I did not try to get round it (for example by sending keystrokes through `key`), because it is a safety guard.
2. Comma gap: `click {ref:"Send message"}` returns `Refused: the user has not approved pressing "Send message". Ask them to approve it in the Comma panel`. Outside callers need the owner to approve each submit in the Comma panel. The button was also disabled, since the box was empty.
3. Comma gap: Enter in a message box is gated the same way (`approveSubmit('Enter')`).

To run this test, one of these has to change. Either the owner allows an `asterick` client allowlist for the chat composer (message box typing plus Send approval), or the test is driven by the owner at the Comma panel approving each Send, or it is driven with another tool.

## Bugs and observations (from the UI and code, not from a run)

1. Medium (code read, not exercised): the Working folder chip is disabled until a first message exists ("Send a message first"). It also does not apply until a message has been sent. So the folder cannot be set before the first turn, and the first turn is always sent without a folder.
2. Medium (code read, `ui/src/chat/chips/WorkdirChip.tsx` and `crates/server/src/chat.rs`): the folder list shows only the direct sub-folders of `clone_root`, and `PUT /workdir` accepts only folders under that root. `C:\coding\_scratch\tally` is nested one level deeper, so the UI cannot pick it. Only `_scratch` could be picked, and then the chat's commands would run there, not in the repo. Users with nested repos have no way to choose them.
3. Low: `read_page` ref numbers change on every read (refs are re-issued), so a click must follow a fresh read. This is a Comma quirk, not an app bug.
4. Info: GLM on 127.0.0.1:8080 answered 503 "Loading model" (not ready), so step 12 would also have been blocked; the model list showed "GLM (this machine) Not running". Gemini 3.5 Flash and Flash-Lite showed "Rate limited, back soon".

## Cleanup

Comma tab closed. `C:\coding\_scratch\tally` and my helper folder deleted (the rest of `_scratch` was already there and was left alone). No worktree was created and no Desktop test file exists.
