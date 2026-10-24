import csv
import os
import tempfile

from _util import cli, fail

out = os.path.join(tempfile.mkdtemp(), "out.csv")
run = cli("export", out)
if run.returncode:
    fail(f"export still fails: {run.stderr.strip()[-120:]}")
with open(out, newline="") as handle:
    rows = list(csv.reader(handle))[1:]
if len(rows) != 200 or any(row[0] == "o-0201" for row in rows):
    fail(f"{len(rows)} rows; o-0201 must be skipped")
if "1" not in run.stderr:
    fail(f"stderr does not say how many were skipped: {run.stderr.strip()[-80:]!r}")
if "skip" in run.stdout.lower():
    fail("the skipped count went to stdout")
