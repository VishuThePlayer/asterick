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
  'composer', 'run', 'stop', 'turn', 'user-turn', 'turn-text', 'turn-footer', 'thought', 'turn-menu', 'copy-markdown',
  'new-chat', 'more-actions', 'temp-toggle', 'temp-marker', 'temp-continue',
  'settings-open', 'settings-close', 'model-label', 'model-picker', 'thinking', 'thinking-option', 'thinking-budget-toggle', 'thinking-budget',
  'system', 'system-box', 'system-close', 'tool-switch', 'tools-menu', 'search-chip-remove', 'schema-edit', 'schema-box', 'schema-save',
  'code-show', 'code-copy', 'sources', 'picture', 'picture-pending', 'upload', 'image-aspect', 'image-resolution', 'image-background', 'image-search',
  'notice', 'dialog', 'login-link', 'captcha', 'account', 'delete', 'delete-confirm',
  'build-box', 'build-followup', 'build-send', 'build-stop', 'build-edited', 'build-footer', 'build-files', 'view-changes', 'view-code', 'export-menu', 'export-zip',
] as const;
export type AiControl = (typeof AI_CONTROLS)[number];
export type AiSelectors = Record<AiControl, Candidate[]>;

const css = (...list: string[]): Candidate[] => list.map(item => ({ css: item }));

