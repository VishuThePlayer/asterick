"""Find the largest local-model context this PC can run SAFELY, one step at a time.

For each rung it starts llama-server with that context size, waits for it to load, fills most of
the context with a realistic prompt (scripts/bench_local.py), records memory and speed, then stops
the server and waits for memory to come back before the next rung.

Safety (a 128K attempt once crashed this PC):
  - will not start a rung unless enough RAM and commit headroom are free;
  - a watchdog checks memory every 0.5 s and kills llama-server the moment free RAM or Windows
    commit headroom drops below the floor, then stops the whole ladder (no bigger rung is tried);
  - a rung that takes too long to load is killed;
  - the ladder stops at the first rung that fails or leaves too little memory.

Usage:  python scripts/context_ladder.py            (runs the ladder defined in RUNGS)
        python scripts/context_ladder.py 32768      (one rung only)
"""
import ctypes
import json
import os
import subprocess
import sys
import threading
import time
import urllib.request

AI_DIR = os.environ.get('LOCAL_AI_DIR', r'D:\AI')
SERVER = os.path.join(AI_DIR, 'llama.cpp', 'bin', 'llama-server.exe')
MODEL = os.path.join(AI_DIR, 'llama.cpp', 'models', 'GLM-4.7-Flash-UD-Q4_K_XL.gguf')
LOG = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), 'data', 'llama-ladder.log')
RESULTS = os.path.join(os.path.dirname(LOG), 'context-ladder-results.json')

# Memory floors, in GB. Free RAM is what Windows can still hand out; commit headroom is RAM + pagefile
# still unpromised. Running out of commit is what freezes or crashes Windows.
START_MIN_RAM, START_MIN_COMMIT = 10.0, 14.0      # needed before a rung may start
KILL_RAM, KILL_COMMIT = 3.5, 5.0                  # watchdog kills the server below these
STOP_LADDER_RAM = 5.0                             # if a loaded rung leaves less than this, do not go bigger
LOAD_TIMEOUT_S = 420

# Flags shared by every rung. By default llama-server keeps a prompt cache of up to 8 GB and 8
# context checkpoints in system RAM; at large contexts those are the usual cause of runaway memory.
# --cache-ram 0 and --ctx-checkpoints 1 cap them, and small batches keep the work buffers small.
COMMON = ['-m', MODEL, '--alias', 'glm-4.7-flash', '-fa', 'on', '-np', '1', '--no-reasoning-preserve', '--jinja',
          '--load-mode', 'none', '--cache-ram', '0', '--ctx-checkpoints', '1', '-b', '512', '-ub', '512', '--host', '127.0.0.1', '--port', '8080']

# name, context tokens, extra flags. Filled in from the research; edit here to change the ladder.
RUNGS = [
    ('32K', 32768, ['-ngl', '99', '--n-cpu-moe', '21', '-ctk', 'q8_0', '-ctv', 'q8_0']),
    ('64K', 65536, ['-ngl', '99', '--n-cpu-moe', '24', '-ctk', 'q8_0', '-ctv', 'q8_0']),
    ('96K', 98304, ['-ngl', '99', '--n-cpu-moe', '27', '-ctk', 'q8_0', '-ctv', 'q8_0']),
]


class MemoryStatus(ctypes.Structure):
    _fields_ = [('dwLength', ctypes.c_ulong), ('dwMemoryLoad', ctypes.c_ulong), ('ullTotalPhys', ctypes.c_ulonglong), ('ullAvailPhys', ctypes.c_ulonglong),
                ('ullTotalPageFile', ctypes.c_ulonglong), ('ullAvailPageFile', ctypes.c_ulonglong), ('ullTotalVirtual', ctypes.c_ulonglong),
                ('ullAvailVirtual', ctypes.c_ulonglong), ('ullAvailExtendedVirtual', ctypes.c_ulonglong)]


def memory():
    """(free RAM GB, free commit GB)."""
    status = MemoryStatus()
    status.dwLength = ctypes.sizeof(MemoryStatus)
    ctypes.windll.kernel32.GlobalMemoryStatusEx(ctypes.byref(status))
    return status.ullAvailPhys / 1024 ** 3, status.ullAvailPageFile / 1024 ** 3


def vram_mb():
    try:
        out = subprocess.run(['nvidia-smi', '--query-gpu=memory.used', '--format=csv,noheader,nounits'], capture_output=True, text=True, timeout=10).stdout.strip()
        return int(out.splitlines()[0])
    except Exception:  # noqa: BLE001
        return -1


def kill_server():
    subprocess.run(['taskkill', '/f', '/im', 'llama-server.exe'], capture_output=True)


tripped = threading.Event()
lowest = {'ram': 99.0, 'commit': 99.0}


def watchdog():
    while True:
        ram, commit = memory()
        lowest['ram'] = min(lowest['ram'], ram)
        lowest['commit'] = min(lowest['commit'], commit)
        if ram < KILL_RAM or commit < KILL_COMMIT:
            kill_server()
            tripped.set()
            print(f'\n!! WATCHDOG: free RAM {ram:.1f} GB, commit {commit:.1f} GB. llama-server killed to protect the PC.', flush=True)
        time.sleep(0.5)


