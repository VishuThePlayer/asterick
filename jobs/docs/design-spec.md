# Applyer UI design spec (from Render + Railway research, 2026-12-01)

Sources: railway.com + /assets/globals-*.css, render.com + _next CSS bundles. Values marked (src) read from CSS; dashboard component specs approx (logged-in dashboards not inspected).

## Merged tokens (use these)
```css
:root{
  --bg:#0d0c14; --bg-sunk:#08070c; --surface:#13111c; --surface-2:#1b1a28;
  --overlay:rgba(5,4,10,.65); --hover:rgba(255,255,255,.04); --active:rgba(255,255,255,.07);
  --border:#272735; --border-strong:#3a3a4a; --border-subtle:rgba(255,255,255,.06);
  --text:#f3f3f6; --text-2:#b4b4c0; --text-3:#868593; --text-4:#53535f;
  --accent:#7e64fb; --accent-strong:#6c35f5; --accent-soft:#b3b1fa; --accent-bg:rgba(126,100,251,.14); --accent-glow:rgba(133,59,206,.35);
  --success:#00db7c; --success-bg:rgba(0,219,124,.12);
  --warning:#e2c26b; --warning-bg:rgba(226,194,107,.12);
  --danger:#e96770;  --danger-bg:rgba(233,103,112,.12);
  --info:#70c5ff;    --info-bg:rgba(112,197,255,.12);
  --r-sm:4px; --r-md:6px; --r-lg:8px; --r-xl:12px; --r-full:9999px;
  --shadow-card:inset 0 0 0 1px var(--border-subtle),0 10px 30px -16px rgba(0,0,0,.8);
  --shadow-pop:0 1px 1px rgba(0,0,0,.3),0 10px 12px rgba(0,0,0,.7);
  --ring:0 0 0 1px var(--accent),0 0 0 4px rgba(126,100,251,.22);
  --font-sans:var(--font-geist-sans),Inter,system-ui,sans-serif;
  --font-mono:var(--font-geist-mono),ui-monospace,SFMono-Regular,Menlo,monospace;
  --fs-xs:11px; --fs-sm:12px; --fs-md:13px; --fs-base:14px; --fs-lg:16px; --fs-xl:20px; --fs-2xl:28px;
  --tracking-display:-.02em; --tracking-caps:.12em;
  --sidebar-w:240px; --topbar-h:52px; --row-h:44px; --control-h:36px; --control-h-sm:32px;
  --ease:cubic-bezier(.2,.8,.2,1); --dur:.15s;
}
```

## Components
- Sidebar 240px, page bg, 1px right border. Items 32px, padding 0 10px, radius 6px, 13px, text-2; hover bg --hover + text; active bg --active + 2px left accent bar. Transition .15s.
- Top bar 52px, sticky, glass: `background:color-mix(in srgb,var(--bg) 80%,transparent);backdrop-filter:saturate(140%) blur(12px)`, bottom border; breadcrumb left, ⌘K trigger right.
- Cards/panels: surface bg, 1px border, radius 8–12px, padding 16–20px, --shadow-card; hover border one step brighter.
- Tables: header 11–12px caps text-3 + bottom border; rows 44px, 1px separators, no zebra; hover --hover; whole row clickable. Status pill 20px tall, padding 0 8px, full radius, 12px, 6px dot, bg = status 12–14% alpha, 1px inset border at 25% alpha.
- Buttons 32px (36 large), radius 6px. Primary: accent-strong solid + `inset 0 1px 0 rgba(255,255,255,.25)` sheen. Secondary: surface-2 + border. Ghost: transparent, hover --hover. Press scale(.98).
- Inputs 36px, bg rgba(255,255,255,.03), 1px border, radius 6px, focus: border accent + --ring. Placeholder text-3.
- Tabs: underline style, 40px, 2px accent underline on active.
- Command palette: 560px, radius 12px, --shadow-pop, backdrop rgba(0,0,0,.6) blur 4px; search row 48px, rows 36px, selected --active.
- Toasts: bottom-right, 360px, radius 8px, surface-2 + border, 3px left status border, enter translateY(8px)+fade .2s.
- Drawer: 420–480px from right, left border, slide .2s ease-out; modal 480px radius 12px.
- Log stream (deploy-log style): bg --bg-sunk, mono 12.5px/20px; timestamp column text-4 tabular-nums; error --danger, warn --warning, success --success; line hover --hover; auto-scroll + "Follow" pill when scrolled up; blinking ▍ on live line.
- Kanban: columns ~280px, gap 12px, header 12px caps + count badge; cards surface, border, radius 8px, padding 12px; dragging: lifted shadow + inset 1.5px accent; drop target dashed 30% accent border.
- Empty states: centered, 40px icon tile with border, 14px title, 13px description text-2, one primary button; optional faint grid behind with radial mask.

## Premium techniques
1. Inner highlight border: `box-shadow:inset 0 0 0 1px rgba(255,255,255,.06), 0 10px 30px -16px rgba(0,0,0,.8)`
2. Top-edge sheen on primary buttons: `inset 0 1px 0 rgba(255,255,255,.25), 0 1px 1px rgba(0,0,0,.3)`
3. Gradient border via mask (::before, padding:1px, mask-composite:exclude) for the focused/primary card only.
4. Faint grid background masked radially: 32px grid of rgba(255,255,255,.04) lines, `mask-image:radial-gradient(70% 60% at 50% 0,#000,transparent)`.
5. Focus ring: `:focus-visible{outline:none;box-shadow:var(--ring)}`
6. Glass top bar (above).
7. Railway glow fading to page color for hero/empty states: `linear-gradient(var(--bg) 0%,rgba(133,59,206,.35) 45%,var(--bg) 100%)` or `box-shadow:0 0 96px rgba(133,59,206,.1)`.
8. `font-variant-numeric:tabular-nums`; transitions .15s on bg/border/shadow/color.
Keep it subtle: alpha ≤16%, glows only in hero/empty states, app surfaces flat.

## Status colours (pipeline)
NEW/SAVED gray · APPLYING accent · APPLIED info · INTERVIEW warning · OFFER success · REJECTED/SKIPPED danger (muted)
