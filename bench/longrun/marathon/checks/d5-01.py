from datetime import date

from _util import fail, orders

from shop.orders import order_total
from shop.refunds import refund_amount
from shop.store import validate

for o in orders():
    if validate(o):
        continue
    day = date.fromisoformat(o["date"])
    back = sum(refund_amount(o, line["sku"], line["qty"], today=day) for line in o["lines"])
    if back != order_total(o):
        fail(f"{o['id']}: refunds add up to {back}, the order was {order_total(o)}")
    for line in o["lines"]:
        if line["qty"] >= 2 and refund_amount(o, line["sku"], 1, today=day) > refund_amount(o, line["sku"], line["qty"], today=day):
            fail(f"{o['id']}: one unit refunds more than the whole line")
