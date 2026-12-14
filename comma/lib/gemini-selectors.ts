/**
 * Every selector and label pattern the Gemini page scripts use, in one table: a named list of candidates per control,
 * tried in order. An injected function cannot import, so the orchestrator passes this table to every page function as
 * an argument (it is plain JSON: a pattern is a regex source, matched without case against the control's accessible
 * name). When Gemini's page changes, the fix is here: capture a fixture, add a failing test, extend a candidate list.
 *
 * Which candidate matched is reported (`gemini_health`, and notes such as `response:fallback-selector`), so a page that
 * drifted shows up as degraded instead of failing silently.
 */

/** One way to find a control: elements matching `css`, and, with `name`, only those whose accessible name matches it. */
export type Candidate = { css: string; name?: string };

export const CONTROLS = [
  'composer', 'send', 'stop', 'response', 'response-body', 'thinking-mark', 'notice', 'login-link', 'attachment', 'picture',
  'picture-pending', 'captcha', 'response-error', 'picker', 'model-item', 'thinking-item', 'menu-item', 'new-chat', 'upload',
  'canvas-chip', 'canvas-panel', 'canvas-anchor', 'canvas-title', 'canvas-editor', 'canvas-doc', 'canvas-copy', 'canvas-close', 'canvas-busy',
  'canvas-code-tab', 'tool-chip', 'tools-menu', 'tool-item', 'dialog', 'account-button', 'research-plan',
  'video', 'audio', 'temp-toggle', 'temp-marker', 'user-turn', 'delete-confirm', 'sidebar-toggle', 'sidebar-close', 'answer-actions', 'mode-chat', 'mode-task',
  'sources',
] as const;
export type Control = (typeof CONTROLS)[number];
export type GeminiSelectors = Record<Control, Candidate[]>;

const css = (...list: string[]): Candidate[] => list.map(item => ({ css: item }));

