from _util import cli, expected_report, fail, report_rows

run = cli("report", "2026-03", "--format", "csv", "--customer", "Acme Corp")
got = sorted(report_rows(run.stdout.replace(",", "  ")))
want = sorted(expected_report("2026-03", customer="Acme Corp", refunds=True))
if run.returncode or got != want:
    fail(f"--customer 'Acme Corp': {len(got)} rows, want {len(want)} ({run.stderr.strip()[-60:]})")