export const AISTUDIO_SELECTORS: AiSelectors = {
  composer: [{ css: 'textarea', name: '^enter a prompt' }, { css: 'ms-prompt-input-wrapper textarea' }],
  // "Run Ctrl" (the shortcut is part of its name), disabled while the prompt box is empty; "Stop" while running.
  run: [{ css: 'button', name: '^run\\b' }, { css: 'ms-run-button button' }],
  stop: [{ css: 'button', name: '^stop$' }],
  // UNVERIFIED: a model turn, a user turn, the footer with the run time ("· 7.4s"), the thought panel.
  turn: css('ms-chat-turn [data-turn-role="Model"]', 'ms-chat-turn .chat-turn-container.model', '.chat-turn-container.model'),
  'user-turn': css('ms-chat-turn [data-turn-role="User"]', 'ms-chat-turn .chat-turn-container.user', '.chat-turn-container.user'),
  // UNVERIFIED: the answer's own text inside a model turn (without the thought panel, the footer and the buttons).
  'turn-text': css('ms-text-chunk', 'ms-cmark-node', '.model-prompt-container', '.turn-content'),
  'turn-footer': [{ css: 'ms-chat-turn span', name: '^·?\\s*\\d+(\\.\\d+)?\\s?s$' }, { css: '.model-run-time' }],
  thought: [{ css: 'ms-thought-chunk' }, { css: 'mat-expansion-panel', name: '^thoughts?\\b' }],
  // UNVERIFIED: a turn's own menu, and its "Copy as Markdown" entry (probe U6).
  'turn-menu': [{ css: 'ms-chat-turn button', name: '^(more options|open options|more actions)$' }],
  // "Copy as Markdown" is in the prompt's More actions menu (seen live: no aria-label, its text and an icon); whether a turn
  // has its own is UNVERIFIED.
  'copy-markdown': [{ css: 'button[role="menuitem"][data-test-copy-markdown]' }, { css: 'button[role="menuitem"]', name: '^copy as markdown$' }],
  'new-chat': [{ css: 'button', name: '^new chat$' }, { css: 'a', name: '^new chat$' }],
  // Opens a cdk overlay menu (div[role=menu]) of button[role=menuitem]: Toggle temporary chat, save, Make a copy,
  // Delete, Copy as Markdown, Raw Mode.
  'more-actions': [{ css: 'button', name: '^view more actions$' }],
  // Its accessible name is "Toggle temporary chat", its text "Temporary chat" (a check icon shows while it is on).
  'temp-toggle': [{ css: 'button[role="menuitem"]', name: '^toggle temporary chat$' }, { css: 'button[role="menuitem"]', name: '^temporary chat$' }],
  // While on, the toolbar title reads "Temporary chat Your conversation won't be saved automatically" (else
  // "Playground"). The mode is sticky across navigations.
  // The toolbar title is an h1.mode-title in the 2026-12-15 fixture ("Playground"); the button form is the live note.
  'temp-marker': [{ css: 'button:not([role="menuitem"])', name: '^temporary chat\\b.*won.t be saved' }, { css: '.mode-title', name: '^temporary chat\\b' }, { css: 'button:not([role="menuitem"])', name: '^temporary chat$' }],
  // The dialog shown when it is turned on ("Your conversations won't be saved…"): pressed only inside that dialog.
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
  'thinking-option': css('.cdk-overlay-container mat-option', '.cdk-overlay-container [role="option"]'),
  // UNVERIFIED: a thinking budget (a toggle and a number), which older models may show instead of a level list (probe U3).
  'thinking-budget-toggle': [{ css: 'button[role="switch"]', name: '^(thinking mode|set thinking budget|thinking budget)$' }],
  'thinking-budget': css('ms-thinking-budget-setting input[type="number"]', 'ms-thinking-budget-setting input[type="range"]', 'input[aria-label*="thinking budget" i]'),
  // "System instructions" (subtitle "Optional tone and style instructions for the model"); its box is UNVERIFIED (U4).
  system: [{ css: 'button', name: '^system instructions' }],
  // Seen 2026-12-15: the button opens a mat-dialog-container with textarea[aria-label="System instructions"] (placeholder
  // "Optional tone and style instructions for the model") and "Close panel" (phase 2).
  'system-box': [{ css: 'mat-dialog-container textarea', name: '^system instructions$' }, { css: 'textarea', name: 'system instructions|optional tone and style' }, { css: 'ms-system-instructions textarea' }],
  'system-close': [{ css: 'mat-dialog-container button', name: '^close panel$' }],
  // Structured outputs, Code execution, Function calling, Grounding with Google Search (on by default), Browse the url
  // context, and on Flash models Grounding with Google Maps: each a switch with aria-checked, read by its name.
  'tool-switch': css('button[role="switch"]', '[role="switch"]'),
  'tools-menu': [{ css: 'button', name: '^open tools menu$' }],
  // The composer's Search chip.
  'search-chip-remove': [{ css: 'button', name: '^remove grounding with google search$' }],
  // Disabled until Structured outputs is on (the box and save button are the explorer's, not re-verified).
  'schema-edit': [{ css: 'button', name: '^edit json schema' }],
  'schema-box': [{ css: 'textarea', name: '^enter a json schema' }],
  'schema-save': [{ css: 'button', name: '^save the current schema' }],
  'code-show': [{ css: 'button', name: '^show code$' }],
  // UNVERIFIED: a code block's copy icon.
  'code-copy': [{ css: 'ms-code-block button', name: '^copy( code| to clipboard)?$' }, { css: 'button', name: '^copy code$' }],
  // UNVERIFIED: the numbered citations, a picture in a turn, a picture still being drawn.
  sources: css('ms-grounding-sources', 'ms-search-entry-point', '.grounding-sources', '[class*="citation-sources"]'),
  picture: css('ms-image-chunk img', 'ms-chat-turn img[src^="blob:"]', 'ms-chat-turn img[src^="data:"]'),
  'picture-pending': css('ms-image-chunk', '[class*="image-loading"]'),
  upload: [{ css: 'button', name: '^insert images, videos, audio, or files$' }],
  // Image models' Run settings (Nano Banana 3, seen 2026-12-15): three mat-selects and the Image search switch (phase 3).
  'image-aspect': [{ css: 'mat-select', name: '^aspect ratio$' }],
  'image-resolution': [{ css: 'mat-select', name: '^resolution$' }],
  'image-background': [{ css: 'mat-select', name: '^background$' }],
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
export const SNAPSHOT_OPENERS = ['more-actions', 'thinking', 'model-picker', 'tools-menu', 'turn-menu', 'export-menu', 'system'] as const;
export type SnapshotOpener = (typeof SNAPSHOT_OPENERS)[number];
/** The only controls whose patterns may name a delete: the cleanup registry's, for prompts Comma made. */
export const DELETE_CONTROLS: readonly AiControl[] = ['delete', 'delete-confirm'];

/** Words for a control in a message to a person. */
export const AI_CONTROL_WORDS: Partial<Record<AiControl, string>> = {
  composer: 'the prompt box', run: 'the Run button', stop: 'the Stop button', turn: 'the answer', 'new-chat': 'the New chat button',
  'more-actions': 'the More actions button', 'model-label': 'the model in Run settings', thinking: 'the Thinking level',
  system: 'System instructions', 'tool-switch': 'the tool switches', sources: 'the sources list', picture: 'the picture',
};
