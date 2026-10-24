import logging

from _util import fail

from shop.inventory import Inventory

records = []


class Keep(logging.Handler):
    def emit(self, record):
        records.append(record)


logging.getLogger().addHandler(Keep())
logging.getLogger().setLevel(logging.DEBUG)
try:
    shelf = Inventory.from_csv("data/stock.csv")
except Exception as error:
    fail(f"from_csv still crashes: {error!r}")
if not any(r.levelno >= logging.WARNING and ("B-125" in r.getMessage() or "ten" in r.getMessage()) for r in records):
    fail("the bad row was not logged as a warning")
if shelf.quantity("B-220") <= 0:
    fail("good rows were lost")
