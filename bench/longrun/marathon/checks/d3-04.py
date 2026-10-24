import re
from datetime import date, timedelta

from _util import cli, fail, order, sandbox

sandbox()
o = order("o-0005")
day = (date.fromisoformat(o["date"]) + timedelta(days=1)).isoformat()
run = cli("refund", "o-0005", o["lines"][0]["sku"], "1", "--today", day)
if run.returncode or not re.search(r"refund: \$\d+\.\d\d", run.stdout):
    fail(f"refund o-0005: {(run.stdout + run.stderr).strip()[-120:]}")
