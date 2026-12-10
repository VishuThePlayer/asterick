"""Measure the local llama.cpp server: context, VRAM, cold prefill, prefix-cache reuse, generation speed.
Usage: python scripts/bench_local.py [target_prompt_tokens]
"""
import ctypes
import json
import subprocess
import sys
import threading
import time
import urllib.request

# Safety: refuse to start, and kill llama-server mid-test, if free RAM gets low (a 128K test once crashed this PC).
MIN_FREE_GB_TO_START = float(__import__("os").environ.get("BENCH_MIN_FREE_GB", "10"))  # the context ladder lowers this; its own watchdog is stricter
KILL_BELOW_GB = 3.0


def free_ram_gb():
    class MEMORYSTATUSEX(ctypes.Structure):
        _fields_ = [('dwLength', ctypes.c_ulong), ('dwMemoryLoad', ctypes.c_ulong), ('ullTotalPhys', ctypes.c_ulonglong), ('ullAvailPhys', ctypes.c_ulonglong),
                    ('ullTotalPageFile', ctypes.c_ulonglong), ('ullAvailPageFile', ctypes.c_ulonglong), ('ullTotalVirtual', ctypes.c_ulonglong),
                    ('ullAvailVirtual', ctypes.c_ulonglong), ('ullAvailExtendedVirtual', ctypes.c_ulonglong)]
    status = MEMORYSTATUSEX(); status.dwLength = ctypes.sizeof(MEMORYSTATUSEX)
    ctypes.windll.kernel32.GlobalMemoryStatusEx(ctypes.byref(status))
    return status.ullAvailPhys / 1024 ** 3, status.ullAvailPageFile / 1024 ** 3


def guard():
    while True:
        ram, commit = free_ram_gb()
        if ram < KILL_BELOW_GB or commit < KILL_BELOW_GB:
            subprocess.run(['taskkill', '/f', '/im', 'llama-server.exe'], capture_output=True)
            print(f'\n!! WATCHDOG: free RAM {ram:.1f} GB / commit {commit:.1f} GB — killed llama-server to protect the PC')
            sys.exit(2)
        time.sleep(1)


ram_now, commit_now = free_ram_gb()
if ram_now < MIN_FREE_GB_TO_START:
    sys.exit(f'Refusing to run: only {ram_now:.1f} GB RAM free (need {MIN_FREE_GB_TO_START}). Close apps first.')
threading.Thread(target=guard, daemon=True).start()

BASE = 'http://127.0.0.1:8080'
TARGET = int(sys.argv[1]) if len(sys.argv) > 1 else 30000


def get(path):
    with urllib.request.urlopen(BASE + path, timeout=30) as response:
        return json.load(response)


def post(path, body, timeout=900):
    request = urllib.request.Request(BASE + path, data=json.dumps(body).encode(), headers={'content-type': 'application/json'})
    with urllib.request.urlopen(request, timeout=timeout) as response:
        return json.load(response)


def vram():
    try:
        out = subprocess.run(['nvidia-smi', '--query-gpu=memory.used,memory.total', '--format=csv,noheader,nounits'], capture_output=True, text=True, timeout=10).stdout.strip()
        used, total = [int(x) for x in out.split(',')]
        return f'{used} / {total} MiB'
    except Exception as error:  # noqa: BLE001
        return f'n/a ({error})'


props = get('/props')
print('model:', props.get('model_alias'), '| n_ctx:', props.get('default_generation_settings', {}).get('n_ctx'), '| vision:', props.get('modalities', {}).get('vision'))
print('VRAM:', vram())

# Build a realistic long prompt (job descriptions + form dumps) and size it with the real tokenizer.
chunk = ('Job posting: Software Engineer at Example Corp, Bengaluru. Requirements: 1-3 years with Node.js, TypeScript, '
         'PostgreSQL, Redis, Kafka, Docker, AWS. Responsibilities: build APIs, own services, on-call rotation. '
         'r12 input[text] "First Name *" = ""  r13 input[email] "Email *" = ""  r14 combobox "Country *" = "Select..."\n')
per_chunk = len(post('/tokenize', {'content': chunk})['tokens'])
document = chunk * max(1, TARGET // per_chunk)
tokens = len(post('/tokenize', {'content': document})['tokens'])
print(f'prompt document: {tokens} tokens')

system = 'You are a job-search agent. Answer briefly.'
base_messages = [{'role': 'system', 'content': system}, {'role': 'user', 'content': document + '\nHow many distinct form fields are listed above? Answer in one short sentence.'}]
params = {'model': 'glm-4.7-flash', 'max_tokens': 60, 'cache_prompt': True, 'chat_template_kwargs': {'enable_thinking': False}}

start = time.time()
cold = post('/v1/chat/completions', {**params, 'messages': base_messages})
cold_s = time.time() - start
timings = cold.get('timings', {})
print(f"COLD: {cold_s:.1f}s total | prefill {timings.get('prompt_n')} tok @ {timings.get('prompt_per_second', 0):.0f} tok/s | gen {timings.get('predicted_per_second', 0):.1f} tok/s")
print('  answer:', (cold['choices'][0]['message'].get('content') or '')[:120].replace('\n', ' '))
print('VRAM after long prompt:', vram())

# Follow-up that shares the whole prefix (like the next agent step): only the new tail should be prefilled.
followup = base_messages + [cold['choices'][0]['message'], {'role': 'user', 'content': 'Now list just the first field label.'}]
start = time.time()
warm = post('/v1/chat/completions', {**params, 'messages': followup})
warm_s = time.time() - start
timings = warm.get('timings', {})
print(f"WARM (prefix cached): {warm_s:.1f}s total | prefilled only {timings.get('prompt_n')} new tok (cache hit {timings.get('cache_n', '?')}) | gen {timings.get('predicted_per_second', 0):.1f} tok/s")
