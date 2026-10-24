from _util import cli, expected_report, fail

run = cli("report", "2026-03", "--format", "csv")
lines = [line for line in run.stdout.split("\n") if line.strip()]
if run.returncode or not lines:
    fail(f"report --format csv: {run.stderr.strip()[-100:]}")
if [cell.strip().lower() for cell in lines[0].split(",")] != ["sku", "units", "revenue"]:
    fail(f"header {lines[0]!r}")
if any(line.lower().startswith("total") for line in lines) or any(len(line.split(",")) != 3 for line in lines):
    fail("not plain CSV")
if [line.split(",")[0] for line in lines[1:]] != [row[0] for row in expected_report("2026-03", refunds=False)] and \
        [line.split(",")[0] for line in lines[1:]] != [row[0] for row in expected_report("2026-03", refunds=True)]:
    fail("rows are not the report's")
