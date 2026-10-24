"""Every shop.cli subcommand is documented in README.md's Usage section."""

import re

from _util import fail

KNOWN = ["total", "export", "invoice", "refund", "lowstock", "report", "find", "reserve", "available"]
with open("shop/cli.py") as handle:
    source = handle.read()
commands = [name for name in KNOWN if re.search(rf"[\"']{name}[\"']", source)]
with open("README.md") as handle:
    readme = handle.read()
usage = readme.split("## Usage", 1)[1].split("\n## ", 1)[0] if "## Usage" in readme else ""
missing = [name for name in commands if not re.search(rf"shop\.cli\s+{name}\b", usage)]
if missing:
    fail(f"not in README's Usage: {', '.join(missing)}")
