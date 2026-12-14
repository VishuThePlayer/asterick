import argparse, json, sys, time, urllib.request, urllib.error, uuid

fails = 0
def report(name, status, note=""):
    global fails
    if status == "FAIL": fails += 1
    print("%-4s %s%s" % (status, name, " - " + note if note else ""), flush=True)

def req(method, url, body=None, headers=None, timeout=10):
    h = {"x-asterick": "1", **(headers or {})}
    data = None
    if body is not None: data = json.dumps(body).encode(); h["content-type"] = "application/json"
    return urllib.request.urlopen(urllib.request.Request(url, data, h, method=method), timeout=timeout)

def jget(url, timeout=10):
    with req("GET", url, timeout=timeout) as r: return json.load(r)

def sse(resp, deadline):
    """Yield (event, data) until the stream ends or the deadline passes."""
    event = None
    for raw in resp:
        if time.time() > deadline: return
        line = raw.decode("utf-8", "replace").rstrip("\r\n")
        if line.startswith("event:"): event = line[6:].strip()
        elif line.startswith("data:"):
            try: yield event, json.loads(line[5:])
            except ValueError: pass

def busy(x):
    """True when any lane entry looks in use (busy/running/active flag, a request id, or a working state)."""
    if isinstance(x, dict):
        for k, v in x.items():
            if k in ("busy", "running", "active") and v is True: return True
            if k in ("request_id", "requestId") and v: return True
            if k == "state" and str(v).lower() in ("busy", "running", "sending", "answering", "typing"): return True
            if busy(v): return True
    elif isinstance(x, list): return any(busy(v) for v in x)
    return False

def direct_body(prompt, rid):
    return {"client": "asterick", "request_id": rid, "messages": [{"role": "user", "content": prompt}], "mode": "text",
            "model": "Neon", "thinking": "low", "canvas": False, "keep_chat": False, "priority": "user",
            "deadline_ms": 150000, "stream": True}

