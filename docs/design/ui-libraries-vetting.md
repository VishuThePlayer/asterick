# UI inspiration sites: vetting (2026-12-12)

Our stack (ui/package.json): React 19, Vite 8, TypeScript, react-router, `motion` (framer-motion successor), own CSS tokens. No Tailwind, no shadcn. Based on home page plus one pricing/license page each; unverified details are marked "?".

| Site | What | License / price | Account | Stack | Fits us? | Worth taking | Verdict |
|---|---|---|---|---|---|---|---|
| affectui.com | 300 agent-UI components, one .tsx each | 75 free MIT; Pro from $249 one-time | Not for free items (? has login) | No Tailwind, no animation lib; added via shadcn CLI | Yes, copy the .tsx by hand | Approval Card, Tool Call Card, Agent Monitor/Inbox patterns | Use (free MIT items, copy by hand) |
| horizonx.so | Paid asset subscription (kits, shaders, textures) | $25-100/mo, no free tier | Yes | Not stated | No | Nothing | Skip |
| libraries.dev | Effect libs (border beam, thinking orbs) as npm and agent prompts | Libs MIT; ML models non-commercial only | Not for libs (?) | React 18+, zero deps | Yes, tiny deps | Border beam, thinking orb ideas | Borrow ideas (or use the MIT libs for one effect) |
| bencho.dev | Interactive component gallery (orb, liquid tooltip, genie, dynamic island) | Licence page empty; pricing unknown | ? | Unknown | Unknown | Micro-interaction ideas only | Borrow ideas only (license unclear) |
| boardui.com | Dashboard design system, 105 comps, 19 charts | Free Starter; paid $179-449 | ? | React 19, Tailwind 4, React Aria, TanStack Table | No (Tailwind) | Token structure, data-table and chart layout | Borrow ideas only |
| beui.dev | Animated copy-paste components | MIT free; Pro $249 | No | React, Tailwind, shadcn, framer-motion | Partial (needs Tailwind port) | Magnetic button, bloom menu, OTP input motion | Borrow ideas only |
| transitions.dev | Motion library, 48+ transitions, builder (HTML/CSS or React) | Core MIT; free plan; Pro paid | Free sign-up likely | CSS or React, no Tailwind | Yes | Modal, menu, toast, card-resize timing and easing | Use (MIT core, CSS/React output) |
| uiarc.dev | 266 animated components, shadcn CLI | Free 124 comps; Pro license page lacks prices; free license not verified | No | React, shadcn; Tailwind ? | Probably not | Command palette, elastic slider ideas | Borrow ideas only |
| kobra.systems | 120+ shadcn motion components | Free 11 comps, personal use only; $199 one-time | No | Tailwind + Base UI | No | Little | Skip (personal-use license) |
| evilcharts.com | Animated charts on Recharts/ECharts | MIT (GitHub) | No | shadcn + Recharts; Tailwind likely | Only if we add a chart lib | Chart styling and animation ideas | Borrow ideas only |

None looked dubious; all loaded. Nothing was signed up for or installed.

## Recommendations

1. **Agent-activity cards (affectui):** copy the structure of Tool Call Card, Approval Card and Agent Monitor into our own primitives (MIT, no deps). They fit Asterick's agent and approval flows and avoid generic dashboard cards.
2. **Motion tokens (transitions.dev):** read the MIT core transitions for modal, menu, toast and card-resize durations and easings. Put them in our CSS tokens (`--ease-*`, `--dur-*`) and use them in `motion` variants, so motion stays consistent instead of ad hoc.
3. **One signature "thinking" indicator (libraries.dev / bencho):** build a small orb or border-beam in CSS for in-progress agent state. Write our own, since it is only a few lines of CSS. Use it sparingly so it stays distinctive.
4. **Dashboard density (boardui):** borrow its token taxonomy and data-table and chart layout conventions, not code, since it needs Tailwind.

Avoid pulling in Tailwind, shadcn or Base UI for any of this.
