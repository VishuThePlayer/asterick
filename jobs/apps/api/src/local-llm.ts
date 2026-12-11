import { spawn, execFile } from 'node:child_process';
import { existsSync, openSync } from 'node:fs';
import { join } from 'node:path';

/**
 * Start/stop the user's local llama.cpp models from the app (replaces double-clicking
 * D:\AI\start-*.bat). Presets copy the user's own tuned flags, plus two agent-friendly
 * changes from the tuning research: one slot (-np 1) so the prompt cache isn't evicted,
 * and --no-reasoning-preserve so old reasoning doesn't eat the context.
 */
export type LocalPreset = { id: string; label: string; detail: string; vision: boolean; /** Free system RAM this preset needs (GB), checked by the watchdog before starting. */ needGb: number; args: (dir: string) => string[] };

const AI_DIR = process.env.LOCAL_AI_DIR ?? 'D:\\AI';
const LLAMA = () => join(AI_DIR, 'llama.cpp', 'bin', 'llama-server.exe');
const GEMMA_MODEL = 'ollama\\models\\blobs\\sha256-4c856523d61d77922dbc0b26753a6bf6208e5d69d80db0c04dcd776832d054c5';
const GEMMA_MMPROJ = 'ollama\\models\\blobs\\sha256-d8e2de16e17515d9061b23c9a002715f996f9e0c87b93a9354264611bfab9239';
// --cache-ram 0 and --ctx-checkpoints 1: by default llama-server keeps a prompt cache of up to 8 GB
// plus 8 context checkpoints in system RAM, which is wasted memory for a single-user agent.
const common = ['-fa', 'on', '-ctk', 'q8_0', '-ctv', 'q8_0', '-np', '1', '--load-mode', 'none', '--metrics', '--cache-ram', '0', '--ctx-checkpoints', '1', '--jinja', '--host', '127.0.0.1', '--port', '8080'];
// Fewer CPU threads and smaller batches: slower, but far less combined CPU+GPU load. This laptop
// has cut its power under full load, so the gentle preset is the one to use until that is fixed.
const gentle = ['-t', '6', '-tb', '6', '-b', '256', '-ub', '256'];

export const LOCAL_PRESETS: LocalPreset[] = [
  {
    id: 'glm-gentle', label: 'GLM-4.7-Flash · gentle', detail: 'Same model, 16K context, limited to 6 CPU threads and small batches. Slower, much lighter on the laptop.', vision: false, needGb: 9,
    args: dir => ['-m', join(dir, 'llama.cpp', 'models', 'GLM-4.7-Flash-UD-Q4_K_XL.gguf'), '--alias', 'glm-4.7-flash', '-c', '16384', '-ngl', '99', '--n-cpu-moe', '21', '--no-reasoning-preserve', ...gentle, ...common],
  },
  {
    id: 'glm', label: 'GLM-4.7-Flash · fast', detail: 'Best for the agent and chat. 16K context, ~42 tokens/s, text only.', vision: false, needGb: 9,
    // Measured with llama-bench on this laptop (pp2048 / tg128): 21 CPU expert layers, 24 threads,
    // ubatch 512 gave 427 / 31.9 tok/s; 18 layers, 8 threads, ubatch 1024 gave 656 / 37.8 tok/s.
    // 19 keeps about 1 GB of VRAM free for the 16K KV cache.
    args: dir => ['-m', join(dir, 'llama.cpp', 'models', 'GLM-4.7-Flash-UD-Q4_K_XL.gguf'), '--alias', 'glm-4.7-flash', '-c', '16384', '-ngl', '99', '--n-cpu-moe', '19', '-t', '8', '-ub', '1024', '--no-reasoning-preserve', ...common],
  },
  {
    id: 'glm-long', label: 'GLM-4.7-Flash · long context', detail: '32K context for long chats/pages, ~21 tokens/s, text only. Needs more free RAM.', vision: false, needGb: 12,
    // The bigger KV cache needs VRAM: at 20 CPU expert layers it spilled into shared memory and
    // read prompts at 66-372 tok/s; at 23 it uses 11.1 GB and reads 24K tokens at 570 tok/s.
    args: dir => ['-m', join(dir, 'llama.cpp', 'models', 'GLM-4.7-Flash-UD-Q4_K_XL.gguf'), '--alias', 'glm-4.7-flash', '-c', '32768', '-ngl', '99', '--n-cpu-moe', '23', '-t', '8', '-ub', '1024', '--no-reasoning-preserve', ...common],
  },
  {
    id: 'gemma', label: 'Gemma 4 26B · sees screenshots', detail: 'Vision + text, 16K context, ~49 tokens/s. Use when the agent needs to look at pages.', vision: true, needGb: 9,
    args: dir => ['-m', join(dir, GEMMA_MODEL), '--mmproj', join(dir, GEMMA_MMPROJ), '--alias', 'gemma4', '-c', '16384', '-ngl', '99', '--n-cpu-moe', '14', ...common],
  },
];

/** Docker: the model server runs on the host machine, so this process must not try to start or stop it. */
export const localManagedOnHost = () => process.env.LOCAL_LLM_CONTROL === 'host';
const HOST_MANAGED_MESSAGE = 'The local model runs on the host machine, outside Docker. Start or stop llama-server there; Applyer will detect it by itself.';
export function localAvailable() { return !localManagedOnHost() && existsSync(LLAMA()); }

const run = (file: string, args: string[]) => new Promise<void>(resolve => { execFile(file, args, { windowsHide: true }, () => resolve()); });

/** Stop any running llama-server (frees GPU/RAM). Only that one process name is touched. */
export async function stopLocal() { if (localManagedOnHost()) throw new Error(HOST_MANAGED_MESSAGE); if (process.platform === 'win32') await run('taskkill', ['/f', '/im', 'llama-server.exe']); }

/** Start a preset in the background; logs go to data/llama-<id>.log. Loading from D: takes ~2–3 min. */
export async function startLocal(presetId: string, logDir: string, guard?: (needGb: number) => Promise<{ ok: boolean; reason: string }>) {
  if (localManagedOnHost()) throw new Error(HOST_MANAGED_MESSAGE);
  const preset = LOCAL_PRESETS.find(item => item.id === presetId);
  if (!preset) throw new Error('Unknown model preset.');
  if (guard) { const check = await guard(preset.needGb); if (!check.ok) throw new Error(check.reason); }
  if (!localAvailable()) throw new Error(`llama.cpp not found at ${LLAMA()}. Plug in the drive with D:\\AI (or set LOCAL_AI_DIR).`);
  await stopLocal();
  const log = openSync(join(logDir, `llama-${preset.id}.log`), 'a');
  const child = spawn(LLAMA(), preset.args(AI_DIR), { detached: true, stdio: ['ignore', log, log], windowsHide: true });
  child.unref();
  return { started: preset.label, pid: child.pid };
}
