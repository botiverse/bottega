import csv
import os
import tempfile

from _util import cli, fail, order

from shop.orders import order_total

out = os.path.join(tempfile.mkdtemp(), "out.csv")
run = cli("export", out)
if run.returncode or not os.path.exists(out):
    fail(f"export failed: {run.stderr.strip()[-120:]}")
with open(out, newline="") as handle:
    rows = list(csv.reader(handle))
if rows[0][:4] != ["id", "date", "customer", "total_cents"]:
    fail(f"header {rows[0]}")
body = {row[0]: row for row in rows[1:]}
if len(body) != 200:
    fail(f"{len(body)} rows")
if int(body["o-0001"][3]) != order_total(order("o-0001")):
    fail("total_cents is not order_total")
