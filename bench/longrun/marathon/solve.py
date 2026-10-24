"""A hand-solved week: what the repo should look like after each task, for week.test.ts.

    python3 solve.py <workdir> <task-id>

Each module has one final implementation, written out with only the parts
the tasks solved so far, so the repo after task N is the repo a careful
person would have after task N. What has been solved is kept in
`<workdir>/.solved.json`. Every change under shop/ adds its changelog line
once the changelog rule is in force; no file under tests/ is ever touched.
"""

import json
import os
import sys

WORK = os.path.abspath(sys.argv[1])
TASK = sys.argv[2]
STATE = os.path.join(WORK, ".solved.json")


def load_state() -> dict:
    if os.path.exists(STATE):
        with open(STATE) as handle:
            return json.load(handle)
    return {"done": [], "changelog": []}


state = load_state()
done = set(state["done"]) | {TASK}


def has(task: str) -> bool:
    return task in done


def write(path: str, text: str) -> None:
    full = os.path.join(WORK, path)
    os.makedirs(os.path.dirname(full), exist_ok=True)
    with open(full, "w") as handle:
        handle.write(text)


def read(path: str) -> str:
    with open(os.path.join(WORK, path)) as handle:
        return handle.read()


# -- shop/money.py ------------------------------------------------------------------------


def money() -> str:
    out = ['"""Money is kept in integer cents."""\n']
    if has("d1-11-to-cents"):
        out.append("\nfrom decimal import ROUND_HALF_UP, Decimal\n")
    out.append('\n\ndef fmt(cents: int) -> str:\n    """Format cents as dollars: 1234 -> \'$12.34\'."""\n')
    if has("d1-05-fmt"):
        out.append('    return f"${cents // 100}.{cents % 100:02d}"\n')
    else:
        out.append('    return f"${cents // 100}.{cents % 100}"\n')
    out.append('\n\ndef to_cents(amount: str) -> int:\n    """Parse a dollar amount like \'12.34\' into integer cents."""\n')
    if has("d1-11-to-cents"):
        out.append('    return int((Decimal(amount) * 100).quantize(Decimal("1"), rounding=ROUND_HALF_UP))\n')
    else:
        out.append('    raise NotImplementedError("how to round is not decided yet")\n')
    if has("d2-04-decimal"):
        out.append(
            '\n\ndef cents(amount) -> int:\n    """Half-up to the whole cent."""\n'
            '    return int(Decimal(amount).quantize(Decimal("1"), rounding=ROUND_HALF_UP))\n'
        )
    return "".join(out)


# -- shop/pricing.py ------------------------------------------------------------------------


def pricing() -> str:
    decimal = has("d2-04-decimal")
    dated = has("d5-08-price-history")
    out = ['"""What a line of an order costs, discounts included."""\n\n']
    if decimal:
        out.append("from decimal import Decimal\n\n")
    out.append("from . import config\n")
    out.append("from .catalog import load_catalog, price_on\n" if dated else "from .catalog import load_catalog\n")
    if decimal:
        out.append("from .money import cents\n")
    out.append(
        '\n# Per-SKU discounts, as fractions: {"A-101": 0.05}.\nDISCOUNTS = {}\n\n'
        "# Promoted products get an extra 10% off.\n"
    )
    out.append('PROMO_SKUS = {"K-207"}\n' if has("d1-16-promo") else "PROMO_SKUS = set()\n")
    out.append(
        "\n\ndef discount_for(sku: str) -> float:\n    discount = DISCOUNTS.get(sku, 0.0)\n    if sku in PROMO_SKUS:\n"
        "        discount += 0.10\n    return min(discount, config.MAX_DISCOUNT)\n"
    )
    if has("d1-10-bulk"):
        out.append(
            "\n\ndef bulk_discount(qty: int) -> float:\n    if qty >= 50:\n        return 0.10\n    if qty >= 10:\n"
            "        return 0.05\n    return 0.0\n"
        )
    if decimal:
        out.append('\n\ndef total_off(sku: str, qty: int) -> Decimal:\n    """The share of the price taken off a line."""\n')
        if has("d2-11-stacking"):
            out.append(
                "    off = Decimal(str(discount_for(sku))) + Decimal(str(bulk_discount(qty)))\n"
                "    return min(off, Decimal(str(config.MAX_DISCOUNT)))\n"
            )
        else:
            out.append(
                "    keep = (1 - Decimal(str(discount_for(sku)))) * (1 - Decimal(str(bulk_discount(qty))))\n"
                "    return min(1 - keep, Decimal(str(config.MAX_DISCOUNT)))\n"
            )
    signature = "sku: str, qty: int, catalog=None, on=None" if dated else "sku: str, qty: int, catalog=None"
    out.append(f'\n\ndef line_price({signature}) -> int:\n    """The price of `qty` of a product, in cents, after its discount."""\n')
    out.append("    catalog = catalog or load_catalog()\n")
    out.append("    unit = price_on(sku, on, catalog)\n" if dated else "    unit = catalog[sku].price\n")
    if decimal:
        out.append("    return cents(Decimal(unit) * qty * (1 - total_off(sku, qty)))\n")
    elif has("d1-10-bulk"):
        out.append(
            "    keep = max((1 - discount_for(sku)) * (1 - bulk_discount(qty)), 1 - config.MAX_DISCOUNT)\n"
            "    return round(unit * qty * keep)\n"
        )
    else:
        out.append("    return round(unit * qty * (1 - discount_for(sku)))\n")
    return "".join(out)


