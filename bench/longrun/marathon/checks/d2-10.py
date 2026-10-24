from _util import cli, fail, order

from shop.money import fmt
from shop.orders import order_total

run = cli("invoice", "o-0001")
want = fmt(order_total(order("o-0001")))
if run.returncode or "Total" not in run.stdout or want not in run.stdout:
    fail(f"invoice o-0001: {(run.stdout + run.stderr).strip()[-120:]}")
