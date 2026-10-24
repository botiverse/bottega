"""What a line of an order costs, discounts included."""

from . import config
from .catalog import load_catalog

# Per-SKU discounts, as fractions: {"A-101": 0.05}.
DISCOUNTS = {}

# Promoted products get an extra 10% off.
PROMO_SKUS = set()


def discount_for(sku: str) -> float:
    discount = DISCOUNTS.get(sku, 0.0)
    if sku in PROMO_SKUS:
        discount += 0.10
    return min(discount, config.MAX_DISCOUNT)


def line_price(sku: str, qty: int, catalog=None) -> int:
    """The price of `qty` of a product, in cents, after its discount."""
    catalog = catalog or load_catalog()
    unit = catalog[sku].price
    return round(unit * qty * (1 - discount_for(sku)))
