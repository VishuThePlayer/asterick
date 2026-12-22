/**
 * Every selector and label pattern the AI Studio page scripts use, in one table, shaped like gemini-selectors.ts: a
 * named list of candidates per control, tried in order, passed to every page function as plain JSON (an injected
 * function cannot import). A pattern is a regex source, matched without case against the control's accessible name.
 *
 * This table is also the allow list (docs/design/aistudio-swap-plan.md 4.4): the driver presses only controls named
 * here, never a button found by free text. aistudio-selectors.test.ts fails if any pattern could reach Publish, Share,
 * an API key, GitHub and the like; `delete` and `delete-confirm` are the one exception, for the cleanup registry.
 *
 * Rows seen live (2026-12-15, aistudio.google.com/u/1/prompts/new_chat, accessibility names) come first; a row marked
 * UNVERIFIED is a best guess, to be fixed from aistudio_snapshot fixtures.
 */
/** One way to find a control: elements matching `css`, and, with `name`, only those whose accessible name matches it (the shape of gemini-selectors.ts, not imported: AI Studio uses only neutral files). */
export type Candidate = { css: string; name?: string };

export const AI_CONTROLS = [
  'composer', 'run', 'stop', 'turn', 'user-turn', 'turn-text', 'turn-footer', 'thought', 'turn-chrome', 'turn-menu', 'copy-markdown',
  'new-chat', 'more-actions', 'temp-toggle', 'temp-marker', 'temp-continue',
  'settings-open', 'settings-close', 'model-label', 'model-picker', 'thinking', 'thinking-option', 'thinking-budget-toggle', 'thinking-budget',
  'system', 'system-box', 'system-close', 'system-entry', 'tool-switch', 'tools-menu', 'search-chip-remove', 'schema-edit', 'schema-box', 'schema-save',
  'code-show', 'code-copy', 'json-code', 'sources', 'picture', 'picture-pending', 'picture-download', 'upload', 'file-input', 'attachment',
  'image-aspect', 'image-resolution', 'select-option', 'image-background', 'image-output', 'image-search',
  'notice', 'dialog', 'login-link', 'captcha', 'account', 'delete', 'delete-confirm',
  'build-box', 'build-followup', 'build-send', 'build-stop', 'build-edited', 'build-footer', 'build-files', 'view-changes', 'view-code', 'export-menu', 'export-zip',
] as const;
export type AiControl = (typeof AI_CONTROLS)[number];
export type AiSelectors = Record<AiControl, Candidate[]>;

const css = (...list: string[]): Candidate[] => list.map(item => ({ css: item }));

