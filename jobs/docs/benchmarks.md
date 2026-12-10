# Agent benchmarks (scripts/compare-models.mts)

Task: fill the local test application form (/test/form, 15 scored fields incl. 4 dropdowns,
phone, resume upload, consent, free-text) and stop at the submit approval. Same goal text for
every engine. Memory watchdog active throughout.

PC: RTX 5070 Ti Laptop 12 GB VRAM, 31.4 GB RAM. Local model: GLM-4.7-Flash UD-Q4_K_XL,
16K context, `-np 1 --no-reasoning-preserve`, thinking off per request, `cache_prompt`.

| Date | Engine | Outcome | Time | Steps | Tokens | Accuracy | Notes |
|---|---|---|---|---|---|---|---|
| 2026-12-02 | Groq (qwen3.8-27b) | submit approval | 202 s | 6 | 28.9K | 15/15 | ~45 s/step waiting on 8K TPM |
| 2026-12-02 | Local GLM 16K | out of steps | 55 s | 30 | 153.8K | 11/15 | used select_option on native <select>, repeated 27× |
| 2026-12-02 | Local GLM 16K (fixed) | submit approval | **24 s** | 9 | 27.5K | **15/15** | forgiving select_option + loop breaker |

Takeaways
- For the browser agent, local GLM 16K is ~8× faster than Groq at equal accuracy (no rate limit).
  Use "Both together" mode so agent steps run locally and chat stays on Groq.
- Weaker models fail by repeating a bad call; fix tools/loop first, fine-tune last.
- Never run 128K-context profiles on this laptop with other apps open (crashed the PC once).

Run it: `apps/api/node_modules/.bin/tsx scripts/compare-models.mts groq local`

## 2026-12-02: context ladder aborted (PC powered off)
`scripts/context_ladder.py` powered the laptop off 30 s into its first rung (32K). Not a memory problem:
8 GB RAM free, watchdog silent, Windows Kernel-Power 41 with BugcheckCode 0, no minidump. The same kind of
shutdown appears 13 times in 30 days in the event log, mostly without any test running. Sustained full
CPU+GPU load trips a hardware protection (heat or power). Do not run this script or `bench_local.py` on this
laptop until that is fixed. Measured before the cut: model load 180 s, 11.2 GB VRAM, prefill ~700–800 tokens/s.