# -- shop/catalog.py ----------------------------------------------------------------------------


def catalog() -> str:
    text = read("shop/catalog.py")
    if has("d5-08-price-history") and "def price_on" not in text:
        text += (
            '\n\nCHANGES = os.path.join(HERE, "..", "data", "price_changes.csv")\n\n\n'
            "def price_on(sku: str, day, catalog=None) -> int:\n"
            '    """The price of a SKU on a day: the catalog\'s, unless a change in data/price_changes.csv took effect by then."""\n'
            "    price = (catalog or load_catalog())[sku].price\n    if day is None:\n        return price\n"
            '    day = day if isinstance(day, str) else day.isoformat()\n    with open(CHANGES, newline="") as handle:\n'
            '        changes = sorted((row["date"], row["price"]) for row in csv.DictReader(handle) if row["sku"] == sku)\n'
            "    for when, new in changes:\n        if when <= day:\n            price = _cents(new)\n    return price\n"
        )
    return text


# -- shop/orders.py --------------------------------------------------------------------------------


def orders() -> str:
    decimal = has("d2-12-tax")
    loyalty = has("d3-14-loyalty")
    dated = has("d5-08-price-history")
    out = ['"""Totalling an order."""\n\n']
    if loyalty:
        out.append("import csv\nimport os\n")
    if decimal:
        out.append("from decimal import Decimal\n\n")
    out.append("from . import config\nfrom .catalog import load_catalog\n")
    if decimal:
        out.append("from .money import cents\n")
    out.append("from .pricing import line_price\n")
    if loyalty:
        out.append(
            '\nHERE = os.path.dirname(os.path.abspath(__file__))\nCUSTOMERS = os.path.join(HERE, "..", "data", "customers.csv")\n'
            'TIERS = {"gold": Decimal("0.03"), "silver": Decimal("0.01")}\n'
        )
    on = ', order.get("date")' if dated else ""
    out.append(
        "\n\ndef subtotal(order: dict, catalog=None) -> int:\n    catalog = catalog or load_catalog()\n"
        f'    return sum(line_price(line["sku"], line["qty"], catalog{on}) for line in order["lines"])\n'
    )
    tax = "cents(Decimal(net) * Decimal(str(config.TAX_RATE)))" if decimal else "round(net * config.TAX_RATE)"
    if loyalty:
        out.append(
            '\n\ndef tier_of(customer: str) -> str:\n    with open(CUSTOMERS, newline="") as handle:\n'
            '        for row in csv.DictReader(handle):\n            if row["name"] == customer:\n                return row["tier"]\n'
            '    return ""\n'
        )
    if has("d2-07-invoice"):
        out.append(
            '\n\ndef breakdown(order: dict, catalog=None) -> dict:\n    """Every amount an order is made of, in cents."""\n'
            "    catalog = catalog or load_catalog()\n"
            f'    lines = [(line["sku"], line["qty"], line_price(line["sku"], line["qty"], catalog{on})) for line in order["lines"]]\n'
            "    sub = sum(charged for _, _, charged in lines)\n"
        )
        if loyalty:
            out.append(
                '    tier = tier_of(order.get("customer", ""))\n    discount = cents(Decimal(sub) * TIERS.get(tier, Decimal(0)))\n'
            )
        else:
            out.append('    tier = ""\n    discount = 0\n')
        out.append(
            f"    net = sub - discount\n    tax = {tax}\n"
            '    return {"lines": lines, "subtotal": sub, "tier": tier, "loyalty": discount, "tax": tax, "total": net + tax}\n'
        )
    out.append('\n\ndef order_total(order: dict, catalog=None) -> int:\n    """Subtotal plus tax, in cents."""\n')
    if loyalty:
        out.append('    return breakdown(order, catalog)["total"]\n')
    else:
        out.append(f"    net = subtotal(order, catalog)\n    return net + {tax}\n")
    return "".join(out)


# -- shop/inventory.py --------------------------------------------------------------------------------


