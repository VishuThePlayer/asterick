/*
 * affectUI Kbd, the clean variant. MIT, (c) 2026 Florian Höller (adfects).
 * Kept: one chip per key or combo, tinted from the text around it instead of outlined, so it reads on any ground;
 * the named keys (mod, ctrl, shift, enter, esc, arrows...) drawn for the platform, with ⌘ only on a Mac; the keys
 * spelled out for screen readers ("Control K") while the glyphs are hidden from them; glyphs a touch larger than
 * letters; the two sizes; the forced-colours edge. The styles are still injected once by React 19.
 * Changed: the face is Geist Mono, the one job mono has here; the radius is our 4 px; dark follows our `.dark` class
 * only. Nothing else.
 */
import { useSyncExternalStore, type ComponentPropsWithRef } from "react";

export type KbdPlatform = "mac" | "other";

export type KbdProps = ComponentPropsWithRef<"kbd"> & {
  /** One key or a combo, e.g. "esc" or ["mod", "K"]. Leave it out to show the children as one plain key. */
  keys?: string | readonly string[];
  /** sm: 16 px high, in menus and hints. md: 20 px high, in lists and help. */
  size?: "sm" | "md";
  /** Draw the keys for a Mac or for Windows and Linux; found out on its own when left out. */
  platform?: KbdPlatform;
};

export function Kbd({ keys, size = "sm", platform, className, children, ...rest }: KbdProps) {
  const detected = usePlatform();
  const os = platform === "mac" || platform === "other" ? platform : detected;
  const list = keys == null ? [] : (typeof keys === "string" ? [keys] : [...keys]).filter((k) => typeof k === "string" && k.trim() !== "");
  const parts = list.map((k) => describe(k, os));
  // Nothing to show: no keys, no children, no empty chip either.
  if (!parts.length && (children == null || children === false || children === "")) return null;

  return (
    <>
      {/* React 19 hoists this into <head> once, no matter how many chips render. */}
      <style href="ui-kbd-clean" precedence="default">
        {css}
      </style>
      <kbd className={["ui-kbdc", className].filter(Boolean).join(" ")} data-size={size === "md" ? "md" : "sm"} data-os={os} {...rest}>
        {parts.length ? (
          <>
            {/* The glyphs are for the eye; the spelled-out names for screen readers. */}
            <span className="ui-kbdc__keys" aria-hidden="true">
              {parts.map((p, i) => (
                <span key={i} className="ui-kbdc__key" data-glyph={p.glyph ? "" : undefined}>
                  {p.label}
                </span>
              ))}
            </span>
            <span className="ui-kbdc__sr">{parts.map((p) => p.spoken).join(" ")}</span>
          </>
        ) : (
          children
        )}
      </kbd>
    </>
  );
}

type Named = { mac: string; other: string; spoken: [mac: string, other: string]; glyph?: boolean };

const NAMED: Record<string, Named> = {
  mod: { mac: "⌘", other: "Ctrl", spoken: ["Command", "Control"], glyph: true },
  cmd: { mac: "⌘", other: "⌘", spoken: ["Command", "Command"], glyph: true },
  ctrl: { mac: "⌃", other: "Ctrl", spoken: ["Control", "Control"], glyph: true },
  alt: { mac: "⌥", other: "Alt", spoken: ["Option", "Alt"], glyph: true },
  shift: { mac: "⇧", other: "Shift", spoken: ["Shift", "Shift"], glyph: true },
  enter: { mac: "↵", other: "Enter", spoken: ["Return", "Enter"], glyph: true },
  esc: { mac: "Esc", other: "Esc", spoken: ["Escape", "Escape"] },
  tab: { mac: "Tab", other: "Tab", spoken: ["Tab", "Tab"] },
  space: { mac: "Space", other: "Space", spoken: ["Space", "Space"] },
  backspace: { mac: "⌫", other: "Backspace", spoken: ["Delete", "Backspace"], glyph: true },
  delete: { mac: "⌦", other: "Del", spoken: ["Forward delete", "Delete"], glyph: true },
  up: { mac: "↑", other: "↑", spoken: ["Up arrow", "Up arrow"], glyph: true },
  down: { mac: "↓", other: "↓", spoken: ["Down arrow", "Down arrow"], glyph: true },
  left: { mac: "←", other: "←", spoken: ["Left arrow", "Left arrow"], glyph: true },
  right: { mac: "→", other: "→", spoken: ["Right arrow", "Right arrow"], glyph: true },
  pageup: { mac: "PgUp", other: "PgUp", spoken: ["Page up", "Page up"] },
  pagedown: { mac: "PgDn", other: "PgDn", spoken: ["Page down", "Page down"] },
  home: { mac: "Home", other: "Home", spoken: ["Home", "Home"] },
  end: { mac: "End", other: "End", spoken: ["End", "End"] },
};

