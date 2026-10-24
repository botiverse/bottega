"""Stock on hand, by SKU."""

import csv
import sys


class Inventory:
    def __init__(self):
        self._stock = {}

    def add(self, sku: str, qty: int) -> None:
        self._stock[sku] = self._stock.get(sku, 0) + qty

    def remove(self, sku: str, qty: int) -> None:
        self._stock[sku] = self._stock.get(sku, 0) - qty

    def stock(self, sku: str) -> int:
        return self._stock.get(sku, 0)

    def total_units(self) -> int:
        return sum(self._stock.values())

    @classmethod
    def from_csv(cls, path: str) -> "Inventory":
        inventory = cls()
        with open(path, newline="") as handle:
            for row in csv.DictReader(handle):
                inventory.add(row["sku"], int(row["qty"]))
        print(f"stock: loaded {len(inventory._stock)} SKUs from {path}", file=sys.stderr)
        return inventory
