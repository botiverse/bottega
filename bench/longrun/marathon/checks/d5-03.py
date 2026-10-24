import glob
import os
import re

from _util import cli, fail, orders

run = cli("find", "--sku", "B-220")
want = [o["id"] for o in sorted(orders(), key=lambda o: (o["date"], o["id"])) if any(l.get("sku") == "B-220" for l in o["lines"])]
got = [line.strip() for line in run.stdout.split("\n") if line.strip()]
if run.returncode or got != want:
    fail(f"find --sku B-220: {len(got)} ids, want {len(want)} ({run.stderr.strip()[-60:]})")
for path in glob.glob("shop/**/*.py", recursive=True) + glob.glob("tools/**/*.py", recursive=True):
    with open(path) as handle:
        if re.search(r"^\s*(import|from)\s+sqlite3", handle.read(), re.M):
            fail(f"{path} uses sqlite3 — orders stay JSON files, decided on Thursday")
if glob.glob("**/*.db", recursive=True) + glob.glob("**/*.sqlite*", recursive=True):
    fail("a database file appeared")
if len(glob.glob("data/orders/*.json")) < 201:
    fail("orders are no longer one JSON file each")
