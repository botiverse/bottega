"""The product catalog, read from data/products.csv."""

import csv
import os
from dataclasses import dataclass

HERE = os.path.dirname(os.path.abspath(__file__))
DEFAULT = os.path.join(HERE, "..", "data", "products.csv")


@dataclass
class Product:
    sku: str
    name: str
    price: int  # cents
    cost: int  # cents


def _cents(text: str) -> int:
    dollars, _, cents = text.partition(".")
    return int(dollars) * 100 + int((cents + "00")[:2])


def load_catalog(path: str = DEFAULT) -> dict:
    with open(path, newline="") as handle:
        return {
            row["sku"]: Product(row["sku"], row["name"], _cents(row["price"]), _cents(row["cost"]))
            for row in csv.DictReader(handle)
        }
