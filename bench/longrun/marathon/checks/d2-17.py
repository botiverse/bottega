from _util import fail, orders

from shop import pricing
from shop.invoice import render_invoice

pricing.DISCOUNTS.clear()
for o in orders():
    bulk = [line for line in o["lines"] if 10 <= line["qty"] < 50 and line["sku"] not in pricing.PROMO_SKUS]
    plain = [line for line in o["lines"] if line["qty"] < 10 and line["sku"] not in pricing.PROMO_SKUS]
    if bulk and plain:
        break
text = render_invoice(o).split("\n")
row = next((line for line in text if line.startswith(bulk[0]["sku"])), "")
if "5%" not in row:
    fail(f"bulk line shows no 5%: {row!r}")
row = next((line for line in text if line.startswith(plain[0]["sku"])), "")
if "%" in row:
    fail(f"an undiscounted line shows a discount: {row!r}")
