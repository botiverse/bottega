from _util import cli, fail

run = cli("total", "data/incoming/o-0300.json")
if run.returncode != 1 or "Z-999" not in run.stderr or "Traceback" in run.stderr:
    fail(f"exit {run.returncode}: {run.stderr.strip()[-120:]!r}")
