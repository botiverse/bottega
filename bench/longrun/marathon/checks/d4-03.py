from _util import cli, expected_report, fail, report_rows

run = cli("report", "2026-03")
got = report_rows(run.stdout)
want = expected_report("2026-03")
if run.returncode or [row[0] for row in got] != [row[0] for row in want]:
    fail(f"SKUs {[r[0] for r in got][:4]}…, want {[r[0] for r in want][:4]}… ({run.stderr.strip()[-60:]})")
if got != want:
    fail(f"units or revenue differ: {got[:2]} vs {want[:2]}")
