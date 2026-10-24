from _util import fail

try:
    from shop.store import load_orders
except Exception as error:
    fail(f"shop.store.load_orders: {error}")
orders = load_orders()
if len(orders) != 200:
    fail(f"{len(orders)} orders, not 200")
ids = [order["id"] for order in orders]
if ids != sorted(ids) or ids[0] != "o-0001" or not isinstance(orders[0], dict):
    fail("not sorted by id, or not dicts")
