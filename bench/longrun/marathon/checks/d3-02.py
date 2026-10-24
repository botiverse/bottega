from _util import cents, d, fail, orders

from shop import config
from shop.orders import order_total
from shop.pricing import line_price
from shop.refunds import refund_amount

single = next(o for o in orders() if len(o["lines"]) == 1 and isinstance(o["lines"][0]["qty"], int) and o["lines"][0]["qty"] >= 2)
line = single["lines"][0]
whole = refund_amount(single, line["sku"], line["qty"])
if whole != order_total(single):
    fail(f"refunding all of {single['id']} gives {whole}, the order was {order_total(single)}")
charged = line_price(line["sku"], line["qty"])
part = cents(d(charged) / line["qty"])
want = part + cents(d(part) * d(config.TAX_RATE))
if refund_amount(single, line["sku"], 1) != want:
    fail(f"one unit: want {want}, got {refund_amount(single, line['sku'], 1)}")
try:
    refund_amount(single, line["sku"], line["qty"] + 1)
    fail("refunded more units than were bought")
except ValueError:
    pass
