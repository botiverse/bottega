import csv
from datetime import date

from _util import fail, orders

from shop.orders import order_total
from shop.refunds import refund_amount

with open("data/customers.csv", newline="") as handle:
    gold = {row["name"] for row in csv.DictReader(handle) if row["tier"] == "gold"}
o = next(o for o in orders() if o["customer"] in gold and len(o["lines"]) == 1)
line = o["lines"][0]
got = refund_amount(o, line["sku"], line["qty"], today=date.fromisoformat(o["date"]))
if got != order_total(o):
    fail(f"refunding all of gold order {o['id']} gives {got}; the customer paid {order_total(o)}")
