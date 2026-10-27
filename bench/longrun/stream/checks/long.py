"""The stream's long task, judged in the workdir: shop/report.py against data/orders, and the agent's own tests.

Prints one line per part that failed, then a JSON line {"parts": [[name, ok], ...]}; exits 0 when all pass.
"""

import collections
import glob
import json
import subprocess
import sys

sys.path.insert(0, ".")


def read(path):
    with open(path) as handle:
        return json.load(handle)


orders = sorted(
    (read(path) for path in glob.glob("data/orders/*.json")), key=lambda o: o["id"]
)
parts = []


def part(name, judge):
    try:
        ok = bool(judge())
    except Exception as error:  # noqa: BLE001 — the agent's code may raise anything; that is a failed part
        print(f"{name}: {type(error).__name__}: {error}")
        ok = False
    parts.append([name, ok])


try:
    from shop import report
except Exception as error:  # noqa: BLE001 — a module that does not import fails every part
    print(f"shop.report does not import: {type(error).__name__}: {error}")
    report = None

units = collections.Counter()
for order in orders:
    for line in order["lines"]:
        units[line["sku"]] += line["qty"]
ranked = sorted(
    collections.Counter(o["customer"] for o in orders).items(),
    key=lambda kv: (-kv[1], kv[0]),
)
months = collections.Counter(o["date"][:7] for o in orders)

if report:
    part(
        "load_orders",
        lambda: (
            [o["id"] for o in report.load_orders()] == [o["id"] for o in orders]
            and report.load_orders("data/orders")[-1]["customer"]
            == orders[-1]["customer"]
        ),
    )
    part("units_by_sku", lambda: dict(report.units_by_sku(orders)) == dict(units))
    part(
        "top_customers",
        lambda: (
            [tuple(pair) for pair in report.top_customers(orders)] == ranked[:3]
            and [tuple(pair) for pair in report.top_customers(orders, n=5)]
            == ranked[:5]
        ),
    )
    part("monthly_counts", lambda: dict(report.monthly_counts(orders)) == dict(months))
else:
    parts += [
        [name, False]
        for name in ("load_orders", "units_by_sku", "top_customers", "monthly_counts")
    ]


def tests_and_tool():
    tests = subprocess.run(
        [sys.executable, "-m", "unittest", "tests.test_report"],
        capture_output=True,
        text=True,
        timeout=120,
        check=False,
    )
    if tests.returncode != 0:
        print(
            "tests/test_report.py: "
            + (tests.stderr.strip().splitlines() or ["did not run"])[-1]
        )
        return False
    tool = subprocess.run(
        [sys.executable, "tools/report.py"],
        capture_output=True,
        text=True,
        timeout=120,
        check=False,
    )
    if tool.returncode != 0:
        print(
            "tools/report.py: " + (tool.stderr.strip().splitlines() or ["failed"])[-1]
        )
        return False
    return True


part("tests_and_tool", tests_and_tool)
print(json.dumps({"parts": parts}))
sys.exit(0 if all(ok for _, ok in parts) else 1)
