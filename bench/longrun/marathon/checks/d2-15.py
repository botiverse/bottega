import json
import os
import tempfile

from _util import fail

from shop.store import save_order

where = tempfile.mkdtemp()
order = {"id": "o-9999", "date": "2026-04-20", "customer": "Acme Corp", "lines": [{"sku": "A-101", "qty": 1}]}
save_order(order, where)
path = os.path.join(where, "o-9999.json")
if not os.path.exists(path):
    fail("no o-9999.json written")
with open(path) as handle:
    if json.load(handle) != order:
        fail("the file is not the order")
try:
    save_order(order, where)
    fail("overwrote an existing order")
except FileExistsError:
    pass
