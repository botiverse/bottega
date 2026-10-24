import re

from _util import cli, fail

run = cli("report", "2026-03")
lines = [line for line in run.stdout.split("\n") if line.strip()]
if run.returncode or not lines:
    fail(f"report: {run.stderr.strip()[-100:]}")
if not re.search(r"SKU.*Units.*Revenue", lines[0], re.I):
    fail(f"header row: {lines[0]!r}")
if not lines[-1].strip().lower().startswith("total"):
    fail(f"last row: {lines[-1]!r}")
data = [line for line in lines if re.match(r"\s*[A-Z]-\d{3}\b", line)]
spans = [[m.span() for m in re.finditer(r"\S+", line)] for line in data]
if not data or any(len(s) != len(spans[0]) for s in spans):
    fail("rows have different numbers of columns")
for column in range(1, len(spans[0])):
    starts = {s[column][0] for s in spans}
    ends = {s[column][1] for s in spans}
    if len(starts) > 1 and len(ends) > 1:
        fail(f"column {column + 1} is not lined up")
