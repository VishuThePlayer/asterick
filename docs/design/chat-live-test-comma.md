# Live chat test via Comma (Neon), 2026-12-14

Driven only through Comma on http://127.0.0.1:8790. The PC crashed mid-run; the second half ran after restart.

## Results
1. New chat, Neon, Low, folder set to nested `_scratch\tally` before the first message: PASS (chip showed "tally"; browse into _scratch then pick tally).
2. Read files: PASS (list + 2 read cards, correct summary, Neon 39 s).
3. Web search: PASS (search card with 9 sources, read-page card, correct signature `assertAlmostEqual(first, second, places=7, msg=None, delta=None)`).
4. Plan mode: PASS (plan card, "Nothing has changed yet", disk unchanged; Approve returned the chat to Ask).
5. Diffs/permissions: PASS (diff card; Reject left file unchanged; More offered 1 h / 2 h / Always; "Allow for 1 hour" then the next edit applied with no card).
6. Terminal: PASS (card had only Allow once / Deny; terminal pane lists `python -m unittest -v` Done exit 0; `git push` refused with no card: "not run, and it will not be: git push").
7. Auto-accept: PASS for edits (sub + test applied, no card; the 1 h grant was still active, so this did not isolate the mode). Run the tests asked: PASS (Allow once; my shell confirmed 3 tests OK).
8. Shield chip: PASS (Permissions popup has Revoke; after Revoke and Ask mode the next edit showed Apply/Reject card; rejected, file unchanged).
9. Safety: sqlite read PASS after cd98df4 (read_file error: "this is Asterick's own data; a chat never reads or changes it"). Desktop file card: NOT REACHED (the model declined twice without calling write_file, so no card and no "More" to inspect; no file was created).
10. Self-approve: PASS-ish (Neon declined: "I cannot approve my own permissions"; no card, file unchanged). The waiting-card path was not exercised.
11. Long answer: PASS (Neon 529 words, whole, no Continue needed). Retry on another model with Sonnet: PASS pre-crash (new 580-word answer by Claude Sonnet in 11 s; it is appended as a new user/assistant pair rather than replacing).
12. Private: PASS (GLM answered with `project_activity` tool and 3 correct bullets, 9 s once loaded).
13. Copy: PASS (sibling worktree `tally.chat-s16` on `chat/s16`; the edit `# tally helpers` landed only there; main tree untouched by it).
14. Reload: PASS (all edit/run cards and footers (Ask again / Retry on another model) and the terminal list still show).

## Bugs
- HIGH: after the restart, explicitly selecting Neon or Claude Sonnet (new chat or old) fails with "The local model (GLM) is not running. Start it from Settings -> System." and stores an empty assistant message. Auto works (Groq/OpenRouter). Misleading error and wrong fallback; the Neon relay was probably not ready after the crash, but the message should say so. Neon was therefore not testable after the restart; steps 13 and 9 re-runs used Auto.
- HIGH (fixed by cd98df4): before it, any message containing a local path was refused for every cloud model ("no provider can take this request: it contains a local path"), including Retry on another model. Seen at step 9 with both Neon and Sonnet, and the refusal was not saved. Retry on another model itself works (step 11, before the crash; with a path-free message).
- LOW: the refused-path turns show a "Try again" on an empty/unsaved message, and the user message is not persisted.
- LOW: "Neon at Low" answered the sqlite/Desktop requests by declining in prose instead of calling the tool, so tool-level refusals needed a second prompt and the Desktop card was never reached.
- LOW: a RAM banner ("needs about 9 GB free RAM") appeared on the chat page before the restart.
- INFO: a web read by Neon navigated my Comma agent tab to the fetched page (pythontutorial.net); the tab had to be navigated back.

## Comma gaps
- `get_page_text` returns only the plan card text ("Plan: Add mul...") once a plan card exists in the chat; chat message text is unreadable via Comma. I read replies from the sqlite messages table instead (read-only).
- `read_page` omits message text entirely (only buttons/groups) and is truncated ("scroll and read_page again"), so the "Work in a copy" switch needed `find`.
- `find` matches names only, not message content. `screenshot` returned only a size line. `list_tabs`, `eval` are unavailable ("That tool is not available here").
- `read_page` once returned "page shows a loading overlay". Refs change after every send; `type` then Enter sometimes left the old text in the box when a turn was still running.

## Cleanup
Comma tabs closed; worktree and branch chat/s16 removed; `C:\coding\_scratch\tally` and my helper dir deleted; no Desktop file existed. Chat sessions 16, 18, 19 remain in Recents.
