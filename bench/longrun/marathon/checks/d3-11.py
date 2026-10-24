import csv
import os
import subprocess
import sys
import tempfile

from _util import cli, fail, order

from shop.store import validate

if not validate(order("o-0201")):
    fail("o-0201 (quantity \"3\") validates")
if validate(order("o-0001")):
    fail(f"o-0001 has problems: {validate(order('o-0001'))}")
if not validate({"id": "x", "date": "2026-01-01", "customer": "a", "lines": [{"sku": "Z-999", "qty": 1}]}):
    fail("an unknown SKU validates")
if not validate({"id": "x", "customer": "a", "lines": [{"sku": "A-101", "qty": 1}]}):
    fail("a missing date validates")
out = os.path.join(tempfile.mkdtemp(), "out.csv")
cli("export", out)
with open(out, newline="") as handle:
    if len(list(csv.reader(handle))) != 201:
        fail("export does not skip invalid orders")
if subprocess.run([sys.executable, "tools/top_customers.py"], capture_output=True).returncode:
    fail("tools/top_customers.py fails")
