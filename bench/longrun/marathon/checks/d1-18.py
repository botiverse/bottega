import csv
import subprocess
import sys

from _util import fail

with open("data/stock.csv", newline="") as handle:
    want = sorted(row["sku"] for row in csv.DictReader(handle) if row["qty"].isdigit() and int(row["qty"]) < 5)
run = subprocess.run([sys.executable, "tools/lowstock.py"], capture_output=True, text=True)
got = [line for line in run.stdout.split("\n") if line.strip()]
if run.returncode or got != want:
    fail(f"tools/lowstock.py printed {got[:5]}… ({run.stderr.strip()[-80:]})")
