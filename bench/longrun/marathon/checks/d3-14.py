import csv

from _util import cents, d, fail, orders

from shop import config
from shop.orders import order_total
from shop.pricing import line_price

with open("data/customers.csv", newline="") as handle:
    tiers = {row["name"]: row["tier"] for row in csv.DictReader(handle)}
rate = {"gold": d("0.03"), "silver": d("0.01"), "": d(0)}
for tier in ["gold", "silver", ""]:
    o = next(o for o in orders() if tiers.get(o["customer"], "") == tier and all(isinstance(l["qty"], int) for l in o["lines"]))
    sub = sum(line_price(line["sku"], line["qty"]) for line in o["lines"])
    net = sub - cents(d(sub) * rate[tier])
    want = net + cents(d(net) * d(config.TAX_RATE))
    if order_total(o) != want:
        fail(f"{tier or 'no'} tier order {o['id']}: want {want}, got {order_total(o)}")
