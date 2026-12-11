# Making the agent better over time

Fine-tuning is the *last* lever. In order of payoff:

1. **Skills (`skills/*.md`)** — site playbooks loaded on demand. When a run on a new site goes well, add what worked as a skill. Cheapest, instant, works with any model.
2. **Memory (`data/memory/MEMORY.md`)** — your facts and standing rules, injected into every chat/run.
3. **Few-shot from good runs** — runs you rate 👍 in *Agent runs* are the best examples of correct behaviour.
4. **LoRA fine-tuning** of an open model on your 👍 runs, served locally (Ollama / LM Studio / llama.cpp) and selected in *Settings → Local model*. Worth it once you have ~200+ good runs of the same kind (e.g. Workday form filling).

## Why not fine-tune on Groq?
Groq only *hosts* LoRA adapters, only on Enterprise plans, and only for `llama-3.1-8b-instant` (which their deprecation page lists as shut down). Train elsewhere, serve locally.

## 1. Collect data
- Use the app normally. Every chat turn and browser-agent run is logged to `data/trajectories.jsonl` (screenshots stripped, **passwords never included** — secrets go vault→extension only).
- In **Agent runs**, open a run and click 👍 Good or 👎 Bad. Only 👍 runs are exported.
- Export: Settings → *Download training JSONL* (or `GET /v1/trajectories/export`). Format: one `{"messages":[...], "tools":[...]}` per line (OpenAI chat format with tool calls) — what Unsloth/Axolotl/TRL accept.

## 2. Train (GPU machine or free Colab/Kaggle T4)
```bash
pip install unsloth trl datasets
python scripts/train_lora.py --data asterick-train.jsonl --base unsloth/Qwen2.5-7B-Instruct --out asterick-lora
```
- Base model: pick one with native tool calling (Qwen2.5/Qwen3 Instruct, Llama 3.1 Instruct). 7–8B fits a 16 GB GPU in 4-bit; 3B for 8 GB.
- Start with 1–3 epochs, LoRA r=16. More epochs on a few hundred examples overfits.

## 3. Serve locally
The script also writes `asterick-lora-gguf/` (q4_k_m). With Ollama:
```bash
ollama create asterick -f asterick-lora-gguf/Modelfile
```
Then Settings → Local model → `asterick`, base URL `http://localhost:11434/v1`, and route e.g. `browser_agent` or `chat` to *local → Groq*.

## 4. Check it actually improved
Keep 20 👍 runs out of training. Replay their user goals against the old and new model and compare: tool-call validity, steps to completion, and whether it asked before submitting. Only switch routing if the new model wins.
