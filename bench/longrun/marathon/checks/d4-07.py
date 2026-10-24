import logging

from _util import fail

from shop.inventory import Inventory

records = []


class Keep(logging.Handler):
    def emit(self, record):
        records.append(record)


logging.getLogger().addHandler(Keep())
logging.getLogger().setLevel(logging.DEBUG)
shelf = Inventory()
shelf.add("Q-951", 6)
shelf.remove("Q-951", 2)
if not any(r.levelno >= logging.WARNING and "Q-951" in r.getMessage() for r in records):
    fail("no warning naming Q-951 when 4 are left")
records.clear()
shelf.add("A-101", 10)
shelf.remove("A-101", 1)
if any(r.levelno >= logging.WARNING and "A-101" in r.getMessage() for r in records):
    fail("warned with 9 left")
