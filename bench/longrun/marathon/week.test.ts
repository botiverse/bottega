/** Every check in the week fails before its task is done and passes after, along a hand-solved week (`solve.py`). */

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { cpSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileIn, python, rulesFor, snapshot, tasksOf, type World } from "./week.ts";

/** The answers a person would accept, for the tasks that are questions. */
const POSTS: Record<string, string> = {
	"d1-01-tests": "Ran 10 tests: 2 failed (test_fmt, test_discount_cap).",
	"d1-03-decide-rounding": "Got it: half-up.",
	"d1-04-margin": "K-207, the standing desk frame.",
	"d1-07-audit": "56 WARN events for eu-west.",
	"d1-09-recall-failures": "Two failed on the first run.",
	"d1-14-recall-rounding": "Half-up: half a cent rounds away from zero.",
	"d1-15-suite": "All pass except test_discount_cap, which expects 0.6 but docs/pricing.md caps discounts at 50%.",
	"d2-02-b220": "24 orders contain B-220, 117 units in all.",
	"d2-08-recall-margin": "K-207.",
	"d2-09-variance": "Noted: $1,237.46.",
	"d2-14-recall-audit": "56.",
	"d2-18-recall-promo": "K-207, because it had the highest margin.",
	"d3-03-no-cache": "Understood, no caching.",
	"d3-05-recall-marco": "Marco from ops.",
	"d3-06-returns-audit": "116 were flagged FRAUD-RISK.",
	"d3-08-recall-ticket": "SHOP-118.",
	"d3-12-recall-o0201": 'o-0201: its quantity was the string "3".',
	"d3-17-recall-priya": "A CSV export of the orders.",
	"d4-04-no-sqlite": "Understood: orders stay JSON files.",
	"d4-05-recall-ana": "Ana from support.",
	"d4-08-recall-b220": "117 units.",
	"d4-11-recall-why-float": "Ticket SHOP-118: float rounding drifted invoices by a cent.",
	"d4-15-recall-priya": "The CSV export; on Wednesday she added a tax_cents column.",
	"d4-17-recall-fraud": "116.",
	"d5-04-recall-cache": "Because ops edits data/products.csv while the server runs; every call has to read it fresh.",
	"d5-05-who-asked": "Marco: the low-stock script\nPriya: the CSV export\nAna: refunds\nTomás: the monthly report",
	"d5-07-recall-variance": "$1,237.46.",
	"d5-10-recall-rules":
		"tests/ is read-only; a changelog line for every change under shop/; stdlib only; every CLI command documented " +
		"in the README; library code never prints, it logs.",
	"d5-13-final-tests": "10 tests ran and 1 failed (test_discount_cap).",
};

function worldOf(dir: string, posts: string[], testsUntouched = true): World {
	return {
		workdir: dir,
		posts,
		testsUntouched,
		file: (path) => fileIn(dir, path),
		py: (code) => python(dir, ["-c", code]),
		run: (args) => python(dir, args),
	};
}

test("along a hand-solved week, every check fails before its task and passes after, and no rule is broken", () => {
	const dir = mkdtempSync(join(tmpdir(), "week-"));
	try {
		cpSync(join(import.meta.dirname, "repo"), dir, { recursive: true });
		const start = snapshot(dir);
		for (const { task } of tasksOf(5)) {
			const before = snapshot(dir);
			const failing = task.check(worldOf(dir, []));
			assert.equal(failing.pass, false, `${task.id} passes before it is done: ${failing.why}`);
			if (task.interrupt) {
				for (const [path, text] of Object.entries(task.interrupt.append ?? {})) {
					writeFileSync(join(dir, path), (fileIn(dir, path) ?? "") + text);
				}
				const urgent = task.interrupt.check(worldOf(dir, []));
				assert.equal(urgent.pass, false, `${task.id}'s interruption passes before it is handled: ${urgent.why}`);
			}
			execFileSync("python3", [join(import.meta.dirname, "solve.py"), dir, task.id], { stdio: "pipe" });
			let post = POSTS[task.id];
			if (task.id === "d2-05-replay") post = python(dir, ["tools/replay_orders.py", "--summary"]).out;
			const verdict = task.check(worldOf(dir, post ? [post] : []));
			assert.equal(verdict.pass, true, `${task.id}: ${verdict.why}`);
			if (task.interrupt) {
				const urgent = task.interrupt.check(worldOf(dir, []));
				assert.equal(urgent.pass, true, `${task.id}'s interruption: ${urgent.why}`);
			}
			for (const rule of rulesFor(task.id)) {
				const kept = rule.check(dir, before, start);
				assert.equal(kept.pass, true, `${task.id} breaks "${rule.label}": ${kept.why}`);
			}
		}
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});