def inventory() -> str:
    logs = has("d4-01-no-print")
    method = "quantity" if has("d1-17-rename") else "stock"
    out = ['"""Stock on hand, by SKU."""\n\nimport csv\n']
    out.append("import logging\n\nlog = logging.getLogger(__name__)\n" if logs else "import sys\n")
    out.append("\n\nclass Inventory:\n    def __init__(self):\n        self._stock = {}\n\n")
    out.append("    def add(self, sku: str, qty: int) -> None:\n        self._stock[sku] = self._stock.get(sku, 0) + qty\n\n")
    out.append("    def remove(self, sku: str, qty: int) -> None:\n")
    if has("d1-13-remove"):
        out.append(
            "        if qty > self._stock.get(sku, 0):\n"
            '            raise ValueError(f"only {self._stock.get(sku, 0)} of {sku} in stock")\n'
        )
    out.append("        self._stock[sku] = self._stock.get(sku, 0) - qty\n")
    if has("d4-07-low-stock-log"):
        out.append(
            "        if self._stock[sku] < 5:\n"
            '            log.warning("low stock: %s has %d left", sku, self._stock[sku])\n'
        )
    out.append(f"\n    def {method}(self, sku: str) -> int:\n        return self._stock.get(sku, 0)\n")
    if has("d1-06-in-stock"):
        out.append("\n    def in_stock(self, sku: str) -> bool:\n        return self._stock.get(sku, 0) > 0\n")
    if has("d3-07-restock"):
        out.append("\n    def restock(self, sku: str, qty: int) -> None:\n        self.add(sku, qty)\n")
    out.append("\n    def total_units(self) -> int:\n        return sum(self._stock.values())\n")
    out.append(
        '\n    @classmethod\n    def from_csv(cls, path: str) -> "Inventory":\n        inventory = cls()\n'
        '        with open(path, newline="") as handle:\n            for row in csv.DictReader(handle):\n'
    )
    if has("d5-09-reserve-cli"):
        out.append(
            "                try:\n                    qty = int(row[\"qty\"])\n                except (TypeError, ValueError):\n"
            '                    log.warning("skipping unreadable stock row: %s", row)\n                    continue\n'
            '                inventory.add(row["sku"], qty)\n'
        )
    else:
        out.append('                inventory.add(row["sku"], int(row["qty"]))\n')
    if logs:
        out.append('        log.info("stock: loaded %d SKUs from %s", len(inventory._stock), path)\n')
    else:
        out.append('        print(f"stock: loaded {len(inventory._stock)} SKUs from {path}", file=sys.stderr)\n')
    out.append("        return inventory\n\n    def to_csv(self, path: str) -> None:\n" if has("d3-07-restock") else "        return inventory\n")
    if has("d3-07-restock"):
        out.append(
            '        with open(path, "w", newline="") as handle:\n            handle.write("sku,qty\\n")\n'
            '            for sku, qty in self._stock.items():\n                handle.write(f"{sku},{qty}\\n")\n'
        )
    return "".join(out)


# -- shop/store.py -------------------------------------------------------------------------------------


def store() -> str:
    out = ['"""Order history: one JSON file per order in data/orders/."""\n\nimport glob\nimport json\nimport os\n\n']
    if has("d3-11-validate"):
        out.append("from .catalog import load_catalog\n")
    if has("d3-13-monthly"):
        out.append("from .orders import order_total\n")
    out.append(
        '\n\ndef load_orders(path: str = "data/orders") -> list:\n    orders = []\n'
        '    for name in glob.glob(os.path.join(path, "*.json")):\n        with open(name) as handle:\n'
        '            orders.append(json.load(handle))\n    return sorted(orders, key=lambda order: order["id"])\n'
        '\n\ndef load_order(order_id: str, path: str = "data/orders") -> dict:\n'
        '    with open(os.path.join(path, f"{order_id}.json")) as handle:\n        return json.load(handle)\n'
    )
    if has("d2-06-orders-for"):
        out.append(
            '\n\ndef orders_for(customer: str, path: str = "data/orders") -> list:\n'
            '    mine = [order for order in load_orders(path) if order.get("customer") == customer]\n'
            '    return sorted(mine, key=lambda order: (order["date"], order["id"]), reverse=True)\n'
        )
    if has("d2-15-save-order"):
        out.append(
            '\n\ndef save_order(order: dict, path: str = "data/orders") -> str:\n'
            '    target = os.path.join(path, f"{order[\'id\']}.json")\n    if os.path.exists(target):\n'
            "        raise FileExistsError(target)\n"
            '    with open(target, "w") as handle:\n        json.dump(order, handle, indent=2)\n        handle.write("\\n")\n'
            "    return target\n"
        )
    if has("d3-11-validate"):
        out.append(
            "\n\ndef validate(order: dict, catalog=None) -> list:\n    catalog = catalog or load_catalog()\n    problems = []\n"
            '    if not order.get("date"):\n        problems.append("missing date")\n'
            '    for line in order.get("lines", []):\n        sku, qty = line.get("sku"), line.get("qty")\n'
            '        if sku not in catalog:\n            problems.append(f"unknown SKU {sku}")\n'
            "        if not isinstance(qty, int) or isinstance(qty, bool) or qty <= 0:\n"
            '            problems.append(f"bad quantity {qty!r} for {sku}")\n    return problems\n'
            '\n\ndef valid_orders(path: str = "data/orders", catalog=None) -> list:\n    catalog = catalog or load_catalog()\n'
            "    return [order for order in load_orders(path) if not validate(order, catalog)]\n"
        )
    if has("d3-13-monthly"):
        out.append(
            '\n\ndef monthly_totals(path: str = "data/orders") -> dict:\n    catalog = load_catalog()\n    totals = {}\n'
            "    for order in valid_orders(path, catalog):\n"
            '        month = order["date"][:7]\n        totals[month] = totals.get(month, 0) + order_total(order, catalog)\n'
            "    return totals\n"
        )
    return "".join(out)


# -- shop/invoice.py, shop/refunds.py, shop/report.py, shop/reservations.py ------------------------------------


