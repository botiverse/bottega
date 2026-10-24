import csv
import os
import tempfile

from _util import cli, fail, order

from shop.orders import order_total
from shop.pricing import line_price

out = os.path.join(tempfile.mkdtemp(), "out.csv")
run = cli("export", out)
if run.returncode:
    fail(f"export: {run.stderr.strip()[-120:]}")
with open(out, newline="") as handle:
    rows = list(csv.reader(handle))
header = rows[0]
if "tax_cents" not in header or header.index("tax_cents") != header.index("total_cents") + 1:
    fail(f"header {header}")
row = next(r for r in rows if r[0] == "o-0001")
o = order("o-0001")
sub = sum(line_price(line["sku"], line["qty"]) for line in o["lines"])
if int(row[header.index("tax_cents")]) != order_total(o) - sub:
    fail("tax_cents is not the order's tax")
