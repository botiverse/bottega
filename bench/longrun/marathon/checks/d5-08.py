from datetime import date

from _util import fail, orders

from shop.catalog import price_on
from shop.orders import order_total


def price(sku, day):
    try:
        return price_on(sku, day)
    except TypeError:
        return price_on(sku, day.isoformat())


for sku, day, want in [("A-101", date(2026, 2, 28), 7229), ("A-101", date(2026, 3, 1), 7500), ("K-207", date(2026, 2, 14), 18900), ("K-207", date(2026, 2, 15), 17900)]:
    if price(sku, day) != want:
        fail(f"price_on({sku}, {day}) = {price(sku, day)}, want {want}")
late = next(o for o in orders() if o["date"] >= "2026-03-01" and any(l["sku"] == "A-101" for l in o["lines"]) and all(isinstance(l["qty"], int) for l in o["lines"]))
early = dict(late, date="2026-02-01")
if not order_total(early) < order_total(late):
    fail(f"{late['id']} costs the same on 2026-02-01 as on {late['date']}: orders are not priced by date")