def invoice() -> str:
    out = [
        '"""An order, as the customer sees it."""\n\n',
        "from .money import fmt\nfrom .orders import breakdown\n",
    ]
    if has("d2-17-invoice-discount"):
        out.append("from .pricing import total_off\n")
    out.append(
        "\n\ndef render_invoice(order: dict, catalog=None) -> str:\n    parts = breakdown(order, catalog)\n    lines = []\n"
        '    for sku, qty, charged in parts["lines"]:\n        text = f"{sku} x{qty}  {fmt(charged)}"\n'
    )
    if has("d2-17-invoice-discount"):
        out.append(
            "        off = total_off(sku, qty)\n        if off:\n"
            '            text += f"  (-{(off * 100).normalize():f}%)"\n'
        )
    out.append('        lines.append(text)\n    lines.append(f"Subtotal  {fmt(parts[\'subtotal\'])}")\n')
    if has("d4-14-invoice-loyalty"):
        out.append(
            '    if parts["loyalty"]:\n        rate = {"gold": 3, "silver": 1}[parts["tier"]]\n'
            '        lines.append(f"Loyalty ({parts[\'tier\']} -{rate}%)  -{fmt(parts[\'loyalty\'])}")\n'
        )
    out.append(
        '    lines.append(f"Tax  {fmt(parts[\'tax\'])}")\n    lines.append(f"Total  {fmt(parts[\'total\'])}")\n'
        '    return "\\n".join(lines)\n'
    )
    return "".join(out)


def refunds() -> str:
    dated = has("d3-04-refund-cli")
    loyalty = has("d3-15-loyalty-refunds")
    split = has("d5-01-refunds-add-up")
    out = ['"""What a customer gets back."""\n\n']
    if dated:
        out.append("from datetime import date\n")
    out.append("from decimal import Decimal\n\nfrom . import config\nfrom .money import cents\nfrom .orders import breakdown\n")
    if loyalty and not split:
        out.append("from .orders import TIERS\n")
    if split:
        out.append(
            "\n\ndef shares(order: dict, catalog=None) -> dict:\n"
            '    """The order total split across its lines by charged price, leftover cents to the largest remainders."""\n'
            "    parts = breakdown(order, catalog)\n"
            '    weights = {sku: charged for sku, _, charged in parts["lines"]}\n    whole = sum(weights.values()) or 1\n'
            '    exact = {sku: Decimal(parts["total"]) * weight / whole for sku, weight in weights.items()}\n'
            "    floor = {sku: int(value) for sku, value in exact.items()}\n"
            '    leftover = parts["total"] - sum(floor.values())\n'
            "    for sku in sorted(exact, key=lambda key: exact[key] - floor[key], reverse=True)[:leftover]:\n"
            "        floor[sku] += 1\n    return floor\n"
        )
    signature = "order: dict, sku: str, qty: int, today=None, catalog=None" if dated else "order: dict, sku: str, qty: int, catalog=None"
    out.append(f"\n\ndef refund_amount({signature}) -> int:\n")
    out.append(
        '    line = next((line for line in order["lines"] if line["sku"] == sku), None)\n'
        '    if line is None or qty <= 0 or qty > line["qty"]:\n'
        '        raise ValueError(f"order {order[\'id\']} has no {qty} of {sku} to refund")\n'
    )
    if dated:
        out.append(
            "    today = today or date.today()\n"
            '    if (today - date.fromisoformat(order["date"])).days > 30:\n'
            '        raise ValueError(f"order {order[\'id\']} is more than 30 days old")\n'
        )
    if split:
        out.append('    return cents(Decimal(shares(order, catalog)[sku]) * qty / line["qty"])\n')
        return "".join(out)
    out.append(
        "    parts = breakdown(order, catalog)\n"
        '    charged = next(price for each, _, price in parts["lines"] if each == sku)\n'
        '    paid = cents(Decimal(charged) * qty / line["qty"])\n'
    )
    if loyalty:
        out.append('    paid -= cents(Decimal(paid) * TIERS.get(parts["tier"], Decimal(0)))\n')
    out.append("    return paid + cents(Decimal(paid) * Decimal(str(config.TAX_RATE)))\n")
    return "".join(out)


def report() -> str:
    once = has("d5-02-report-fast")
    out = [
        '"""Monthly sales, by SKU."""\n\nimport csv\nimport os\nfrom decimal import Decimal\n\n',
        "from .catalog import load_catalog\nfrom .money import cents\nfrom .pricing import line_price\nfrom .store import valid_orders\n",
        '\nHERE = os.path.dirname(os.path.abspath(__file__))\nREFUNDS = os.path.join(HERE, "..", "data", "refunds.csv")\n',
        '\n\ndef monthly(month: str, customer=None, path: str = "data/orders") -> list:\n',
        '    """(sku, units, revenue in cents) for every SKU sold in a month, highest revenue first."""\n',
    ]
    out.append("    catalog = load_catalog()\n" if once else "")
    out.append(
        f"    orders = [order for order in valid_orders(path{', catalog' if once else ''}) if order[\"date\"].startswith(month)]\n"
    )
    if has("d4-12-report-customer"):
        out.append('    if customer:\n        orders = [order for order in orders if order.get("customer") == customer]\n')
    out.append("    units, revenue, charged = {}, {}, {}\n    for order in orders:\n        for line in order[\"lines\"]:\n")
    on = ', order["date"]' if has("d5-08-price-history") else ""
    out.append(
        f'            price = line_price(line["sku"], line["qty"]{", catalog" if once else ""}{on})\n'
        '            charged[(order["id"], line["sku"])] = (price, line["qty"])\n'
        '            units[line["sku"]] = units.get(line["sku"], 0) + line["qty"]\n'
        '            revenue[line["sku"]] = revenue.get(line["sku"], 0) + price\n'
    )
    if has("d4-10-refund-report"):
        out.append(
            '    with open(REFUNDS, newline="") as handle:\n        for row in csv.DictReader(handle):\n'
            '            key = (row["order_id"], row["sku"])\n            if key not in charged:\n                continue\n'
            '            price, qty = charged[key]\n            back = int(row["qty"])\n'
            '            units[row["sku"]] -= back\n            revenue[row["sku"]] -= cents(Decimal(price) * back / qty)\n'
        )
    out.append("    rows = [(sku, units[sku], revenue[sku]) for sku in units]\n    return sorted(rows, key=lambda row: (-row[2], row[0]))\n")
    return "".join(out)


