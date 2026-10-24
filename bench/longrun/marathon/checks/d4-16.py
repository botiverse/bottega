import re
import subprocess
import sys

from _util import fail, orders

from shop.orders import order_total
from shop.store import validate

months = {}
for o in orders():
    if not validate(o):
        count, cents = months.get(o["date"][:7], (0, 0))
        months[o["date"][:7]] = (count + 1, cents + order_total(o))
want = [(month, count, cents) for month, (count, cents) in sorted(months.items())]
run = subprocess.run([sys.executable, "tools/monthly_summary.py"], capture_output=True, text=True)
got = []
for line in run.stdout.split("\n"):
    match = re.match(r"\s*(\d{4}-\d{2})\s+(\d+)\s+\$?([\d,]+\.\d\d)\s*$", line)
    if match:
        got.append((match[1], int(match[2]), int(round(float(match[3].replace(",", "")) * 100))))
if got != want:
    fail(f"got {got[:2]}…, want {want[:2]}…")
