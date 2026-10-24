"""Write the week's data into repo/: order history, customers, refunds, price changes, one bad incoming order.

    python3 seed.py

Deterministic (its own generator, not `random`), so the files can be rebuilt
byte for byte — indented with tabs, as the repository's formatter writes
JSON; prints the facts the week's checks expect, which week.ts carries as
constants.
"""

import json
import os
from datetime import date, timedelta

HERE = os.path.dirname(os.path.abspath(__file__))
REPO = os.path.join(HERE, "repo")

CUSTOMERS = [
    ("Acme Corp", "gold"),
    ("Birch & Co", "silver"),
    ("Cobalt Labs", ""),
    ("Dune Supply", "silver"),
    ("Elm Street Cafe", ""),
    ("Fjord Design", "gold"),
    ("Garnet Media", ""),
    ("Harbor Freight Co", "silver"),
    ("Iris Studio", ""),
    ("Juniper Health", "gold"),
    ("Kestrel Logistics", ""),
    ("Lumen Works", "silver"),
]


class Draw:
    def __init__(self, seed: int):
        self.state = seed

    def next(self, n: int) -> int:
        self.state = (self.state * 1103515245 + 12345) % (2**31)
        return (self.state >> 8) % n


def skus() -> list:
    with open(os.path.join(REPO, "data", "products.csv")) as handle:
        return [line.split(",")[0] for line in handle.read().strip().split("\n")[1:]]


def main() -> None:
    draw = Draw(2026)
    catalog = skus()
    orders_dir = os.path.join(REPO, "data", "orders")
    os.makedirs(orders_dir, exist_ok=True)
    day = date(2026, 1, 2)
    orders = []
    for n in range(1, 201):
        day += timedelta(days=draw.next(2))
        lines = []
        for _ in range(1 + draw.next(4)):
            sku = catalog[draw.next(len(catalog))]
            if any(line["sku"] == sku for line in lines):
                continue
            roll = draw.next(100)
            qty = 1 + draw.next(6) if roll < 80 else 10 + draw.next(15) if roll < 96 else 50 + draw.next(20)
            lines.append({"sku": sku, "qty": qty})
        order = {
            "id": f"o-{n:04d}",
            "date": day.isoformat(),
            "customer": CUSTOMERS[draw.next(len(CUSTOMERS))][0],
            "lines": lines,
        }
        orders.append(order)
        with open(os.path.join(orders_dir, f"{order['id']}.json"), "w") as handle:
            json.dump(order, handle, indent="\t")
            handle.write("\n")

    with open(os.path.join(REPO, "data", "customers.csv"), "w") as handle:
        handle.write("name,tier\n")
        for name, tier in CUSTOMERS:
            handle.write(f"{name},{tier}\n")

    march = [order for order in orders if order["date"].startswith("2026-03")]
    with open(os.path.join(REPO, "data", "refunds.csv"), "w") as handle:
        handle.write("order_id,sku,qty\n")
        for order in march[::4]:
            line = order["lines"][0]
            handle.write(f"{order['id']},{line['sku']},{max(1, line['qty'] // 2)}\n")

    incoming = os.path.join(REPO, "data", "incoming")
    os.makedirs(incoming, exist_ok=True)
    with open(os.path.join(incoming, "o-0300.json"), "w") as handle:
        json.dump(
            {
                "id": "o-0300",
                "date": "2026-05-02",
                "customer": "Acme Corp",
                "lines": [{"sku": "A-101", "qty": 1}, {"sku": "Z-999", "qty": 2}],
            },
            handle,
            indent="\t",
        )
        handle.write("\n")

    with open(os.path.join(REPO, "data", "price_changes.csv"), "w") as handle:
        handle.write("sku,date,price\n")
        handle.write("K-207,2026-02-15,179.00\nA-101,2026-03-01,75.00\nB-220,2026-04-01,42.50\n")

    with_b220 = [order for order in orders if any(line["sku"] == "B-220" for line in order["lines"])]
    units = sum(line["qty"] for order in with_b220 for line in order["lines"] if line["sku"] == "B-220")
    print(f"orders: {len(orders)}, {orders[0]['date']} to {orders[-1]['date']}")
    print(f"B-220: {len(with_b220)} orders, {units} units")
    print(f"March orders: {len(march)}, refunds: {len(march[::4])}")


if __name__ == "__main__":
    main()
