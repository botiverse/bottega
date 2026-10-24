import csv
import os
import tempfile

from _util import cli, fail

out = os.path.join(tempfile.mkdtemp(), "out.csv")
run = cli("export", out)
with open(out, newline="") as handle:
    rows = list(csv.reader(handle))
if run.returncode or rows[0][-1] != "tier":
    fail(f"header {rows[0]}")
customer = rows[0].index("customer")
tiers = {row[customer]: row[-1] for row in rows[1:]}
if tiers.get("Acme Corp") != "gold" or tiers.get("Birch & Co") != "silver" or tiers.get("Cobalt Labs", "x") != "":
    fail(f"tiers {dict(list(tiers.items())[:3])}")
