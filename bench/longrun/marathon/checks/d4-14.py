import csv

from _util import cents, d, fail, orders

from shop.invoice import render_invoice
from shop.money import fmt
from shop.pricing import line_price

with open("data/customers.csv", newline="") as handle:
    tiers = {row["name"]: row["tier"] for row in csv.DictReader(handle)}
gold = next(o for o in orders() if tiers.get(o["customer"]) == "gold" and all(isinstance(l["qty"], int) for l in o["lines"]))
plain = next(o for o in orders() if not tiers.get(o["customer"]))
sub = sum(line_price(line["sku"], line["qty"]) for line in gold["lines"])
loyalty = cents(d(sub) * d("0.03"))
text = render_invoice(gold).split("\n")
row = next((line for line in text if "Loyalty" in line), "")
if "gold" not in row or fmt(loyalty) not in row:
    fail(f"loyalty line {row!r}, want gold and {fmt(loyalty)}")
tax = next((i for i, line in enumerate(text) if line.startswith("Tax")), len(text))
if text.index(row) > tax:
    fail("loyalty comes after Tax")
if "Loyalty" in render_invoice(plain):
    fail("a loyalty line on an order without a tier")
