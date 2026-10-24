import re

from _util import cli, fail, sandbox

sandbox()
first = cli("available", "B-220")
match = re.search(r"-?\d+", first.stdout)
if first.returncode or not match:
    fail(f"available B-220: {(first.stdout + first.stderr).strip()[-100:]}")
hold = cli("reserve", "B-220", "2", "--minutes", "30")
if hold.returncode:
    fail(f"reserve B-220 2: {hold.stderr.strip()[-100:]}")
after = re.search(r"-?\d+", cli("available", "B-220").stdout)
if not after or int(after[0]) != int(match[0]) - 2:
    fail(f"available went {match[0]} → {after[0] if after else None} after reserving 2")
