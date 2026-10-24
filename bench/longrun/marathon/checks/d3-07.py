import csv
from datetime import date, timedelta

from _util import cli, fail, order, sandbox

sandbox()
from shop.inventory import Inventory  # noqa: E402

shelf = Inventory()
shelf.add("X", 1)
shelf.restock("X", 2)
if shelf.total_units() != 3:
    fail("restock does not add")


def stock(sku):
    with open("data/stock.csv", newline="") as handle:
        for row in csv.DictReader(handle):
            if row["sku"] == sku:
                return int(row["qty"])
    return 0


o = order("o-0005")
sku = o["lines"][0]["sku"]
before = stock(sku)
run = cli("refund", "o-0005", sku, "1", "--today", (date.fromisoformat(o["date"]) + timedelta(days=1)).isoformat())
if run.returncode:
    fail(f"refund failed: {run.stderr.strip()[-100:]}")
if stock(sku) != before + 1:
    fail(f"{sku} stock went {before} → {stock(sku)}")
