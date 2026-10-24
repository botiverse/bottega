from _util import fail, orders

from shop.orders import order_total
from shop.store import monthly_totals, validate

want = {}
for o in orders():
    if not validate(o):
        want[o["date"][:7]] = want.get(o["date"][:7], 0) + order_total(o)
got = monthly_totals()
if got != want:
    fail(f"got {got}, want {want}")