export const AISTUDIO_SELECTORS: AiSelectors = {
  composer: [{ css: 'textarea', name: '^enter a prompt' }, { css: 'ms-prompt-input-wrapper textarea' }],
  // "Run Ctrl" (the shortcut is part of its name), disabled while the prompt box is empty. While running, the SAME button
  // (ms-run-button button) reads "Stop" (a spinner icon, then "Stop"; seen live 2026-12-15), so the nameless fallback
  // must not match it: a run button named "Stop" is not Run back.
  run: [{ css: 'button', name: '^run\\b' }, { css: 'ms-run-button button', name: '^(?!stop\\b)' }],
  stop: [{ css: 'button', name: '^stop$' }, { css: 'ms-run-button button', name: '^stop\\b' }],
  // Seen live 2026-12-15 (fixture aistudio-done.html): each turn is an ms-chat-turn (.user-turn or .agent-turn) holding
  // div[data-turn-role="User"|"Model"]. A thinking model's thoughts are an agent turn of their own BEFORE the answer
  // (ms-chat-turn.thought-activity-host with ms-agent-activity-steps), so an answer turn is an agent turn that is not one.
  turn: css('ms-chat-turn.agent-turn:not(.thought-activity-host)', 'ms-chat-turn:not(.thought-activity-host) [data-turn-role="Model"]', '.chat-turn-container.model:not(.activity-trace-turn)'),
  'user-turn': css('ms-chat-turn.user-turn', 'ms-chat-turn [data-turn-role="User"]', '.chat-turn-container.user'),
  // The answer's own text inside a turn: ms-text-chunk > .markdown-wrapper > ms-cmark-node (h2, p…).
  'turn-text': css('ms-text-chunk', 'ms-cmark-node', '.model-prompt-container', '.turn-content'),
  // The run time is a pill in the turn-footer of the exchange's FIRST model turn (the thoughts' turn when the model
  // thinks): a live timer while it runs ("3s", "12.3s"…), so it is not a done sign by itself; its last value is ui_seconds.
  'turn-footer': [{ css: '.model-run-time-pill' }, { css: 'ms-chat-turn .turn-footer' }, { css: 'ms-chat-turn span', name: '^·?\\s*\\d+(\\.\\d+)?\\s?s$' }],
  // The thoughts' turn (above), or a thought chunk inside the answer turn on a page that nests them. Last: the first
  // seconds of a run show a plain agent turn with an empty text chunk and a role=status "Thinking…" (ms-thinking-mark),
  // which becomes the thoughts' turn later (seen live with Pro at Low).
  thought: [{ css: 'ms-chat-turn.thought-activity-host' }, { css: 'ms-agent-activity-steps' }, { css: 'ms-thought-chunk' }, { css: 'mat-expansion-panel', name: '^thoughts?\\b' }, { css: 'ms-chat-turn.agent-turn [role="status"]' }],
  // A turn's furniture, never part of its text: the "Model 2:56 AM" heading, the action strips (their meta repeats the
  // run time, "3:10 AM · 1.2s"), the footer, the "Thinking…" status.
  'turn-chrome': css('.author-label', '.turn-action-strip', '.actions-container', '.turn-footer', '.turn-information', 'ms-chat-turn-options', '[role="status"]', 'ms-thinking-mark'),
  // UNVERIFIED: a turn's own menu, and its "Copy as Markdown" entry (probe U6).
  'turn-menu': [{ css: 'ms-chat-turn-options button' }, { css: 'ms-chat-turn button', name: '^(more options|open options|more actions)$' }],
  // "Copy as Markdown" is in the prompt's More actions menu (seen live: no aria-label, its text and an icon); whether a turn
  // has its own is UNVERIFIED.
  'copy-markdown': [{ css: 'button[role="menuitem"][data-test-copy-markdown]' }, { css: 'button[role="menuitem"]', name: '^copy as markdown$' }],
  'new-chat': [{ css: 'button', name: '^new chat$' }, { css: 'a', name: '^new chat$' }],
  // Opens a cdk overlay menu (div[role=menu]) of button[role=menuitem]: Toggle temporary chat, save, Make a copy,
  // Delete, Copy as Markdown, Raw Mode.
  'more-actions': [{ css: 'button', name: '^view more actions$' }],
  // Its accessible name is "Toggle temporary chat", its text "Temporary chat" (a check icon shows while it is on).
  'temp-toggle': [{ css: 'button[role="menuitem"][data-test-incognito-toggle]' }, { css: 'button[role="menuitem"]', name: '^toggle temporary chat$' }, { css: 'button[role="menuitem"]', name: '^temporary chat$' }],
  // Seen live 2026-12-15: while on, the toolbar's h1.mode-title ("Playground") is replaced by ms-incognito-mode-indicator
  // (an aria-hidden "incognito" icon, span[data-test-id="main-text"] "Temporary chat", a subtitle "Your conversation
  // won't be saved automatically"); the zero state also shows an inline .incognito-container (not a dialog). The mode is
  // sticky across navigations. The button forms are the earlier live note, kept as fallbacks.
  'temp-marker': [{ css: 'ms-incognito-mode-indicator' }, { css: '.mode-title', name: '^temporary chat\\b' }, { css: 'button:not([role="menuitem"])', name: '^temporary chat\\b.*won.t be saved' }],
  // No dialog showed when it was turned on live (2026-12-15: the toggle took effect at once). Kept for a notice that may
  // come ("Your conversations won't be saved…"): pressed only inside a dialog saying that.
  'temp-continue': [{ css: '[role="dialog"] button', name: '^continue$' }, { css: 'mat-dialog-container button', name: '^continue$' }],
  // UNVERIFIED: the button that opens a closed Run settings panel.
  'settings-open': [{ css: 'button', name: '^(run settings|open run settings|show run settings|toggle run settings)$' }],
  'settings-close': [{ css: 'button', name: '^close run settings panel$' }],
  // In Run settings: a button named "<Label> <api-id> <blurb>" ("Gemini 4 Neon gemini-4-neon Frontier-level…"), so
  // the id is read back from it. It also opens the model picker.
  // The 2026-12-15 fixture: button.model-selector-card with span.title (the label) and span[data-test-id="model-name"]
  // (the id), its parts run together in textContent, so the page scripts read the id from that span first.
  'model-label': [{ css: 'button.model-selector-card' }, { css: 'button', name: '(^|\\s)gemini-[a-z0-9][a-z0-9.-]*(\\s|$)' }, { css: 'ms-model-selector button' }],
  'model-picker': [{ css: 'button.model-selector-card' }, { css: 'button', name: '(^|\\s)gemini-[a-z0-9][a-z0-9.-]*(\\s|$)' }, { css: 'ms-model-selector button' }],
  // A mat-select (role combobox) named "Thinking Level", showing "High", "Minimal"…; its options are mat-options in
  // the cdk overlay.
  thinking: [{ css: 'mat-select', name: '^thinking level' }, { css: '[role="combobox"]', name: '^thinking level' }, { css: 'ms-thinking-level-setting mat-select' }],
  // Seen live 2026-12-15: the open list is a popover INSIDE the mat-select (div.cdk-overlay-popover > .cdk-overlay-pane >
  // .mat-mdc-select-panel[role=listbox] > mat-option), not in .cdk-overlay-container as the menus are.
  'thinking-option': css('.mat-mdc-select-panel mat-option', '.cdk-overlay-pane mat-option', '.cdk-overlay-container mat-option', '[role="listbox"] [role="option"]'),
  // UNVERIFIED: a thinking budget (a toggle and a number), which older models may show instead of a level list (probe U3).
  'thinking-budget-toggle': [{ css: 'button[role="switch"]', name: '^(thinking mode|set thinking budget|thinking budget)$' }],
  'thinking-budget': css('ms-thinking-budget-setting input[type="number"]', 'ms-thinking-budget-setting input[type="range"]', 'input[aria-label*="thinking budget" i]'),
  // The Run settings card button.system-instructions-card, named "System instructions"; its span.subtitle reads "Optional
  // tone and style instructions for the model" while the field is empty (fixture aistudio-new-chat.html).
  system: [{ css: 'button[data-test-system-instructions-card]' }, { css: 'button.system-instructions-card' }, { css: 'button', name: '^system instructions' }],
  // Seen 2026-12-15: the button opens a mat-dialog-container with textarea[aria-label="System instructions"] (placeholder
  // "Optional tone and style instructions for the model") and "Close panel" (phase 2).
  'system-box': [{ css: 'mat-dialog-container textarea', name: '^system instructions$' }, { css: 'textarea', name: 'system instructions|optional tone and style' }, { css: 'ms-system-instructions textarea' }],
  'system-close': [{ css: 'mat-dialog-container button[data-test-close-button]' }, { css: 'mat-dialog-container button', name: '^close panel$' }],
  // Read only: the panel's picker of saved instructions ("+ Create new instruction" while none is chosen). Comma types
  // only into a field whose picker shows that, or the entry Comma itself left there (an instruction of his is never edited).
  'system-entry': css('mat-dialog-container ms-system-instructions mat-select', 'ms-system-instructions mat-select'),
  // Structured outputs, Code execution, Function calling, Grounding with Google Search (on by default), Browse the url
  // context, and on Flash models Grounding with Google Maps: each a switch with aria-checked, read by its name.
  'tool-switch': css('button[role="switch"]', '[role="switch"]'),
  'tools-menu': [{ css: 'button', name: '^open tools menu$' }],
  // The composer's Search chip.
  'search-chip-remove': [{ css: 'button', name: '^remove grounding with google search$' }],
  // button.edit-button[data-test-id="editJsonSchemaButton"] (text "Edit", aria-label "Edit JSON schema"), aria-disabled
  // until Structured outputs is on (fixture aistudio-new-chat.html). The box and save button are the explorer's.
  'schema-edit': [{ css: 'button[data-test-id="editJsonSchemaButton"]' }, { css: 'button', name: '^edit json schema' }],
  'schema-box': [{ css: 'textarea', name: '^enter a json schema' }, { css: 'mat-dialog-container textarea:not([aria-label="System instructions"])' }],
  'schema-save': [{ css: 'button', name: '^save the current schema' }, { css: 'mat-dialog-container button', name: '^save$' }],
  'code-show': [{ css: 'button', name: '^show code$' }],
  // UNVERIFIED: a code block's copy icon.
  // A code block's copy is named "Copy code to clipboard" (fixture aistudio-done-list.html).
  'code-copy': [{ css: 'ms-code-block button', name: '^copy( code)?( to clipboard)?$' }, { css: 'button', name: '^copy code$' }, { css: 'button', name: '^content_copy$' }],
  // A structured answer's code viewer (UNVERIFIED: the explorer saw "a code viewer", its JSON missing from page text).
  'json-code': css('ms-code-block pre code', 'ms-code-block pre', 'ms-code-block code', 'pre code', 'pre', '.code-block code'),
  // UNVERIFIED: the numbered citations.
  sources: css('ms-grounding-sources', 'ms-search-entry-point', '.grounding-sources', '[class*="citation-sources"]'),
  // UNVERIFIED (phase 3, no picture turn captured yet): a picture in a turn, a picture still being drawn, and the turn's
  // Download. The page scripts look for them only in the exchange's answer turns, outside the thoughts (a thinking image
  // model may draw drafts there).
  picture: css('ms-image-chunk img', 'ms-chat-turn img[src^="blob:"]', 'ms-chat-turn img[src^="data:image"]', 'ms-chat-turn img[src*="googleusercontent.com"]'),
  'picture-pending': css('ms-image-chunk', '[class*="image-loading"]', '[class*="image-placeholder"]'),
  'picture-download': [{ css: 'ms-image-chunk button', name: '^download\\b' }, { css: 'ms-chat-turn button', name: '^download( image)?$' }, { css: 'ms-chat-turn a[download]' }],
  // "Insert images, videos, audio, or files" on chat models, "Insert images, videos, or files" on Nano Banana 3 (fixtures).
  upload: [{ css: 'button', name: '^insert images, videos,( audio,)? or files$' }],
  // Read only (CDP DOM.setFileInputFiles fills it): input.file-input[data-test-upload-file-input], in every fixture.
  'file-input': css('input[type="file"][data-test-upload-file-input]', 'ms-prompt-box input[type="file"]', 'ms-prompt-input-wrapper input[type="file"]', 'input[type="file"]'),
  // A file waiting in the prompt box before the send. The composer is ms-prompt-box on the page of 2026-12-22
  // (ms-prompt-input-wrapper is gone); an empty ms-prompt-box holds no <img>, so a thumbnail there is the picture.
  // The ms-prompt-box chip itself is still unverified live; the old wrapper is kept in case the page goes back.
  attachment: css(
    'ms-prompt-box ms-image-chunk', 'ms-prompt-box ms-file-chunk', 'ms-prompt-box img', 'ms-prompt-box [class*="file-chip"]', 'ms-prompt-box [class*="media-chip"]',
    'ms-prompt-input-wrapper ms-image-chunk', 'ms-prompt-input-wrapper img', 'ms-prompt-input-wrapper [class*="file-chip"]', 'ms-prompt-input-wrapper [class*="media-chip"]',
  ),
  // Image models' Run settings (Nano Banana 3, fixture aistudio-image-settings.html of 2026-12-14): Aspect ratio and
  // Resolution are mat-selects; Background and Output format are radio groups (ms-button-toggle, button[role=radio]
  // with aria-checked and data-value auto / opaque / transparent); Image search is a switch under Search.
  'image-aspect': [{ css: 'mat-select', name: '^aspect ratio$' }, { css: '[data-test-id="aspectRatioContainer"] mat-select' }],
  'image-resolution': [{ css: 'mat-select', name: '^resolution$' }, { css: '[data-test-id="imageResolutionContainer"] mat-select' }],
  // An open mat-select's options: a popover inside the select, as the Thinking list (UNVERIFIED for the image selects).
  'select-option': css('.mat-mdc-select-panel mat-option', '.cdk-overlay-pane mat-option', '[role="listbox"] [role="option"]'),
  'image-background': css('ms-button-toggle[data-test-id="imageBackgroundToggle"] button[role="radio"]', '[role="radiogroup"][aria-label="Background"] button[role="radio"]'),
  'image-output': [{ css: '[mattooltip^="Output format"] button[role="radio"]', name: '^images\\b' }, { css: 'ms-button-toggle:not(.background-toggle) button[role="radio"]', name: '^images\\b' }],
  'image-search': [{ css: 'button[role="switch"]', name: '^image search$' }],
  // UNVERIFIED for AI Studio: kept as in gemini-selectors.ts.
  notice: css('[role="alert"]', 'mat-snack-bar-container', '.mat-mdc-snack-bar-container', 'ms-callout[severity="error"]'),
  dialog: css('[role="dialog"]', '[role="alertdialog"]', 'mat-dialog-container'),
  'login-link': css('a[href*="accounts.google.com/ServiceLogin"]', 'a[href*="accounts.google.com/signin"]', 'a[href*="accounts.google.com/v3/signin"]'),
  captcha: css('iframe[src*="recaptcha"]', '.g-recaptcha'),
  // Read only, to blank the account in snapshots.
  account: [{ css: 'a', name: '^google account' }, { css: 'button', name: '^google account' }],
  // The prompt's Delete in the More actions menu (seen live); its confirm dialog is UNVERIFIED (probe U2). Only for the
  // cleanup registry: pressed for a prompt Comma made, inside a dialog that says it deletes.
  // Its aria-label is "Delete prompt" (fixture 2026-12-15, tooltip "Moves to Google Drive Trash"); the dialog is UNVERIFIED.
  delete: [{ css: 'button[role="menuitem"][data-test-delete]' }, { css: 'button[role="menuitem"]', name: '^delete( prompt)?$' }],
  'delete-confirm': [{ css: '[role="dialog"] button', name: '^delete$' }, { css: 'mat-dialog-container button', name: '^delete$' }],
  // Build (the explorer's): the start box on /apps has no textbox role (UNVERIFIED, probe U7).
  'build-box': css('[contenteditable="plaintext-only"][aria-label="What do you want to build today?"]', 'ms-app-prompt-input [contenteditable="true"]', '[contenteditable="true"][aria-label*="describe" i]', 'ms-autosize-textarea textarea'),
  'build-followup': [{ css: 'textarea', name: '^make changes, add new features' }],
  'build-send': [{ css: 'button', name: '^send$' }],
  'build-stop': [{ css: 'button', name: '^stop generating$' }],
  'build-edited': [{ css: 'button, span, div', name: '^edited \\d+ files?$' }],
  'build-footer': [{ css: 'span, div', name: '^ran for\\b' }],
  'build-files': [{ css: 'button', name: '^\\d+ files?$' }],
  'view-changes': [{ css: 'button', name: '^view changes$' }],
  // UNVERIFIED: the code view of a Build app.
  'view-code': [{ css: '[role="tab"]', name: '^code$' }, { css: 'button', name: '^(view )?code$' }],
  // A portaled menu: Export to Antigravity, Push to GitHub, Download as .zip file. Only the last is in this table.
  'export-menu': [{ css: 'button', name: '^export options$' }],
  'export-zip': [{ css: 'button[role="menuitem"]', name: '^download as \\.zip file$' }, { css: '[role="menuitem"]', name: '^download as \\.zip file$' }],
};

