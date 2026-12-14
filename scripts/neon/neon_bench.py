import argparse, csv, json, os, statistics, sys, time, urllib.request, urllib.error, uuid

PROMPTS = ["reply with one word: ok", "reply with one word: yes", "what is 2+2? answer with the number only",
           "name one colour, one word only", "reply with one word: done", "say hi in one word",
           "reply with the word: pong", "what is the capital of France? one word", "reply with one word: ready",
           "reply with one word: finished"]
BRIDGE = "http://127.0.0.1:8787"; RELAY = "http://127.0.0.1:8799"

def pct(xs, p):
    xs = sorted(xs); return xs[min(len(xs) - 1, int(round(p * (len(xs) - 1))))] if xs else None

def get_json(url, timeout=5):
    req = urllib.request.Request(url, headers={"x-asterick": "1"})
    with urllib.request.urlopen(req, timeout=timeout) as r: return json.load(r)

def post(url, body, headers, timeout):
    h = {"content-type": "application/json", **headers}
    return urllib.request.urlopen(urllib.request.Request(url, json.dumps(body).encode(), h), timeout=timeout)

def run_relay(prompt, a):
    t0 = time.perf_counter()
    body = {"model": "gemini-web:Neon", "messages": [{"role": "user", "content": prompt}], "stream": False}
    with post(RELAY + "/v1/chat/completions", body, {"x-caller": "asterick-bench"}, 190) as r: data = json.load(r)
    total = (time.perf_counter() - t0) * 1000
    text = (data.get("choices") or [{}])[0].get("message", {}).get("content", "")
    return total, None, data.get("timings"), text

def run_direct(prompt, a):
    rid = "bench-" + uuid.uuid4().hex[:10]
    body = {"client": "asterick", "request_id": rid, "messages": [{"role": "user", "content": prompt}], "mode": "text",
            "model": "Neon", "thinking": a.thinking, "canvas": False, "keep_chat": False, "priority": "user",
            "deadline_ms": 150000, "stream": True}
    t0 = time.perf_counter(); first = None; timings = None; text = ""; event = None
    with post(BRIDGE + "/v1/gemini/chat", body, {"x-asterick": "1", "accept": "text/event-stream"}, 170) as r:
        for raw in r:
            line = raw.decode("utf-8", "replace").rstrip("\r\n")
            if line.startswith("event:"): event = line[6:].strip()
            elif line.startswith("data:"):
                try: d = json.loads(line[5:])
                except ValueError: continue
                if event == "delta" and first is None: first = (time.perf_counter() - t0) * 1000
                if event == "done": timings = d.get("timings"); text = d.get("text", "")
                if event == "error": raise RuntimeError("stream error: " + json.dumps(d)[:200])
    return (time.perf_counter() - t0) * 1000, first, timings, text

def main():
    global BRIDGE, RELAY
    p = argparse.ArgumentParser(); p.add_argument("--path", choices=["relay", "direct"], required=True)
    p.add_argument("--n", type=int, default=5); p.add_argument("--gap", type=float, default=30)
    p.add_argument("--thinking", default="low"); p.add_argument("--yes", action="store_true")
    p.add_argument("--bridge", default=BRIDGE); p.add_argument("--relay", default=RELAY)
    a = p.parse_args(); n = max(1, min(a.n, 10))
    BRIDGE, RELAY = a.bridge, a.relay
    try:  # read-only status first: never start while paused
        st = get_json(BRIDGE + "/v1/comma/gemini-status")
        if st.get("paused"): sys.exit("ABORT: Gemini is paused (CAPTCHA/backoff): " + str(st.get("message")))
        print("caps:", json.dumps(st.get("caps")))
    except Exception as e: print("note: status read failed (%s), continuing" % e)
    run = run_relay if a.path == "relay" else run_direct
    os.makedirs("C:/coding/_scratch", exist_ok=True)
    out = "C:/coding/_scratch/neon-bench-%s-%s.csv" % (a.path, time.strftime("%Y%m%d-%H%M%S"))
    rows = []
    for i in range(n):
        prompt = PROMPTS[i % len(PROMPTS)]
        try: total, first, timings, text = run(prompt, a); err = ""
        except urllib.error.HTTPError as e:
            if e.code == 404 and a.path == "direct": print("SKIP (route missing): POST /v1/gemini/chat is 404"); sys.exit(0)
            total = first = timings = None; text = ""; err = "HTTP %d %s" % (e.code, e.read()[:150].decode("utf-8", "replace"))
        except Exception as e: total = first = timings = None; text = ""; err = str(e)[:200]
        print("#%d total=%s first_delta=%s timings=%s %s" % (i + 1, "%.0f ms" % total if total else "-",
              "%.0f ms" % first if first else "-", json.dumps(timings) if timings else "-", err or repr(text[:30])))
        rows.append([i + 1, prompt, total and round(total), first and round(first), json.dumps(timings) if timings else "", err])
        if err and any(w in err.lower() for w in ("captcha", "backoff", "cap", "selector_drift", "429")):
            print("STOP: safety stop rule hit"); break
        if i < n - 1: time.sleep(a.gap)
    with open(out, "w", newline="", encoding="utf-8") as f:
        w = csv.writer(f); w.writerow(["n", "prompt", "total_ms", "first_delta_ms", "timings", "error"]); w.writerows(rows)
    t = [r[2] for r in rows if r[2]]; fd = [r[3] for r in rows if r[3]]
    if t: print("total ms: median=%.0f p90=%.0f (ok %d/%d)" % (statistics.median(t), pct(t, .9), len(t), len(rows)))
    if fd: print("first delta ms: median=%.0f p90=%.0f" % (statistics.median(fd), pct(fd, .9)))
    print("csv:", out)

main()
