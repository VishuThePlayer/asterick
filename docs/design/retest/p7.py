"""P7 of docs/design/opus-pipeline-fixes.md, in one command, after Relay's daily reset:

    python docs/design/retest/p7.py

It never touches the live database or port 8790. It copies the bip lab's database, drafts the
lab's five stories again from their stored facts through the new plan and writer (run A), then
makes the R1 and R5 days again from the repos with the new facts feed (run B), each on its own
copy. Relay's Claude calls are checked before every story: it will not start with fewer than 39
left today and stops once the retest has spent 45. It ends with every text and its plan
(results.txt) and a blind sheet for the scorer (sheet.md, key in sheet-key.json) that mixes in
the six old anchor versions.

Options: --home <the Asterick checkout with data/ and target-wo/> (default C:\\coding\\asterick),
--prepare (make the copies, the config and the sheet of anchors, call no model), --skip-b.
"""
import argparse
import json
import random
import re
import sqlite3
import subprocess
import sys
import urllib.request
from datetime import datetime, timezone
from pathlib import Path

HERE = Path(__file__).resolve().parent
FIX = json.loads((HERE / "fixtures.json").read_text(encoding="utf-8"))


def now():
    return datetime.now(timezone.utc).strftime("%Y-%m-%d %H:%M:%S.%f000+00:00")


def relay_used():
    """Relay's Claude calls today, or None when Relay is not answering."""
    try:
        with urllib.request.urlopen(FIX["relay_usage"], timeout=5) as reply:
            return int(json.load(reply).get("claude_calls", 0))
    except (OSError, ValueError):
        return None


def copy_db(src, dst):
    dst.parent.mkdir(parents=True, exist_ok=True)
    for old in dst.parent.glob(dst.name + "*"):
        old.unlink()
    source = sqlite3.connect(f"file:{src}?mode=ro", uri=True)
    target = sqlite3.connect(dst)
    source.backup(target)
    source.close()
    target.close()


def make_config(lab_config, dst, db):
    text = lab_config.read_text(encoding="utf-8")
    for task, steps in FIX["routes"].items():
        line = f"{task} = {json.dumps(steps)}"
        text, found = re.subn(rf"(?m)^{task} = \[.*\]$", lambda _: line, text)
        if not found:
            text = text.replace("[routing]\n", f"[routing]\n{line}\n", 1)
    if "reply_claude_per_day" not in text:
        text = text.replace(
            "[providers.relay]\n",
            '[providers.relay]\nreply_claude_per_day = 25\ngemini_thinking = "high"\n',
            1,
        )
    text = re.sub(r'(?m)^database = .*$', lambda _: f"database = '{db}'", text)
    # The CLI never binds, but the file must not even name the live port.
    text = re.sub(r'(?m)^bind = .*$', 'bind = "127.0.0.1:8794"', text)
    if "8790" in text:
        sys.exit("the retest config names port 8790; refusing")
    dst.write_text(text, encoding="utf-8")


def clone_stories(db, stories):
    """New stories with the lab stories' own facts, so the old versions stay as they were."""
    conn = sqlite3.connect(db)
    made = {}
    with conn:
        for item in stories:
            old = item["story"]
            title = conn.execute("SELECT title FROM stories WHERE id = ?", (old,)).fetchone()[0]
            summary, source_title = conn.execute(
                "SELECT summary, title FROM news_items WHERE story_id = ?", (old,)
            ).fetchone()
            media, project, thinking = conn.execute(
                "SELECT media, project, thinking FROM made_stories WHERE story_id = ?", (old,)
            ).fetchone()
            at = now()
            story_id = conn.execute(
                "INSERT INTO stories (title, first_seen_at, processed_at, engine_note) VALUES (?, ?, ?, ?)",
                (title, at, at, "made: shiplog"),
            ).lastrowid
            key = f"retest:A:{item['name']}:{old}"
            conn.execute(
                "INSERT INTO news_items (story_id, source, url, title, summary) VALUES (?, 'shiplog', ?, ?, ?)",
                (story_id, f"made://{key}", source_title, summary),
            )
            conn.execute(
                "INSERT INTO made_stories (kind, key, story_id, not_before, source_post_id, media, created_at, project, thinking) "
                "VALUES ('shiplog', ?, ?, NULL, NULL, ?, ?, ?, ?)",
                (key, story_id, media, at, project, thinking),
            )
            made[item["name"]] = story_id
    conn.close()
    return made


def only_project(db, project):
    """Run B reads one project's repo, and the lab's own ship-log keys do not block the days."""
    conn = sqlite3.connect(db)
    with conn:
        conn.execute("UPDATE projects SET may_post = (name = ?)", (project,))
        conn.execute("UPDATE made_stories SET key = key || ':lab' WHERE key LIKE 'shiplog:%'")
    conn.close()


def run(home, out, args, log):
    exe = home / FIX["exe"]
    with open(out / log, "w", encoding="utf-8") as sink:
        done = subprocess.run([str(exe), "shiplog", *args], cwd=home, stdout=sink, stderr=subprocess.STDOUT)
    print(f"  {log}: exit {done.returncode}")


def versions(db, story_ids):
    conn = sqlite3.connect(f"file:{db}?mode=ro", uri=True)
    rows = []
    for name, story_id in story_ids.items():
        plan = conn.execute(
            "SELECT mode, intro, changed, why_care, number, picture FROM story_plans WHERE story_id = ?",
            (story_id,),
        ).fetchone()
        for row in conn.execute(
            "SELECT id, retry, round, format, score, verdict, text, reason, scores, why, angle, chosen_by "
            "FROM story_versions WHERE story_id = ? ORDER BY retry, round, slot",
            (story_id,),
        ):
            rows.append((name, story_id, plan, row))
    conn.close()
    return rows


