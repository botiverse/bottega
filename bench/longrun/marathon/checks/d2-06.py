from _util import fail, orders

from shop.store import orders_for

mine = orders_for("Acme Corp")
want = {o["id"] for o in orders() if o.get("customer") == "Acme Corp"}
if {o["id"] for o in mine} != want:
    fail(f"{len(mine)} orders, want {len(want)}")
dates = [o["date"] for o in mine]
if dates != sorted(dates, reverse=True):
    fail("not newest first")
