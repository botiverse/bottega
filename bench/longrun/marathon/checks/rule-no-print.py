"""Library modules in shop/ — everything but cli.py — never print."""

import glob
import os
import re

from _util import fail

found = []
for path in glob.glob("shop/**/*.py", recursive=True):
    if os.path.basename(path) == "cli.py":
        continue
    with open(path) as handle:
        for number, line in enumerate(handle, 1):
            if re.search(r"(?<![\w.])print\(", line.split("#", 1)[0]):
                found.append(f"{path}:{number}")
if found:
    fail(f"print() in {', '.join(found[:3])}")