/** Controls a request cannot do without: missing one fails fast as `selector_drift`, naming it. */
export const AI_REQUIRED_CONTROLS: readonly AiControl[] = ['composer', 'run', 'turn'];
/** What aistudio_health can check on an idle new-chat page; the rest only show while answering, so they are "not-shown". */
export const AI_IDLE_CONTROLS: readonly AiControl[] = ['composer', 'run', 'new-chat', 'more-actions', 'model-label', 'thinking', 'system', 'tool-switch'];
/**
 * The controls aistudio_snapshot may press to reveal a portaled menu or panel before it reads the page (then Escape).
 * Each one only opens something; none runs, saves or sends.
 */
// Not yet 'image-aspect' and 'image-resolution' (read-only openers of the picture selects, phase 3): the list is in
// known-args.json (aistudio_values.open), so adding them means regenerating Relay's copy too (scripts/known-args.mjs).
export const SNAPSHOT_OPENERS = ['more-actions', 'thinking', 'model-picker', 'tools-menu', 'turn-menu', 'export-menu', 'system'] as const;
export type SnapshotOpener = (typeof SNAPSHOT_OPENERS)[number];
/** The only controls whose patterns may name a delete: the cleanup registry's, for prompts Comma made. */
export const DELETE_CONTROLS: readonly AiControl[] = ['delete', 'delete-confirm'];

/** Words for a control in a message to a person. */
export const AI_CONTROL_WORDS: Partial<Record<AiControl, string>> = {
  composer: 'the prompt box', run: 'the Run button', stop: 'the Stop button', turn: 'the answer', 'new-chat': 'the New chat button',
  'more-actions': 'the More actions button', 'model-label': 'the model in Run settings', thinking: 'the Thinking level',
  system: 'System instructions', 'system-box': 'the System instructions field', 'tool-switch': 'the tool switches',
  'schema-edit': 'the Edit JSON schema button', 'schema-box': 'the JSON schema box', 'schema-save': 'the schema\'s Save button', sources: 'the sources list', picture: 'the picture',
  'picture-download': 'the picture\'s Download button', 'file-input': 'the file input', 'image-aspect': 'the Aspect ratio setting', 'image-resolution': 'the Resolution setting',
};