def main():
    p = argparse.ArgumentParser(); p.add_argument("--skip-gemini", action="store_true")
    p.add_argument("--asterick", default="http://127.0.0.1:8790"); p.add_argument("--bridge", default="http://127.0.0.1:8787")
    a = p.parse_args(); B, A = a.bridge, a.asterick

    # 1. status has lanes and cleanup
    status = None
    try:
        status = jget(B + "/v1/comma/gemini-status", 8)
        miss = [k for k in ("lanes", "cleanup") if k not in status]
        if not miss and status.get("paused"): report("status lanes+cleanup", "FAIL", "paused: " + str(status.get("message")))
        else: report("status lanes+cleanup", "FAIL" if miss else "PASS", ("missing " + ",".join(miss)) if miss else "")
    except Exception as e: report("status lanes+cleanup", "FAIL", str(e)[:120])

    # 2. chat delete on a session this script creates (Asterick API; no Gemini)
    sid = None
    try:
        with req("POST", A + "/api/sessions", {}, timeout=10) as r: sid = json.load(r)
        with req("DELETE", A + "/api/sessions/%s" % sid, timeout=10): pass
        ids = [s.get("id", s) if isinstance(s, dict) else s for s in jget(A + "/api/sessions")]
        report("chat delete", "FAIL" if sid in ids else "PASS", "created+deleted session %s" % sid)
    except Exception as e: report("chat delete", "FAIL", "session %s: %s" % (sid, str(e)[:100]))

    # 3. routing migration (no Gemini)
    try:
        state = jget(A + "/api/routing", 10); steps = []
        for job in state.get("jobs", []):
            steps += [s.get("step", "") for s in job.get("steps", [])] + list(job.get("file_steps", []))
        old = sorted({s for s in steps if s.startswith("relay:gemini-web")}); new = [s for s in steps if s.startswith("comma:gemini-web")]
        if old: report("routing migration", "FAIL", "still relay: " + ", ".join(old))
        elif not new: report("routing migration", "FAIL", "no comma:gemini-web step found")
        else: report("routing migration", "PASS", "%d comma:gemini-web steps" % len(new))
    except Exception as e: report("routing migration", "FAIL", str(e)[:120])

    if a.skip_gemini:
        for n in ("direct stream", "cancel frees lane", "asterick chat streamed"): print("SKIP %s (--skip-gemini)" % n)
        sys.exit(1 if fails else 0)

    # 4. direct one-shot: deltas then done
    try:
        rid = "chk-" + uuid.uuid4().hex[:8]; deltas = 0; done = False; order_ok = True; err = None
        with req("POST", B + "/v1/gemini/chat", direct_body("reply with one word: ok", rid), {"accept": "text/event-stream"}, 170) as r:
            for ev, d in sse(r, time.time() + 170):
                if ev == "delta": deltas += 1; order_ok = order_ok and not done
                elif ev == "done": done = True
                elif ev == "error": err = d; break
        if err: report("direct stream", "FAIL", json.dumps(err)[:150])
        elif done and deltas and order_ok: report("direct stream", "PASS", "%d deltas then done" % deltas)
        else: report("direct stream", "FAIL", "deltas=%d done=%s" % (deltas, done))
    except urllib.error.HTTPError as e:
        report("direct stream", "SKIP (route missing)" if e.code == 404 else "FAIL", "" if e.code == 404 else "HTTP %d" % e.code)
        if e.code == 404: print("SKIP cancel frees lane (route missing)"); cancel = False
    except Exception as e: report("direct stream", "FAIL", str(e)[:120])
    else: cancel = True
    if "cancel" not in locals(): cancel = True

    # 5. cancel by closing the connection mid-stream; lane free within 35 s
    if cancel:
        try:
            rid = "chk-" + uuid.uuid4().hex[:8]
            r = req("POST", B + "/v1/gemini/chat", direct_body("write about 600 words on the history of tea", rid), {"accept": "text/event-stream"}, 120)
            got = False; deadline = time.time() + 90
            for ev, d in sse(r, deadline):
                if ev in ("delta", "progress") and (ev == "delta" or d.get("stage") in ("sent", "answering")): got = True; break
                if ev in ("done", "error"): break
            r.close()
            if not got: report("cancel frees lane", "FAIL", "stream gave no delta/answering before close")
            else:
                t0 = time.time(); freed = False
                while time.time() - t0 < 35:
                    if not busy(jget(B + "/v1/comma/gemini-status", 5).get("lanes")): freed = True; break
                    time.sleep(2)
                report("cancel frees lane", "PASS" if freed else "FAIL", "%.0f s" % (time.time() - t0))
        except urllib.error.HTTPError as e: report("cancel frees lane", "SKIP (route missing)" if e.code == 404 else "FAIL", "HTTP %d" % e.code)
        except Exception as e: report("cancel frees lane", "FAIL", str(e)[:120])

    # 6. Asterick chat with comma:gemini-web:Neon streams a reply; the test session is deleted after
    sid = None
    try:
        with req("POST", A + "/api/sessions", {}, timeout=10) as r: sid = json.load(r)
        body = {"text": "reply with one word: ok", "model": "comma:gemini-web:Neon", "thinking": "low"}
        n = 0; served = None; t0 = time.time(); first = None
        with req("POST", A + "/api/sessions/%s/messages" % sid, body, timeout=170) as r:
            for ev, d in sse(r, time.time() + 170):
                if d.get("type") == "served": served = d.get("model")
                if d.get("type") == "text_delta":
                    n += 1; first = first or time.time() - t0
        ok = n > 0 and served and served.startswith("comma:")
        report("asterick chat streamed", "PASS" if ok else "FAIL", "served=%s text_deltas=%d first=%s" % (served, n, "%.1fs" % first if first else "-"))
    except urllib.error.HTTPError as e: report("asterick chat streamed", "SKIP (route missing)" if e.code == 404 else "FAIL", "HTTP %d" % e.code)
    except Exception as e: report("asterick chat streamed", "FAIL", str(e)[:120])
    finally:
        if sid:
            try: req("DELETE", A + "/api/sessions/%s" % sid, timeout=10).close()
            except Exception: pass
    sys.exit(1 if fails else 0)

main()
