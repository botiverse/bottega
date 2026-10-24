import csv
import os
import tempfile

from _util import cli, fail, orders, priced

from shop.orders import order_total

out = os.path.join(tempfile.mkdtemp(), "out.csv")
run = cli("export", out, "--since", "2026-04-01")
if run.returncode:
    fail(f"export --since: {run.stderr.strip()[-120:]}")
with open(out, newline="") as handle:
    rows = list(csv.reader(handle))[1:]
want = {o["id"] for o in priced(order_total, orders()) if o["date"] >= "2026-04-01"}
if {row[0] for row in rows} != want:
    fail(f"{len(rows)} rows, want {len(want)}")
