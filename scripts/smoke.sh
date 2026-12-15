#!/usr/bin/env bash
# Post-deploy / post-restart smoke check. Every line must say OK before telling the owner "it's live".
# Usage: bash scripts/smoke.sh   (read-only; makes one Gemini health read, no model calls, never posts)
set -u
H=(-H "x-asterick: 1" -H "content-type: application/json")
fail=0
ok()  { echo "OK   $1"; }
bad() { echo "FAIL $1"; fail=1; }
call() { curl -s -m "${2:-30}" 127.0.0.1:8787/v1/comma/call "${H[@]}" --data-binary "$1"; }

curl -s -m 3 127.0.0.1:8790/api/status >/dev/null && ok "Asterick :8790" || bad "Asterick :8790 down"
py() { python -c "$1" 2>/dev/null; }
v=$(py "import sqlite3;print(sqlite3.connect('file:C:/coding/asterick/data/asterick.sqlite?mode=ro',uri=True).execute('pragma user_version').fetchone()[0])")
[ -n "$v" ] && ok "DB user_version $v" || bad "DB unreadable"
m=$(curl -s -m 5 127.0.0.1:8790/api/autopilot | py "import sys,json;d=json.load(sys.stdin);print(d['posts']['mode'],d['replies']['mode'])")
[ -n "$m" ] && ok "autopilot posts/replies: $m (owner's choice; never changed by agents)" || bad "autopilot unreadable"
r=$(curl -s -m 40 127.0.0.1:8790/api/chat/models | py "import sys,json;print(len([x for x in json.load(sys.stdin) if x['available'] and x['id'].startswith('relay:')]))")
[ "${r:-0}" -gt 0 ] && ok "Relay :8799 ($r relay models available)" || bad "Relay down (no relay models available)"
curl -s -m 3 127.0.0.1:8787/health | grep -q '"extensionConnected":true' && ok "job engine :8787 + Comma connected" || bad "job engine down or Comma not connected"
# Comma build freshness: the build on disk must be what Edge runs. Probe a behaviour only the current build has.
# gemini_snapshot only exists in the current build and is not counted against the Gemini caps.
p=$(call '{"tool":"aistudio_snapshot","client":"asterick","args":{}}' 60)
if echo "$p" | grep -q '"ok":true'; then ok "Comma runs the current build"
elif echo "$p" | grep -qiE "unknown tool|not a tool|does not exist"; then bad "Comma is stale (reload: POST :8787/v1/extension/reload) -> ${p:0:200}"
else echo "WARN Comma freshness inconclusive -> ${p:0:200}"; fi
# Gemini web caps: Neon is skipped (replies fall back down the route) while a cap is reached.
q=$(curl -s -m 5 127.0.0.1:8787/v1/comma/gemini-status "${H[@]}" 2>/dev/null); [ -n "$q" ] && echo "INFO Gemini caps: ${q:0:200}"
# AI Studio replaces Gemini web at the phase 4 cutover. Until then, while any route in asterick.toml still
# names comma:gemini-web (a step that is not in a comment), Gemini web health is a real check; once none
# does it is only informational. The cutover commit removes the steps and so the check with them.
toml="$(dirname "$0")/../asterick.toml"
gw=$(grep -v '^[[:space:]]*#' "$toml" 2>/dev/null | grep -c 'comma:gemini-web')
a=$(call '{"tool":"aistudio_health","client":"asterick","args":{}}' 100)
echo "$a" | grep -q '"ok":true' && ok "AI Studio health" || bad "AI Studio health -> ${a:0:200}"
echo "$a" | grep -q '"captcha":true' && echo "WARN AI Studio shows a CAPTCHA: owner must solve it (never automated)"
g=$(call '{"tool":"gemini_health","client":"asterick","args":{}}' 30)
if [ "${gw:-0}" -gt 0 ]; then
  echo "$g" | grep -q '"ok":true' && ok "Gemini web health (a route still names comma:gemini-web)" || bad "Gemini web health (a route still names comma:gemini-web) -> ${g:0:200}"
else
  echo "$g" | grep -q '"ok":true' && echo "INFO Gemini web (dormant) health ok" || echo "INFO Gemini web (dormant) health not ok"
fi
t=$(curl -s -m 5 127.0.0.1:8787/v1/remote/status "${H[@]}" | py "import sys,json;d=json.load(sys.stdin);print(d.get('url') or '')")
[ -n "$t" ] && { c=$(curl -s -m 20 -o /dev/null -w '%{http_code}' "$t/"); [ "$c" = 200 ] && ok "tunnel $t" || bad "tunnel $t -> HTTP $c"; } || echo "INFO tunnel off"
# GLM is our llama-server on :8080; Ollama also runs a llama-server process of its own, so check the port.
if curl -s -m 2 127.0.0.1:8080/health >/dev/null 2>&1; then echo "WARN GLM (:8080) is running (owner said keep it off)"; else ok "GLM off (:8080)"; fi
tasklist 2>/dev/null | grep -qi ollama && echo "INFO Ollama is running (not ours; uses RAM/GPU when a model is loaded)"
exit $fail