export const GEMINI_SELECTORS: GeminiSelectors = {
  composer: css('div[role="textbox"][aria-label*="prompt" i]', 'rich-textarea [contenteditable="true"]', '.ql-editor[contenteditable="true"]'),
  send: [{ css: 'button', name: '^send message$' }, { css: 'button.send-button' }],
  stop: css('button[aria-label*="Stop" i]', 'button.stop'),
  // The first candidate is Gemini's own element; the second is a looser fallback (noted as `response:fallback-selector`).
  response: css('model-response', 'message-content'),
  'response-body': css('.markdown', '.model-response-text'),
  'thinking-mark': css('[aria-label*="thinking" i][aria-busy="true"]', '.thinking-indicator', '[class*="loading-indicator"]', '[class*="progress-indicator"]', 'mat-progress-bar', '.avatar_spinner_animation'),
  notice: css('[role="alert"]', 'snack-bar-container', 'simple-snack-bar', '.error-message', '[data-test-id="error-message"]'),
  'login-link': css('a[href*="accounts.google.com/ServiceLogin"]', 'a[href*="accounts.google.com/signin"]'),
  attachment: css('uploader-file-preview', '[data-test-id="file-preview"]', '.attachment-preview', 'button[aria-label*="Remove file" i]'),
  picture: css('generated-image img', 'single-image img'),
  // A picture still being drawn: its frame is there, its <img> is not yet.
  'picture-pending': css('generated-image', 'single-image', '[class*="image-loading"]', '[data-test-id*="image-placeholder" i]'),
  captcha: css('iframe[src*="recaptcha"]', '.g-recaptcha'),
  'response-error': css('.response-error', '[data-test-id*="error" i]', '[class*="stopped-response"]'),
  // Live 2026-12-14: `button[data-test-id="bard-mode-menu-button"]` named "Open mode picker, currently Neon", inside
  // `bard-mode-switcher` / `.model-picker-container`. The later candidates keep it found if the label is reworded.
  picker: [{ css: 'button', name: 'mode picker|model picker|choose.*model|select.*model|switch model' }, { css: 'button[data-test-id="bard-mode-menu-button"]' }, { css: 'bard-mode-switcher button' }, { css: '.model-picker-container button' }, { css: 'button.input-area-switch' }, { css: 'button', name: '^open .*picker|currently (auto|hydrogen|neon|carbon)' }],
  // The Chat | Task toggle under the prompt box (live 2026-12-14): two buttons in a `gem-segmented-button-row`, the
  // selected one has aria-pressed="true". A request needs Chat; Task mode is switched back before anything is typed.
  'mode-chat': [{ css: 'gem-segmented-button button', name: '^chat$' }, { css: 'chat-spark-toggle button', name: '^chat$' }],
  'mode-task': [{ css: 'gem-segmented-button button', name: '^task$' }, { css: 'chat-spark-toggle button', name: '^task$' }],
  'model-item': css('gem-menu [role="menuitemradio"]', '[role="menu"] [role="menuitemradio"]'),
  'thinking-item': [{ css: 'gem-menu [role="menuitem"]', name: '^thinking level' }, { css: 'gem-menu gem-menu-item', name: '^thinking level' }, { css: '[role="menu"] [role="menuitem"]', name: '^thinking level' }, { css: 'gem-menu-item', name: '^thinking level' }],
  'menu-item': css('[role="menuitem"]', '[role="menuitemradio"]', '[role="option"]', 'button.bard-mode-list-button', '.mat-mdc-menu-item'),
  'new-chat': [{ css: 'a', name: '^new chat$' }, { css: 'button', name: '^new chat$' }, { css: '[data-test-id="new-chat-button"]' }],
  upload: [{ css: 'button', name: 'upload|add files?|open upload' }],
  'canvas-chip': css('immersive-entry-chip', '[data-test-id*="immersive" i]', '[class*="immersive-entry"]'),
  'canvas-panel': css('immersive-panel', 'code-immersive-panel', '[data-test-id="immersive-panel"]', '[class*="immersive-panel"]', 'extended-response-panel'),
  'canvas-title': css('[data-test-id*="title" i]', '.title-text', '.immersive-title', '[class*="title"]', 'h1', 'h2'),
  // The live page (2026-12-14) names the panel's content area "Canvas editor" (a rich-text div for a document, Monaco
  // for code): when no panel tag matches, the panel is found from it (its nearest ancestor with the Close button).
  'canvas-anchor': css('[aria-label="Canvas editor" i]', '[aria-label^="canvas editor" i]'),
  'canvas-editor': css('.monaco-editor', '[class*="code-editor"]', 'xap-code-editor'),
  // A document Canvas is rich text, editable only once clicked ("Click anywhere to type"): not always contenteditable.
  'canvas-doc': css('.ProseMirror', '[aria-label="Canvas editor" i] [contenteditable]', '[aria-label="Canvas editor" i] [role="textbox"]', '[contenteditable="true"]', 'immersive-editor', '.markdown', '[aria-label="Canvas editor" i]'),
  'canvas-copy': [{ css: 'button', name: '^copy( code| to clipboard| contents?)?$' }, { css: 'button[data-test-id*="copy" i]' }],
  'canvas-close': [{ css: 'button', name: '^close( panel| canvas)?$' }, { css: 'button[data-test-id*="close" i]' }],
  // The panel is still being written: a busy mark, a progress bar, or its own Stop.
  'canvas-busy': [{ css: '[aria-busy="true"]' }, { css: 'mat-progress-bar' }, { css: '[class*="progress-indicator"]' }, { css: '[class*="generating"]' }, { css: 'button', name: '^stop' }],
  'canvas-code-tab': [{ css: '[role="tab"]', name: '^code$' }, { css: 'button', name: '^(show )?code$' }],
  // A tool picked in the prompt box (Deep Research, Canvas, Image, Video ...) shows as a chip with a deselect button.
  'tool-chip': [{ css: 'button', name: '^(deselect|turn off)\\b' }, { css: '.toolbox-drawer-item-deselect-button' }],
  // UNVERIFIED: the live page (2026-12-14) shows "Upload & tools" instead of "Tools"; its exact label and the menu it
  // opens were not captured. Fix from a gemini_snapshot of the open menu.
  'tools-menu': [{ css: 'button', name: '^tools$' }, { css: 'toolbox-drawer button' }, { css: 'button', name: '^(open )?upload (&|and) tools( menu)?$' }],
  'tool-item': css('[role="menuitemcheckbox"]', '[role="menuitem"]', 'toolbox-drawer-item button', '.toolbox-drawer-item'),
  // A promo, a terms notice or any other modal over the page (Gemini's own "Delete chat?" is told apart by its text).
  // Comma only ever presses Escape on one: it never clicks a button in it, so it never accepts terms for anybody.
  dialog: css('[role="dialog"]', '[role="alertdialog"]', 'mat-dialog-container'),
  'account-button': [{ css: 'a', name: '^google account' }, { css: 'button', name: '^google account' }],
  'research-plan': [{ css: 'deep-research-confirmation-widget' }, { css: '[data-test-id*="research-plan" i]' }, { css: 'button', name: '^start research$' }],
  // Temporary chat (live test T4, 2026-12-14): a top-bar `button` named "Turn on temporary chat", "Turn off temporary
  // chat" once on. The marker before sending is the heading "Just stopping by?"; after, "Temporary Chat" in the chat.
  'temp-toggle': [{ css: 'button', name: '^turn (on|off) temporary chat$' }, { css: 'button', name: 'temporary chat' }, { css: '[data-test-id*="temp" i]' }],
  'temp-marker': [{ css: 'h1, h2, h3, [role="heading"]', name: '^just stopping by\\?$' }, { css: 'h1, h2, h3, [role="heading"], span, div', name: '^temporary chat$' }],
  // The prompts on the page (the first one is checked against the one Comma typed before a chat is deleted). UNVERIFIED
  // against the live page: when none is found the check is skipped and noted (`delete:probe-unread`), never guessed.
  'user-turn': css('user-query .query-text', 'user-query', '[data-test-id="user-query"]', '.query-text'),
  // The Delete confirm button (its label was not seen live: refused before the dialog in T1). Only ever pressed inside a
  // dialog whose text says it deletes a chat; none matching is `failedStep: dialog`, loud, and nothing is pressed.
  'delete-confirm': [{ css: 'button', name: '^delete$' }, { css: 'button', name: '^(yes,? )?delete( chat| conversation)?$' }, { css: 'button[data-test-id="confirm-button"]' }, { css: 'button[data-test-id*="delete" i]' }],
  // The sidebar holds the chat rows a delete needs. Live (gemini-tab-live-tests.md): "Close sidebar" shows while it is
  // open; the button that opens a collapsed one is "Main menu" (design 2.4, not seen live: noted when absent).
  'sidebar-toggle': [{ css: 'button', name: '^(main menu|expand menu|open sidebar|open menu|show sidebar)$' }, { css: '[data-test-id="side-nav-menu-button"]' }],
  'sidebar-close': [{ css: 'button', name: '^(close sidebar|collapse menu|hide sidebar)$' }],
  // The row under a finished answer (copy, rate, redo): with the stop button gone, an answer is done after 500 ms of
  // quiet instead of 1.5 s. Not seen live yet: when it is not found the watch keeps the 1.5 s (never shorter).
  'answer-actions': [{ css: 'message-actions' }, { css: '[data-test-id="message-actions"]' }, { css: 'button', name: '^(copy( response)?|good response|bad response|redo|regenerate)$' }],
  // The holders of Gemini's grounding links in an answer (footnotes, carousels, the sources panel). Every candidate that
  // matches is read (not only the first). Hand-written from an old page: when none matches, external links in the answer
  // body stand in (gemini-page.ts geminiRead), noted `sources:links`.
  sources: css('source-footnote', 'sources-carousel-inline', 'sources-list', 'source-inline-chip', '[data-test-id="sources"]', '.source-list'),
  video: css('video', 'generated-video'),
  audio: css('audio', 'generated-audio'),
};