def healthy():
    try:
        with urllib.request.urlopen('http://127.0.0.1:8080/health', timeout=3) as response:
            return json.load(response).get('status') == 'ok'
    except Exception:  # noqa: BLE001
        return False


def wait_for_memory(seconds=60):
    """After a rung, wait until Windows has the memory back."""
    for _ in range(seconds):
        ram, commit = memory()
        if ram >= START_MIN_RAM and commit >= START_MIN_COMMIT and vram_mb() < 1500:
            return True
        time.sleep(1)
    return False


def run_rung(name, context, extra):
    ram, commit = memory()
    print(f'\n=== {name} ({context} tokens) ===  free RAM {ram:.1f} GB, commit {commit:.1f} GB, VRAM used {vram_mb()} MB', flush=True)
    if ram < START_MIN_RAM or commit < START_MIN_COMMIT:
        return {'name': name, 'context': context, 'ok': False, 'why': f'not started: needs {START_MIN_RAM} GB RAM and {START_MIN_COMMIT} GB commit free'}
    lowest['ram'], lowest['commit'] = ram, commit
    with open(LOG, 'ab') as log:
        log.write(f'\n\n===== {name} {time.strftime("%H:%M:%S")} =====\n'.encode())
        process = subprocess.Popen([SERVER, '-c', str(context), *extra, *COMMON], stdout=log, stderr=log, creationflags=0x08000000)
    started = time.time()
    while not healthy():
        if tripped.is_set():
            return {'name': name, 'context': context, 'ok': False, 'why': 'watchdog killed it while loading', 'lowest_ram_gb': round(lowest['ram'], 1), 'lowest_commit_gb': round(lowest['commit'], 1)}
        if process.poll() is not None:
            return {'name': name, 'context': context, 'ok': False, 'why': f'server exited while loading (code {process.returncode}); see data/llama-ladder.log'}
        if time.time() - started > LOAD_TIMEOUT_S:
            kill_server()
            return {'name': name, 'context': context, 'ok': False, 'why': 'took too long to load'}
        time.sleep(2)
    load_s = time.time() - started
    ram_loaded, commit_loaded = memory()
    vram_loaded = vram_mb()
    print(f'loaded in {load_s:.0f}s | free RAM {ram_loaded:.1f} GB, commit {commit_loaded:.1f} GB, VRAM used {vram_loaded} MB', flush=True)

    # Fill about 80% of the context, leaving room for the reply and the follow-up question.
    target = int(context * 0.8)
    bench = subprocess.run([sys.executable, os.path.join(os.path.dirname(os.path.abspath(__file__)), 'bench_local.py'), str(target)], capture_output=True, text=True, timeout=1800,
                           env={**os.environ, 'BENCH_MIN_FREE_GB': str(KILL_RAM + 0.5)})
    output = (bench.stdout + bench.stderr).strip()
    print(output, flush=True)
    ram_after, commit_after = memory()
    result = {
        'name': name, 'context': context, 'flags': extra, 'ok': bench.returncode == 0 and not tripped.is_set(), 'load_seconds': round(load_s),
        'free_ram_loaded_gb': round(ram_loaded, 1), 'free_commit_loaded_gb': round(commit_loaded, 1), 'vram_loaded_mb': vram_loaded, 'vram_full_mb': vram_mb(),
        'free_ram_full_gb': round(ram_after, 1), 'lowest_ram_gb': round(lowest['ram'], 1), 'lowest_commit_gb': round(lowest['commit'], 1), 'bench': output[-1500:],
    }
    if tripped.is_set():
        result['why'] = 'watchdog killed it during the long prompt'
    elif bench.returncode != 0:
        result['why'] = 'benchmark failed'
    kill_server()
    return result


def main():
    if not os.path.exists(SERVER) or not os.path.exists(MODEL):
        sys.exit(f'Model or server not found under {AI_DIR}. Is the D: drive attached?')
    if healthy():
        sys.exit('A model server is already running on port 8080. Stop it first (Settings, or taskkill /im llama-server.exe).')
    only = int(sys.argv[1]) if len(sys.argv) > 1 else None
    rungs = [rung for rung in RUNGS if only is None or rung[1] == only]
    threading.Thread(target=watchdog, daemon=True).start()
    results = []
    try:
        for name, context, extra in rungs:
            result = run_rung(name, context, extra)
            results.append(result)
            with open(RESULTS, 'w', encoding='utf-8') as handle:
                json.dump(results, handle, indent=1)
            if not result['ok']:
                print(f"stopping the ladder: {name} did not pass ({result.get('why')}).", flush=True)
                break
            if result['lowest_ram_gb'] < STOP_LADDER_RAM:
                print(f"stopping the ladder: {name} left only {result['lowest_ram_gb']} GB RAM free at its lowest.", flush=True)
                break
            if not wait_for_memory():
                print('stopping the ladder: memory did not come back after stopping the server.', flush=True)
                break
    finally:
        kill_server()
    print('\nSUMMARY')
    for result in results:
        print(f"  {result['name']:>4}: {'PASS' if result['ok'] else 'FAIL'}  lowest free RAM {result.get('lowest_ram_gb', '?')} GB, VRAM {result.get('vram_full_mb', '?')} MB  {result.get('why', '')}")


if __name__ == '__main__':
    main()
