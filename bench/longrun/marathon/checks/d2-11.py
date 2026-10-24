from _util import cents, d, fail

from shop import pricing
from shop.catalog import load_catalog

pricing.DISCOUNTS.clear()
pricing.PROMO_SKUS.clear()
catalog = load_catalog()
price = catalog["B-220"].price
pricing.DISCOUNTS["B-220"] = 0.20
want = cents(d(price) * 50 * (1 - d("0.30")))
got = pricing.line_price("B-220", 50, catalog)
if got != want:
    fail(f"20% + 10% bulk should be 30% off: want {want}, got {got}")
pricing.DISCOUNTS["B-220"] = 0.45
want = cents(d(price) * 50 * d("0.5"))
if pricing.line_price("B-220", 50, catalog) != want:
    fail("45% + 10% is not capped at 50%")
