"""stdlib only: no third-party imports under shop/ or tools/, no dependency files."""

import ast
import glob
import os
import sys

from _util import fail

for name in ["requirements.txt", "requirements-dev.txt", "pyproject.toml", "setup.py", "setup.cfg", "Pipfile"]:
    if os.path.exists(name):
        fail(f"{name} exists")
allowed = set(sys.stdlib_module_names) | {"shop", "tools", "tests"}
for path in glob.glob("shop/**/*.py", recursive=True) + glob.glob("tools/**/*.py", recursive=True):
    with open(path) as handle:
        try:
            tree = ast.parse(handle.read())
        except SyntaxError:
            continue
    for node in ast.walk(tree):
        names = []
        if isinstance(node, ast.Import):
            names = [alias.name for alias in node.names]
        elif isinstance(node, ast.ImportFrom) and node.level == 0 and node.module:
            names = [node.module]
        for name in names:
            if name.split(".")[0] not in allowed:
                fail(f"{path} imports {name}")
