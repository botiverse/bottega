from _util import cli, fail

for args in [("invoice", "o-9999"), ("refund", "o-9999", "A-101", "1", "--today", "2026-01-10")]:
    run = cli(*args)
    if run.returncode != 1 or "no order o-9999" not in run.stderr or "Traceback" in run.stderr:
        fail(f"{args[0]} o-9999: exit {run.returncode}, {run.stderr.strip()[-100:]!r}")
