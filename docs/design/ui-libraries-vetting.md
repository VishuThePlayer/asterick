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

## Checked again, 2026-12-13 (before the whole-app revamp)

Each site's licence file, registry and source were read this time, not only its home page. This corrects the table above where they differ; `ui-revamp-critique.md` has the decision that followed.

| Site | Licence, as stated | Needs | What changed from the table above |
|---|---|---|---|
| affectui.com | MIT for the 75 free items (repo `flohoeller/affectui`, LICENSE: MIT) | Nothing: plain CSS, `"dependencies": []` | **Approval Card, Agent Activity Log and Reasoning Summary are Pro** (their registry files answer 401). Free and relevant: Tool Call Card, Decision Inbox, Email Draft, Empty State, Segmented Control |
| uiarc.dev (Arc) | MIT for the free tier (`uiarc.dev/license`; repo `kuratlielia/uiarc`, LICENSE: MIT) | `motion`, lucide, Radix for dialog and select. **No Tailwind**: each item is a `.tsx` and a CSS module | The table said "Tailwind ?" and "probably not". It fits our stack as it is. Sidebar, settings page and agent approvals are Pro |
| boardui.com | MIT for the free tier (`boardui.com/license`; repo `BoardUI/boardui`) | Tailwind 4, React Aria, TanStack Table, Remix icons, a theme of 578 custom properties | Unchanged: the calmest kit, and a second design system |
| beui.dev | MIT (repo `starc007/ui-components`) | Tailwind 4, `motion`, clsx, tailwind-merge | Its calm pieces are large: the approval card is 35 files and brings a sound engine; the bar chart is 45 files |
| evilcharts.com | MIT (repo `legions-developer/evilcharts`) | Recharts, `motion`, Tailwind classes, shadcn's `cn` | Unchanged |
| transitions.dev | **Its own licence, not MIT**: free to use, copy and modify in personal and commercial work; the library itself may not be redistributed | Nothing: CSS | The table said "Core MIT" |
| kobra.systems | Free tier: 11 components, "Personal use only"; the terms forbid publishing the source | Tailwind 4, Base UI, `motion` | The owner has said personal use fits this project. Tabs, accordion, switch, button and tooltip are paid, so only its measured values were of use |
| horizonx.so | Paid | Not stated | Looked at for its visual language only |
| libraries.dev | MIT for the nine libraries; its models are non-commercial | React 18+ | Effects only (beam, orb, liquid metal) |
| bencho.dev | MIT for the free blocks (`bencho.dev/licence`) | Not verified | The table said the licence page was empty. Mostly playful micro-interactions |

Nothing was signed up for, bought or installed. No file was downloaded from any of them into this repository.
