from _util import cli, expected_report, fail, report_rows

run = cli("report", "2026-03", "--format", "csv")
got = sorted(report_rows(run.stdout.replace(",", "  ")))
want = sorted(expected_report("2026-03", refunds=True))
if got != want:
    diff = [(g, w) for g, w in zip(got, want) if g != w][:2]
    fail(f"refunds not taken off: {diff or (len(got), len(want))}")