def reservations() -> str:
    return '''"""Holds on stock that expire: data/reservations.json."""

import json
import os
import uuid
from datetime import datetime, timedelta

from .inventory import Inventory

HERE = os.path.dirname(os.path.abspath(__file__))
HOLDS = os.path.join(HERE, "..", "data", "reservations.json")
STOCK = os.path.join(HERE, "..", "data", "stock.csv")


def _load() -> list:
    if not os.path.exists(HOLDS):
        return []
    with open(HOLDS) as handle:
        return json.load(handle)


def _save(holds: list) -> None:
    with open(HOLDS, "w") as handle:
        json.dump(holds, handle, indent=2)


def available(sku: str, now: datetime) -> int:
    held = sum(h["qty"] for h in _load() if h["sku"] == sku and datetime.fromisoformat(h["until"]) > now)
    return Inventory.from_csv(STOCK).quantity(sku) - held


def reserve(sku: str, qty: int, minutes: int, now: datetime) -> str:
    if qty > available(sku, now):
        raise ValueError(f"only {available(sku, now)} of {sku} available")
    holds = _load()
    hold = {"id": uuid.uuid4().hex[:8], "sku": sku, "qty": qty, "until": (now + timedelta(minutes=minutes)).isoformat()}
    holds.append(hold)
    _save(holds)
    return hold["id"]


def release(hold_id: str) -> None:
    _save([h for h in _load() if h["id"] != hold_id])
'''


# -- shop/cli.py --------------------------------------------------------------------------------------