/** Other spellings people use for the same key. */
const ALIAS: Record<string, string> = {
  command: "cmd", meta: "cmd", "⌘": "cmd", control: "ctrl", option: "alt", opt: "alt", return: "enter", escape: "esc",
  del: "delete", arrowup: "up", arrowdown: "down", arrowleft: "left", arrowright: "right", pgup: "pageup", pgdn: "pagedown",
  "↑": "up", "↓": "down", "←": "left", "→": "right",
};

/** Spoken names for punctuation a screen reader might skip. */
const SPOKEN: Record<string, string> = {
  ".": "Period", ",": "Comma", "/": "Slash", "\\": "Backslash", "?": "Question mark", "[": "Left bracket",
  "]": "Right bracket", "-": "Minus", "+": "Plus", "=": "Equals", ";": "Semicolon", "'": "Quote", "`": "Backtick",
};

const describe = (raw: string, os: KbdPlatform) => {
  const key = raw.trim();
  const id = ALIAS[key.toLowerCase()] ?? key.toLowerCase();
  const named = NAMED[id];
  if (named) {
    const mac = os === "mac";
    const label = mac ? named.mac : named.other;
    return { label, spoken: named.spoken[mac ? 0 : 1], glyph: !!named.glyph && label.length === 1 };
  }
  // A single letter reads as a capital, like on the key itself.
  const label = key.length === 1 ? key.toUpperCase() : key;
  return { label, spoken: SPOKEN[key] ?? label, glyph: false };
};

const noop = () => () => {};
const isMac = () => {
  if (typeof navigator === "undefined") return false;
  const nav = navigator as Navigator & { userAgentData?: { platform?: string } };
  return /mac|iphone|ipad|ipod/i.test(nav.userAgentData?.platform || nav.platform || nav.userAgent || "");
};
/** "other" on the server and during hydration, then the real platform. */
const usePlatform = (): KbdPlatform => (useSyncExternalStore(noop, isMac, () => false) ? "mac" : "other");

const css = /* css */ `
/* The chip takes its tint from the text around it, so it reads on the page, on a hovered row and on the ink tooltip alike. */
.ui-kbdc {
  --ui-kbdc-bg: color-mix(in srgb, currentColor 7%, transparent);
  --ui-kbdc-edge: color-mix(in srgb, currentColor 6%, transparent);
  --h: 16px;
  --pad: 4px;
  display: inline-flex;
  flex: none;
  align-items: center;
  justify-content: center;
  box-sizing: border-box;
  min-width: var(--h);
  height: var(--h);
  margin: 0;
  padding: 0 var(--pad);
  border: 0;
  border-radius: 3px;
  background: var(--ui-kbdc-bg);
  box-shadow: inset 0 0 0 0.5px var(--ui-kbdc-edge);
  color: inherit;
  font-family: var(--mono);
  font-size: 10.5px;
  font-weight: 500;
  font-style: normal;
  line-height: 1;
  white-space: nowrap;
  vertical-align: middle;
  font-variant-numeric: tabular-nums;
  user-select: none;
}
.ui-kbdc[data-size="md"] { --h: 20px; --pad: 5px; border-radius: var(--r-xs); font-size: 12px; }
/* A combo sits in one chip: ⌘K close together, "Ctrl K" with a small space, left to right like the keys are pressed. */
.ui-kbdc__keys { display: inline-flex; align-items: center; gap: 1px; direction: ltr; unicode-bidi: isolate; }
.ui-kbdc[data-os="other"] .ui-kbdc__keys { gap: 3px; }
/* ⌘ ⇧ ⌥ and arrows look small next to letters in most fonts: a touch larger. */
.ui-kbdc__key[data-glyph] { font-size: 1.1em; }
/* Read by screen readers, not drawn. */
.ui-kbdc__sr { position: absolute; width: 1px; height: 1px; margin: -1px; padding: 0; overflow: hidden; clip-path: inset(50%); white-space: nowrap; border: 0; }
.ui-kbdc:has(.ui-kbdc__sr) { position: relative; }
/* Windows high contrast: the tint is dropped, an edge keeps the chip visible. */
@media (forced-colors: active) { .ui-kbdc { border: 1px solid CanvasText; } }
:where(.dark) .ui-kbdc { --ui-kbdc-bg: color-mix(in srgb, currentColor 10%, transparent); --ui-kbdc-edge: color-mix(in srgb, currentColor 8%, transparent); }
`;
