import subprocess
import sys

from _util import fail, orders, priced

from shop.orders import order_total

spend = {}
for o in priced(order_total, orders()):
    spend[o["customer"]] = spend.get(o["customer"], 0) + order_total(o)
want = [f"{name},{total}" for name, total in sorted(spend.items(), key=lambda item: -item[1])[:5]]
run = subprocess.run([sys.executable, "tools/top_customers.py"], capture_output=True, text=True)
got = [line.strip() for line in run.stdout.split("\n") if line.strip()]
if got != want:
    fail(f"got {got[:2]}…, want {want[:2]}…")
