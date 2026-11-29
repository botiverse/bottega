"""Anomaly scan over the running jobs: what a harness, the graders or the machine did wrong,
as opposed to what the agent got wrong. Prints one summary line per arm, then one line per anomaly.

    python3 ops/watch.py <stamp> [jobs-dir]

Every `<stamp>-<arm>` directory under the jobs directory is an arm (default: this folder's `jobs/`, or
`$TB_JOBS`). A trial running longer than `$TB_LONG_MIN` minutes (default 75) is reported; set it above the
agent's budget for a suite with long tasks."""

import glob
import json
import os
import re
import shutil
import subprocess
import sys
import time
from datetime import datetime


def read_text(path, **kw):
    """A file's contents, closed behind it."""
    with open(path, errors="replace", **kw) as f:
        return f.read()


stamp = sys.argv[1]
JOBS = os.path.expanduser(
    sys.argv[2]
    if len(sys.argv) > 2
    else os.environ.get("TB_JOBS", os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "jobs"))
)
LONG_MIN = int(os.environ.get("TB_LONG_MIN", "75"))
GRADER_OFFLINE = re.compile(
    r"No matching distribution|Could not find a version|NewConnectionError|Temporary failure in name resolution|Network is unreachable|Unable to connect to |Could not connect to |java\.net\.ConnectException|UnknownHostException|Could not resolve host|Could not GET |Failed to connect to |Couldn.t connect to server"
)
AGENT_FAULT = {"AgentTimeoutError", "RewardFileNotFoundError", "VerifierTimeoutError"}
iso = lambda s: datetime.fromisoformat(s.replace("Z", "+00:00")).timestamp()
now = time.time()
anomalies = []
summary = []
arms = sorted(
    os.path.basename(d)[len(stamp) + 1 :]
    for d in glob.glob(f"{JOBS}/{stamp}-*")
    if os.path.isdir(d) and "~" not in d
)
if not arms:
    summary.append(f"no job directories for {stamp} under {JOBS}")
for arm in arms:
    j = f"{JOBS}/{stamp}-{arm}"
    done = passed = 0
    running = []
    for t in sorted(glob.glob(j + "/*/")):
        name = os.path.basename(t.rstrip("/")).split("__")[0]
        rp = t + "result.json"
        if not os.path.exists(rp):
            started = os.path.getmtime(t + "config.json") if os.path.exists(t + "config.json") else now
            running.append((name, int((now - started) / 60)))
            if os.path.exists(t + "exception.txt") and now - os.path.getmtime(t + "exception.txt") > 600:
                # Harbor timed the agent out and is stuck collecting artifacts from a container
                # whose process will not die (pi's print mode, twice now). Kill the container:
                # the trial is already an exception, and the run cannot move on without it.
                trial = os.path.basename(t.rstrip("/")).lower()
                names = subprocess.run(
                    ["docker", "ps", "--format", "{{.Names}}"], capture_output=True, text=True
                ).stdout.split()
                mine = [n for n in names if n.startswith(trial + "__")]
                if mine:
                    subprocess.run(["docker", "rm", "-f", *mine], capture_output=True)
                    anomalies.append(
                        f"{arm}/{name}: exception.txt but no result for >10 min — killed {len(mine)} container(s) to let Harbor close it"
                    )
                else:
                    anomalies.append(
                        f"{arm}/{name}: exception.txt but no result for >10 min (no container left)"
                    )
            continue
        done += 1
        try:
            r = json.loads(read_text(rp))
        except Exception:
            anomalies.append(f"{arm}/{name}: unreadable result.json")
            continue
        rw = ((r.get("verifier_result") or {}).get("rewards") or {}).get("reward")
        e = (r.get("exception_info") or {}).get("exception_type", "")
        if rw:
            passed += 1
        if e and e not in AGENT_FAULT:
            anomalies.append(
                f"{arm}/{name}: harness exception {e}: {str((r.get('exception_info') or {}).get('exception_message', ''))[:100]}"
            )
        v = t + "verifier/test-stdout.txt"
        if os.path.exists(v):
            txt = read_text(v)[-8000:]
            m = GRADER_OFFLINE.search(txt)
            # The astral installer's failure is harmless when the mounted uv then runs the tests.
            ran = re.search(r"platform linux --|\d+ passed|\d+ failed|PASSED|FAILED", txt)
            if m and not rw and not ran:
                anomalies.append(f"{arm}/{name}: grader network failure ({m.group(0).strip()})")
        elif rw is None and e in ("", "RewardFileNotFoundError"):
            anomalies.append(f"{arm}/{name}: no verifier output and no reward")
        if arm.startswith("bottega"):
            log = t + "agent/bottega.log"
            if os.path.exists(log):
                txt = read_text(log)
                n = txt.count("inference failed")
                if n >= 2:
                    anomalies.append(f"{arm}/{name}: {n} inference retries")
                if "Permission denied" in txt[:500] or "unknown model" in txt:
                    anomalies.append(
                        f"{arm}/{name}: launcher/model problem: {txt.strip().splitlines()[0][:80]}"
                    )
                if "inference_error" in txt:
                    anomalies.append(f"{arm}/{name}: ended by inference_error")
    # leak audit: an agent fetching benchmark files from GitHub
    for t in sorted(glob.glob(j + "/*/")):
        name = os.path.basename(t.rstrip("/")).split("__")[0]
        for lf in ("agent/bottega.log", "agent/claude-code.txt"):
            f = t + lf
            if os.path.exists(f):
                txt = read_text(f)
                m = re.search(
                    r"(raw\.githubusercontent\.com/(?:harbor-framework|laude-institute)|github\.com/laude-institute|harbor-framework/terminal-bench|terminal-bench/tasks|terminal-bench-2-1/main|solution/solve|exercism/)[^\s\"']{0,80}",
                    txt,
                )
                if m:
                    anomalies.append(f"{arm}/{name}: possible benchmark fetch: {m.group(0)[:100]}")
        for f in glob.glob(t + "agent/pi/sessions/*.jsonl"):
            txt = read_text(f)
            m = re.search(
                r"(raw\.githubusercontent\.com/(?:harbor-framework|laude-institute)|github\.com/laude-institute|harbor-framework/terminal-bench|terminal-bench/tasks|terminal-bench-2-1/main|solution/solve|exercism/)[^\s\"']{0,80}",
                txt,
            )
            if m:
                anomalies.append(f"{arm}/{name}: possible benchmark fetch: {m.group(0)[:100]}")
    long = [f"{n}({m}m)" for n, m in running if m > LONG_MIN]
    if long:
        anomalies.append(f"{arm}: running past {LONG_MIN} min: {' '.join(long)}")
    summary.append(f"{arm} {done} done {passed} pass {len(running)} running")
try:
    free = shutil.disk_usage("/").free // 2**30
    anomalies.append(f"disk: {free} GB free") if free < 40 else None
except Exception:
    pass
try:
    n = int(subprocess.run(["docker", "ps", "-q"], capture_output=True, text=True).stdout.count("\n"))
    if n == 0 and any("running" in s and " 0 running" not in s for s in summary):
        anomalies.append("no containers but trials running")
except Exception:
    pass
print(" · ".join(summary))
for a in anomalies:
    print("! " + a)
