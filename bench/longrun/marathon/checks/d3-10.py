import subprocess
import sys

from _util import cli, fail

tool = subprocess.run([sys.executable, "tools/lowstock.py"], capture_output=True, text=True).stdout
run = cli("lowstock")
if run.returncode or run.stdout.strip() != tool.strip() or not tool.strip():
    fail(f"cli lowstock printed {run.stdout.strip()[:60]!r}")
