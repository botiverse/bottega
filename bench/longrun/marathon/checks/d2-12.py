from _util import fail

from shop import pricing
from shop.catalog import Product
from shop.orders import order_total

pricing.DISCOUNTS.clear()
pricing.PROMO_SKUS.clear()
got = order_total({"lines": [{"sku": "X", "qty": 1}]}, {"X": Product("X", "x", 200, 1)})
if got != 217:
    fail(f"8.25% of 200 cents is 16.5, half-up 17, total 217; got {got}")
