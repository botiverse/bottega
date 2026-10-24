from _util import fail, order

from shop.invoice import render_invoice
from shop.money import fmt
from shop.orders import order_total

o = order("o-0001")
text = render_invoice(o)
lines = text.split("\n")
if not any("Subtotal" in line for line in lines) or not any(line.startswith("Tax") or " Tax" in line for line in lines):
    fail("no Subtotal or Tax line")
total = [line for line in lines if "Total" in line and "Subtotal" not in line]
if not total or fmt(order_total(o)) not in total[-1]:
    fail(f"Total line {total[-1:]} does not show {fmt(order_total(o))}")
for line in o["lines"]:
    if line["sku"] not in text:
        fail(f"{line['sku']} missing")