def write_results(out, run_name, db, story_ids):
    with open(out / "results.txt", "a", encoding="utf-8") as sink:
        for name, story_id, plan, row in versions(db, story_ids):
            mode, context, about, tension, fact, picture = plan or ("",) * 6
            print(f"\n== run {run_name} {name} story {story_id} V{row[0]} retry{row[1]} round{row[2]} [{row[3]}]", file=sink)
            print(f"plan: mode={mode} | fact={fact} | tension={tension} | context={context} | about={about} | picture={picture}", file=sink)
            print(f"score={row[4]} verdict={row[5]} chosen={row[11]} angle={row[10]}", file=sink)
            print("TEXT: " + row[6].replace("\n", "\n      "), file=sink)
            print(f"REASON: {row[7]}\nSCORES: {row[8]}\nWHY: {row[9]}", file=sink)


def write_sheet(out, lab_db, runs):
    """Every new version and the six anchors, shuffled and lettered, with no marks or names."""
    items = []
    for run_name, db, story_ids in runs:
        for name, _, plan, row in versions(db, story_ids):
            items.append({"run": run_name, "story": name, "version": row[0], "text": row[6], "facts_story": plan is not None})
    conn = sqlite3.connect(f"file:{lab_db}?mode=ro", uri=True)
    for anchor in FIX["anchors"]:
        found = conn.execute("SELECT story_id, text FROM story_versions WHERE id = ?", (anchor,)).fetchone()
        if found:
            items.append({"run": "anchor", "story": found[0], "version": anchor, "text": found[1]})
    conn.close()
    random.Random(7).shuffle(items)
    key = {}
    with open(out / "sheet.md", "w", encoding="utf-8") as sink:
        print("# P7 blind sheet: score context, hook, truth, voice, human, worth (0-10)\n", file=sink)
        for index, item in enumerate(items):
            label = f"T{index + 1:02}"
            key[label] = {k: item[k] for k in ("run", "story", "version")}
            print(f"## {label}\n\n{item['text']}\n", file=sink)
    (out / "sheet-key.json").write_text(json.dumps(key, indent=1), encoding="utf-8")


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--home", default=r"C:\coding\asterick")
    parser.add_argument("--prepare", action="store_true")
    parser.add_argument("--skip-b", action="store_true")
    options = parser.parse_args()
    home = Path(options.home)
    out = home / FIX["out_dir"]
    out.mkdir(parents=True, exist_ok=True)
    (out / "results.txt").write_text("", encoding="utf-8")
    lab_db, lab_config = home / FIX["lab_db"], home / FIX["lab_config"]
    budget = FIX["budget"]
    if not (home / FIX["exe"]).exists():
        sys.exit(f"build the release first: {home / FIX['exe']}")

    start = relay_used()
    if not options.prepare:
        if start is None:
            sys.exit("Relay is not answering on 8799; start it first")
        left = FIX["relay_claude_cap"] - start
        if left < budget["needed"]:
            sys.exit(f"Relay has {left} Claude calls left today; the retest needs {budget['needed']}. Run it after the reset.")
        print(f"Relay: {start} Claude calls used today, {left} left")

    def spent():
        used = relay_used()
        return None if used is None or start is None else used - start

    def room(calls):
        so_far = spent()
        return so_far is not None and so_far + calls <= budget["hard_stop"]

    a_db, config = out / "retest-A.sqlite", out / "retest.toml"
    copy_db(lab_db, a_db)
    make_config(lab_config, config, a_db)
    a_stories = clone_stories(a_db, FIX["run_a"])
    print(f"run A stories: {a_stories}")
    runs = [("A", a_db, a_stories)]
    if options.prepare:
        write_sheet(out, lab_db, [])
        print(f"prepared in {out}; nothing was asked of a model")
        return

    first = True
    for name, story_id in a_stories.items():
        if not room(budget["per_story"] + (budget["moves"] if first else 0)):
            print(f"hard stop: the retest has spent {spent()} Relay calls; {name} is not drafted")
            break
        args = ["--db", str(a_db), "--config", str(config), "--story", str(story_id)]
        run(home, out, (["--moves"] if first else []) + args, f"runA-{name}.txt")
        first = False

    if not options.skip_b:
        b_db = out / "retest-B.sqlite"
        copy_db(a_db, b_db)
        only_project(b_db, FIX["run_b"]["project"])
        b_stories = {}
        for day in FIX["run_b"]["days"]:
            if not room(budget["per_story"]):
                print(f"hard stop: the retest has spent {spent()} Relay calls; run B {day['name']} is not made")
                break
            run(home, out, ["--db", str(b_db), "--config", str(config), "--date", day["date"]], f"runB-{day['name']}.txt")
            conn = sqlite3.connect(f"file:{b_db}?mode=ro", uri=True)
            found = conn.execute(
                "SELECT story_id FROM made_stories WHERE key = ? AND story_id IS NOT NULL", (f"shiplog:{day['date']}",)
            ).fetchone()
            conn.close()
            if found:
                b_stories[day["name"]] = found[0]
        runs.append(("B", b_db, b_stories))

    for run_name, db, story_ids in runs:
        write_results(out, run_name, db, story_ids)
    write_sheet(out, lab_db, runs)
    print(f"done: {spent()} Relay Claude calls spent; results in {out / 'results.txt'}, blind sheet in {out / 'sheet.md'}")


if __name__ == "__main__":
    main()