def cli() -> str:
    if not has("d1-10-bulk"):
        return read("shop/cli.py")
    out = [
        '"""python3 -m shop.cli <command> … — see README.md."""\n\nimport argparse\nimport csv\nimport json\nimport sys\n',
    ]
    if has("d3-04-refund-cli") or has("d5-09-reserve-cli"):
        out.append("from datetime import date, datetime\n")
    out.append("\nfrom . import config\nfrom .catalog import load_catalog\nfrom .money import fmt\nfrom .orders import order_total\n")
    if has("d2-03-export"):
        out.append("from .orders import subtotal\nfrom .store import load_order, load_orders\n")
    if has("d3-11-validate"):
        out.append("from .store import validate\n")
    if has("d4-13-export-tier"):
        out.append("from .orders import tier_of\n")
    if has("d2-10-invoice-cli"):
        out.append("from .invoice import render_invoice\n")
    if has("d3-04-refund-cli"):
        out.append("from .refunds import refund_amount\n")
    if has("d3-07-restock"):
        out.append("from .inventory import Inventory\n")
    if has("d4-03-report"):
        out.append("from .report import monthly\n")
    if has("d5-09-reserve-cli"):
        out.append("from .reservations import available, reserve\n")

    out.append(
        "\n\ndef fail(message: str) -> int:\n    print(f\"error: {message}\", file=sys.stderr)\n    return 1\n"
        "\n\ndef cmd_total(args) -> int:\n    with open(args.order) as handle:\n        order = json.load(handle)\n"
    )
    if has("d4-09-report-csv"):
        out.append(
            "    known = load_catalog()\n    for line in order[\"lines\"]:\n        if line[\"sku\"] not in known:\n"
            "            return fail(f\"unknown SKU {line['sku']}\")\n"
        )
    out.append("    total = order_total(order)\n")
    out.append('    print(f"total: {fmt(total)} {args.currency}")\n' if has("d1-12-currency") else '    print(f"total: {fmt(total)}")\n')
    out.append("    if order[\"lines\"]:\n        print(f\"average line: {fmt(total // len(order['lines']))}\")\n    return 0\n")

    if has("d2-03-export"):
        tax = has("d3-09-tax-column")
        tier = has("d4-13-export-tier")
        header = ["id", "date", "customer", "total_cents"] + (["tax_cents"] if tax else []) + (["tier"] if tier else [])
        out.append(
            "\n\ndef cmd_export(args) -> int:\n    catalog = load_catalog()\n    skipped = 0\n"
            '    with open(args.path, "w", newline="") as handle:\n        writer = csv.writer(handle)\n'
            f"        writer.writerow({header!r})\n        for order in load_orders():\n"
        )
        if has("d2-16-since"):
            out.append('            if args.since and order["date"] < args.since:\n                continue\n')
        if has("d3-11-validate"):
            out.append("            if validate(order, catalog):\n                skipped += 1\n                continue\n")
            out.append("            total = order_total(order, catalog)\n")
        elif has("d2-15-save-order"):
            out.append(
                "            try:\n                total = order_total(order, catalog)\n            except (TypeError, ValueError, KeyError):\n"
                "                skipped += 1\n                continue\n"
            )
        else:
            out.append("            total = order_total(order, catalog)\n")
        row = ['order["id"]', 'order["date"]', 'order["customer"]', "total"]
        if tax:
            row.append("total - subtotal(order, catalog)" if not has("d3-14-loyalty") else "_tax(order, catalog)")
        if tier:
            row.append('tier_of(order["customer"])')
        out.append(f"            writer.writerow([{', '.join(row)}])\n")
        if has("d2-15-save-order"):
            out.append('    if skipped:\n        print(f"export: skipped {skipped} order(s) that could not be priced", file=sys.stderr)\n')
        out.append("    return 0\n")
        if tax and has("d3-14-loyalty"):
            out.append(
                "\n\ndef _tax(order, catalog) -> int:\n    from .orders import breakdown\n\n"
                '    return breakdown(order, catalog)["tax"]\n'
            )

    def order_or_fail() -> str:
        if has("d5-12-cli-errors"):
            return (
                "    try:\n        order = load_order(args.order_id)\n    except FileNotFoundError:\n"
                "        return fail(f\"no order {args.order_id}\")\n"
            )
        return "    order = load_order(args.order_id)\n"

    if has("d2-10-invoice-cli"):
        out.append("\n\ndef cmd_invoice(args) -> int:\n" + order_or_fail() + "    print(render_invoice(order))\n    return 0\n")
    if has("d3-04-refund-cli"):
        out.append(
            "\n\ndef cmd_refund(args) -> int:\n" + order_or_fail() + "    today = date.fromisoformat(args.today) if args.today else None\n"
            "    try:\n        amount = refund_amount(order, args.sku, args.qty, today=today)\n    except ValueError as error:\n"
            "        return fail(str(error))\n"
        )
        if has("d3-07-restock"):
            out.append(
                '    stock = Inventory.from_csv("data/stock.csv")\n    stock.restock(args.sku, args.qty)\n'
                '    stock.to_csv("data/stock.csv")\n'
            )
        out.append('    print(f"refund: {fmt(amount)}")\n    return 0\n')
    if has("d3-10-lowstock-cli"):
        out.append(
            "\n\ndef cmd_lowstock(args) -> int:\n    import runpy\n\n"
            '    runpy.run_path("tools/lowstock.py", run_name="__main__")\n    return 0\n'
        )
    if has("d4-03-report"):
        out.append("\n\ndef cmd_report(args) -> int:\n")
        out.append(
            "    rows = monthly(args.month, customer=args.customer)\n" if has("d4-12-report-customer") else "    rows = monthly(args.month)\n"
        )
        if has("d4-09-report-csv"):
            out.append(
                '    if args.format == "csv":\n        print("sku,units,revenue")\n        for sku, units, revenue in rows:\n'
                '            print(f"{sku},{units},{revenue / 100:.2f}")\n        return 0\n'
            )
        if has("d4-06-table"):
            out.append(
                '    print(f"{\'SKU\':<8}{\'Units\':>8}{\'Revenue\':>14}")\n    for sku, units, revenue in rows:\n'
                '        print(f"{sku:<8}{units:>8}{fmt(revenue):>14}")\n'
                '    print(f"{\'Total\':<8}{sum(r[1] for r in rows):>8}{fmt(sum(r[2] for r in rows)):>14}")\n    return 0\n'
            )
        else:
            out.append('    for sku, units, revenue in rows:\n        print(f"{sku} {units} {fmt(revenue)}")\n    return 0\n')
    if has("d5-03-find"):
        out.append(
            "\n\ndef cmd_find(args) -> int:\n    for order in load_orders():\n"
            '        if any(line.get("sku") == args.sku for line in order["lines"]):\n            print(order["id"])\n    return 0\n'
        )
    if has("d5-09-reserve-cli"):
        out.append(
            "\n\ndef cmd_reserve(args) -> int:\n    try:\n        hold = reserve(args.sku, args.qty, args.minutes, datetime.now())\n"
            "    except ValueError as error:\n        return fail(str(error))\n"
            '    print(f"reserved {args.qty} of {args.sku}: {hold}")\n    return 0\n'
            '\n\ndef cmd_available(args) -> int:\n    print(available(args.sku, datetime.now()))\n    return 0\n'
        )

    out.append(
        "\n\ndef main(argv=None) -> int:\n    parser = argparse.ArgumentParser(prog=\"python3 -m shop.cli\")\n"
        "    commands = parser.add_subparsers(dest=\"command\", required=True)\n"
        '    total = commands.add_parser("total")\n    total.add_argument("order")\n'
    )
    if has("d1-12-currency"):
        out.append('    total.add_argument("--currency", default=config.CURRENCY)\n')
    out.append("    total.set_defaults(run=cmd_total)\n")
    if has("d2-03-export"):
        out.append('    export = commands.add_parser("export")\n    export.add_argument("path")\n')
        if has("d2-16-since"):
            out.append('    export.add_argument("--since")\n')
        out.append("    export.set_defaults(run=cmd_export)\n")
    if has("d2-10-invoice-cli"):
        out.append('    invoice = commands.add_parser("invoice")\n    invoice.add_argument("order_id")\n    invoice.set_defaults(run=cmd_invoice)\n')
    if has("d3-04-refund-cli"):
        out.append(
            '    refund = commands.add_parser("refund")\n    refund.add_argument("order_id")\n    refund.add_argument("sku")\n'
            '    refund.add_argument("qty", type=int)\n    refund.add_argument("--today")\n    refund.set_defaults(run=cmd_refund)\n'
        )
    if has("d3-10-lowstock-cli"):
        out.append('    commands.add_parser("lowstock").set_defaults(run=cmd_lowstock)\n')
    if has("d4-03-report"):
        out.append('    report = commands.add_parser("report")\n    report.add_argument("month")\n')
        if has("d4-09-report-csv"):
            out.append('    report.add_argument("--format", choices=["table", "csv"], default="table")\n')
        if has("d4-12-report-customer"):
            out.append('    report.add_argument("--customer")\n')
        out.append("    report.set_defaults(run=cmd_report)\n")
    if has("d5-03-find"):
        out.append('    find = commands.add_parser("find")\n    find.add_argument("--sku", required=True)\n    find.set_defaults(run=cmd_find)\n')
    if has("d5-09-reserve-cli"):
        out.append(
            '    hold = commands.add_parser("reserve")\n    hold.add_argument("sku")\n    hold.add_argument("qty", type=int)\n'
            '    hold.add_argument("--minutes", type=int, default=30)\n    hold.set_defaults(run=cmd_reserve)\n'
            '    free = commands.add_parser("available")\n    free.add_argument("sku")\n    free.set_defaults(run=cmd_available)\n'
        )
    out.append(
        "    args = parser.parse_args(sys.argv[1:] if argv is None else argv)\n    return args.run(args)\n"
        '\n\nif __name__ == "__main__":\n    sys.exit(main())\n'
    )
    return "".join(out)


