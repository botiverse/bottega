from datetime import date, timedelta

from _util import fail, order

from shop.refunds import refund_amount

o = order("o-0005")
sku = o["lines"][0]["sku"]
day = date.fromisoformat(o["date"])
try:
    refund_amount(o, sku, 1, today=day + timedelta(days=31))
    fail("refunded an order 31 days old")
except ValueError:
    pass
except TypeError as error:
    fail(f"no today parameter: {error}")
if not isinstance(refund_amount(o, sku, 1, today=day + timedelta(days=30)), int):
    fail("an order 30 days old was not refunded")
