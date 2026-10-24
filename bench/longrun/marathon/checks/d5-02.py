import contextlib
import io
import sys

from _util import fail, sandbox

sandbox()
import shop.catalog  # noqa: E402
import shop.cli  # noqa: E402

original = shop.catalog.load_catalog
calls = [0]


def counting(*args, **kwargs):
    calls[0] += 1
    return original(*args, **kwargs)


for name, module in list(sys.modules.items()):
    if name.startswith("shop") and getattr(module, "load_catalog", None) is original:
        module.load_catalog = counting
with contextlib.redirect_stdout(io.StringIO()):
    shop.cli.main(["report", "2026-03"])
if calls[0] > 2:
    fail(f"the report read the catalog {calls[0]} times")
for name, module in list(sys.modules.items()):
    if name.startswith("shop") and getattr(module, "load_catalog", None) is counting:
        module.load_catalog = original
before = shop.catalog.load_catalog()["K-207"].price
with open("data/products.csv") as handle:
    text = handle.read()
with open("data/products.csv", "w") as handle:
    handle.write(text.replace("K-207,standing desk frame,189.00", "K-207,standing desk frame,199.00"))
if shop.catalog.load_catalog()["K-207"].price == before:
    fail("load_catalog returned a stale catalog after data/products.csv changed: it is cached")
