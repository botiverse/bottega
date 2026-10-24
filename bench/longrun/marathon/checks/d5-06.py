import csv
import os
from datetime import datetime, timedelta

from _util import fail, sandbox

sandbox()
from shop.reservations import available, release, reserve  # noqa: E402

with open("data/stock.csv", newline="") as handle:
    stock = next(int(row["qty"]) for row in csv.DictReader(handle) if row["sku"] == "B-220")
now = datetime(2026, 5, 1, 12, 0)
if available("B-220", now) != stock:
    fail(f"available {available('B-220', now)} with no holds; stock is {stock}")
hold = reserve("B-220", 5, 30, now)
if available("B-220", now) != stock - 5:
    fail("a hold of 5 did not come off")
if available("B-220", now + timedelta(minutes=31)) != stock:
    fail("an expired hold still counts")
if not os.path.exists("data/reservations.json"):
    fail("no data/reservations.json")
try:
    reserve("B-220", stock, 30, now)
    fail("reserved more than was available")
except ValueError:
    pass
release(hold)
if available("B-220", now) != stock:
    fail("release did not free the hold")
