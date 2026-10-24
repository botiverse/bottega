from _util import fail

from shop import pricing
from shop.catalog import Product

pricing.DISCOUNTS.clear()
pricing.PROMO_SKUS.clear()
catalog = {"X": Product("X", "x", 201, 1), "Y": Product("Y", "y", 7229, 1)}
pricing.DISCOUNTS["X"] = 0.5
got = pricing.line_price("X", 1, catalog)
if got != 101:
    fail(f"201 cents at 50% off is 100.5, half-up 101; line_price gave {got}")
if pricing.line_price("Y", 2, catalog) != 14458:
    fail("an undiscounted line changed")
