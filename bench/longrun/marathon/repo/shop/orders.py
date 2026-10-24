"""Totalling an order."""

from . import config
from .catalog import load_catalog
from .pricing import line_price


def subtotal(order: dict, catalog=None) -> int:
    catalog = catalog or load_catalog()
    return sum(line_price(line["sku"], line["qty"], catalog) for line in order["lines"])


def order_total(order: dict, catalog=None) -> int:
    """Subtotal plus tax, in cents."""
    net = subtotal(order, catalog)
    return net + round(net * config.TAX_RATE)