/** Controls a request cannot do without: missing one fails fast as `selector_drift`, naming it. */
export const REQUIRED_CONTROLS: readonly Control[] = ['composer', 'send', 'response'];
/** What `gemini_health` can check on an idle new-chat page; the rest only show while answering, so they are "not-shown". */
export const IDLE_CONTROLS: readonly Control[] = ['composer', 'send', 'picker', 'new-chat', 'upload', 'account-button'];

/** Words for a control in a message to a person. */
export const CONTROL_WORDS: Partial<Record<Control, string>> = {
  composer: 'the prompt box', send: 'the send button', response: 'the answer area', stop: 'the stop button', picker: 'the model picker',
  'new-chat': 'the New chat button', 'canvas-panel': 'the Canvas panel', 'account-button': 'the account button',
  picture: 'the picture', 'picture-pending': 'the picture frame', sources: 'the sources list',
};

/** The controls a picture answer is read with: checked on the answer page after a picture request (see checkPictures). */
export const PICTURE_CONTROLS: readonly Control[] = ['picture', 'picture-pending'];
/**
 * UNVERIFIED: the names of the image tool in the tools menu ("Upload & tools" on the live page). Tried in order; none
 * found is noted `image-tool:absent` and the request goes on (the prompt itself asks for a picture).
 */
export const IMAGE_TOOL_NAMES: readonly string[] = ['Images', 'Image', 'Create images', 'Create image', 'Create an image'];