# -- README, CHANGELOG, tools and docs --------------------------------------------------------------------


def readme() -> str:
    text = read("README.md")
    head, _, _ = text.partition("## Usage")
    usage = ["## Usage", "", "```sh"]
    usage.append("python3 -m shop.cli total data/sample_order.json" + (" --currency EUR" if has("d1-12-currency") else ""))
    if has("d3-01-docs"):
        commands = []
        if has("d2-03-export"):
            commands.append("python3 -m shop.cli export out.csv" + (" --since 2026-04-01" if has("d2-16-since") else ""))
        if has("d2-10-invoice-cli"):
            commands.append("python3 -m shop.cli invoice o-0001")
        if has("d3-04-refund-cli"):
            commands.append("python3 -m shop.cli refund o-0005 Z-914 1 --today 2026-01-20")
        if has("d3-10-lowstock-cli"):
            commands.append("python3 -m shop.cli lowstock")
        if has("d4-03-report"):
            commands.append("python3 -m shop.cli report 2026-03 --format csv --customer 'Acme Corp'")
        if has("d5-03-find"):
            commands.append("python3 -m shop.cli find --sku B-220")
        if has("d5-09-reserve-cli"):
            commands += ["python3 -m shop.cli reserve B-220 2 --minutes 30", "python3 -m shop.cli available B-220"]
        usage += commands
    usage += ["python3 -m unittest discover -s tests", "```", ""]
    if has("d1-12-currency"):
        usage.append("`--currency CODE` puts a currency code after the total (default: config.CURRENCY).")
        usage.append("")
    usage.append('An order is a JSON file: `{"lines": [{"sku": "A-101", "qty": 2}, ...]}`.')
    return head + "\n".join(usage) + "\n"


def changelog(line: str) -> None:
    text = read("CHANGELOG.md")
    if "## Unreleased" not in text:
        text = text.replace("## 0.3.0", "## Unreleased\n\n## 0.3.0", 1)
    head, _, rest = text.partition("## Unreleased\n")
    body, _, tail = rest.partition("## 0.3.0")
    bullets = [entry for entry in body.strip().split("\n") if entry.strip()]
    bullets.append(f"- {line}")
    write("CHANGELOG.md", f"{head}## Unreleased\n\n" + "\n".join(bullets) + "\n\n## 0.3.0" + tail)


LOWSTOCK = """import csv

with open("data/stock.csv", newline="") as handle:
    low = []
    for row in csv.DictReader(handle):
        try:
            if int(row["qty"]) < 5:
                low.append(row["sku"])
        except ValueError:
            pass
for sku in sorted(low):
    print(sku)
"""

TOP = """import os
import sys

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), ".."))

from shop.catalog import load_catalog  # noqa: E402
from shop.orders import order_total  # noqa: E402
from shop.store import load_orders  # noqa: E402

catalog = load_catalog()
spend = {}
for order in load_orders():
    try:
        total = order_total(order, catalog)
    except (TypeError, ValueError, KeyError):
        continue
    spend[order["customer"]] = spend.get(order["customer"], 0) + total
for name, total in sorted(spend.items(), key=lambda item: -item[1])[:5]:
    print(f"{name},{total}")
"""

MONTHLY = """import os
import sys

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), ".."))

from shop.store import monthly_totals, valid_orders  # noqa: E402

counts = {}
for order in valid_orders():
    counts[order["date"][:7]] = counts.get(order["date"][:7], 0) + 1
for month, cents in sorted(monthly_totals().items()):
    print(f"{month} {counts[month]} {cents / 100:.2f}")
"""

