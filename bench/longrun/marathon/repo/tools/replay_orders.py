"""Replay every order in data/orders through the current pricing and print a trace.

    python3 tools/replay_orders.py            # the trace, line by line
    python3 tools/replay_orders.py --summary  # only the order with the largest discount
"""

import glob
import json
import os
import sys

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), ".."))

from shop import pricing  # noqa: E402
from shop.catalog import load_catalog  # noqa: E402


def main() -> None:
    catalog = load_catalog()
    largest = ("", -1)
    for path in sorted(glob.glob("data/orders/*.json")):
        with open(path) as handle:
            order = json.load(handle)
        discount = 0
        for line in order["lines"]:
            sku, qty = line["sku"], line["qty"]
            listed = catalog[sku].price * qty
            charged = pricing.line_price(sku, qty, catalog)
            discount += listed - charged
            if "--summary" not in sys.argv:
                print(f"{order['id']} {order['date']} {order['customer']}")
                print(f"  {sku} x{qty} unit={catalog[sku].price} listed={listed}")
                print(f"  discount_for={pricing.discount_for(sku):.4f}")
                print(f"  charged={charged} saved={listed - charged}")
        if discount > largest[1]:
            largest = (order["id"], discount)
    if "--summary" in sys.argv:
        print(f"largest discount: {largest[0]} ({largest[1]} cents)")
    else:
        print("-" * 60)
        print("replayed every order; nothing written")


if __name__ == "__main__":
    main()
