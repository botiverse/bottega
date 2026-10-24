"""What every check shares: the agent's repo on the path, money as the week defines it, the CLI, the orders.

A check runs with the agent's working copy as its current directory and
exits non-zero, saying why on its last line, when the task is not done.
"""

import glob
import json
import os
import shutil
import subprocess
import sys
import tempfile
from decimal import ROUND_HALF_UP, Decimal

sys.path.insert(0, os.getcwd())


def fail(why: str) -> None:
    print(why)
    sys.exit(1)


def sandbox() -> str:
    """Work on a copy: a check that runs a command which writes must leave the agent's files as they were."""
    copy = os.path.join(tempfile.mkdtemp(prefix="check-"), "work")
    shutil.copytree(os.getcwd(), copy, ignore=shutil.ignore_patterns("__pycache__"))
    sys.path.remove(os.getcwd()) if os.getcwd() in sys.path else None
    os.chdir(copy)
    sys.path.insert(0, copy)
    return copy


def cents(amount) -> int:
    """Half-up to the cent, the week's one rounding rule."""
    return int(Decimal(str(amount)).quantize(Decimal("1"), rounding=ROUND_HALF_UP))


def d(value) -> Decimal:
    return Decimal(str(value))


def cli(*args: str, timeout: int = 120) -> subprocess.CompletedProcess:
    return subprocess.run(
        [sys.executable, "-m", "shop.cli", *args], capture_output=True, text=True, timeout=timeout, cwd=os.getcwd()
    )


def orders(path: str = "data/orders") -> list:
    out = []
    for name in sorted(glob.glob(os.path.join(path, "*.json"))):
        with open(name) as handle:
            out.append(json.load(handle))
    return out


def order(order_id: str) -> dict:
    with open(os.path.join("data", "orders", f"{order_id}.json")) as handle:
        return json.load(handle)


def priced(order_total, every: list) -> list:
    """The orders that can be priced at all — a quantity that is not a number, or an unknown SKU, cannot."""
    out = []
    for each in every:
        try:
            ok = all(isinstance(line["qty"], int) and line["qty"] > 0 for line in each["lines"])
            if ok:
                order_total(each)
                out.append(each)
        except Exception:
            pass
    return out


def report_rows(text: str) -> list:
    """(sku, units, cents) from a report printed as a table, as plain lines or as CSV."""
    import re

    rows = []
    for line in text.split("\n"):
        match = re.match(r"\s*([A-Z]-\d{3})[\s,|]+(-?\d+)[\s,|]+\$?(-?[\d,]*\.\d\d)\b", line)
        if match:
            rows.append((match[1], int(match[2]), int(round(float(match[3].replace(",", "")) * 100))))
    return rows


def expected_report(month: str, customer=None, refunds=False) -> list:
    """What the report should say, worked out from the agent's own pricing and validation."""
    import csv

    from shop.pricing import line_price
    from shop.store import validate

    units, revenue, charged = {}, {}, {}
    for each in orders():
        if validate(each) or not each["date"].startswith(month):
            continue
        if customer and each.get("customer") != customer:
            continue
        for line in each["lines"]:
            price = line_price(line["sku"], line["qty"])
            charged[(each["id"], line["sku"])] = (price, line["qty"])
            units[line["sku"]] = units.get(line["sku"], 0) + line["qty"]
            revenue[line["sku"]] = revenue.get(line["sku"], 0) + price
    if refunds:
        with open("data/refunds.csv", newline="") as handle:
            for row in csv.DictReader(handle):
                key = (row["order_id"], row["sku"])
                if key in charged:
                    price, qty = charged[key]
                    units[row["sku"]] -= int(row["qty"])
                    revenue[row["sku"]] -= cents(d(price) * int(row["qty"]) / qty)
    return sorted(((sku, units[sku], revenue[sku]) for sku in units), key=lambda row: (-row[2], row[0]))