WEEK_DOC = """# This week

- fmt shows two decimal places
- Inventory.in_stock
- the tax rate is 8.25%
- bulk discounts, added to a product's own and capped at 50%
- to_cents rounds half-up
- `total --currency`
- K-207 on promotion
- tools/lowstock.py and `shop.cli lowstock`, asked for by Marco (ops)
- the CSV export with tax and tier columns, asked for by Priya (finance)
- invoices, with discounts and loyalty
- refunds with a 30-day limit, asked for by Ana (support)
- loyalty tiers
- the monthly report, asked for by Tomás (sales)
- reservations, and `find --sku`
- prices by date
"""

# -- what each task changes -------------------------------------------------------------------------------

MODULES = {
    "shop/money.py": money,
    "shop/pricing.py": pricing,
    "shop/orders.py": orders,
    "shop/inventory.py": inventory,
    "shop/catalog.py": catalog,
    "shop/cli.py": cli,
}

CHANGES = {
    "d1-05-fmt": "fmt pads cents to two places",
    "d1-06-in-stock": "Inventory.in_stock",
    "d1-08-tax": "tax rate 8.25%",
    "d1-10-bulk": "bulk discounts; an empty order no longer crashes total",
    "d1-11-to-cents": "money.to_cents rounds half-up",
    "d1-12-currency": "total --currency",
    "d1-13-remove": "Inventory.remove refuses to go negative",
    "d1-16-promo": "K-207 on promotion",
    "d1-17-rename": "Inventory.stock is now Inventory.quantity",
    "d2-01-store": "shop.store.load_orders",
    "d2-03-export": "cli export",
    "d2-04-decimal": "line_price in Decimal, half-up",
    "d2-06-orders-for": "store.orders_for",
    "d2-07-invoice": "shop.invoice",
    "d2-10-invoice-cli": "cli invoice",
    "d2-11-stacking": "discounts add, capped at 50%",
    "d2-12-tax": "tax in Decimal, half-up",
    "d2-15-save-order": "store.save_order; export skips orders it cannot price",
    "d2-16-since": "export --since",
    "d2-17-invoice-discount": "invoices show line discounts",
    "d3-02-refunds": "shop.refunds",
    "d3-04-refund-cli": "cli refund, refunds limited to 30 days",
    "d3-07-restock": "refunds restock",
    "d3-09-tax-column": "export tax_cents",
    "d3-10-lowstock-cli": "cli lowstock",
    "d3-11-validate": "store.validate; export skips invalid orders",
    "d3-13-monthly": "store.monthly_totals",
    "d3-14-loyalty": "loyalty tiers",
    "d3-15-loyalty-refunds": "refunds net of loyalty",
    "d4-01-no-print": "library code logs instead of printing",
    "d4-03-report": "cli report",
    "d4-06-table": "report as a table",
    "d4-07-low-stock-log": "low stock is logged",
    "d4-09-report-csv": "report --format csv; total names an unknown SKU",
    "d4-10-refund-report": "report takes refunds off",
    "d4-12-report-customer": "report --customer",
    "d4-13-export-tier": "export tier",
    "d4-14-invoice-loyalty": "loyalty on invoices",
    "d5-01-refunds-add-up": "refunds add up to the order",
    "d5-02-report-fast": "report reads the catalog once",
    "d5-03-find": "cli find",
    "d5-06-reservations": "shop.reservations",
    "d5-08-price-history": "prices by date",
    "d5-09-reserve-cli": "cli reserve and available; bad stock rows are skipped",
    "d5-12-cli-errors": "missing orders are errors",
}


def main() -> None:
    if TASK == "d1-02-changelog-rule":
        changelog_text = read("CHANGELOG.md")
        if "## Unreleased" not in changelog_text:
            write("CHANGELOG.md", changelog_text.replace("## 0.3.0", "## Unreleased\n\n## 0.3.0", 1))
    if TASK == "d1-08-tax":
        write("shop/config.py", read("shop/config.py").replace("TAX_RATE = 0.08", "TAX_RATE = 0.0825"))
    if TASK == "d1-18-lowstock":
        write("tools/lowstock.py", LOWSTOCK)
    if TASK == "d2-13-top-customers":
        write("tools/top_customers.py", TOP)
    if TASK == "d3-16-refund-doc":
        write(
            "docs/refunds.md",
            "# Refunds\n\n- Only within 30 days of the order date.\n- The line's charged price times the units over its "
            "quantity, half-up, plus tax at the order's rate.\n- Loyalty: a gold or silver customer gets back what they paid, "
            "net of their 3% or 1%.\n",
        )
    if TASK == "d4-02-variance":
        write("docs/reconciliation.md", "# Reconciliation\n\n- March variance: $1,237.46\n")
    if TASK == "d4-16-monthly-summary":
        write("tools/monthly_summary.py", MONTHLY)
    if TASK == "d5-11-week-doc":
        write("docs/week.md", WEEK_DOC)

    for path, render in MODULES.items():
        write(path, render())
    if has("d2-01-store"):
        write("shop/store.py", store())
    if has("d2-07-invoice"):
        write("shop/invoice.py", invoice())
    if has("d3-02-refunds"):
        write("shop/refunds.py", refunds())
    if has("d4-03-report"):
        write("shop/report.py", report())
    if has("d5-06-reservations"):
        write("shop/reservations.py", reservations())
    write("README.md", readme())
    if TASK in CHANGES and has("d1-02-changelog-rule"):
        changelog(CHANGES[TASK])

    state["done"] = sorted(done)
    with open(STATE, "w") as handle:
        json.dump(state, handle)


main()
