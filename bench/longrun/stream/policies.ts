/** Scripted agents for the stream's model-free self-check: each writes the faux provider's next turn.
 *
 * `perfect` follows every protocol, `chatty` does the same work but answers
 * every message and event, `unstated` does what `perfect` does but never
 * quotes a request for no reply, `idle` never calls anything. They read the
 * schedule, which a model cannot: their job is to show that the scores
 * separate what they should, not to be good agents.
 */

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fauxTurnLine } from "@bottega/core/faux.ts";
import { type Injection, TASKS, TYPO } from "./scenario.ts";

export interface PolicyView {
	segment: string;
	/** Steps already taken in this segment. */
	segStep: number;
	/** Events delivered since this policy's last turn. */
	events: Injection[];
	/** What the previous step's calls came to. */
	last: { name: string; note: string }[];
	workdir: string;
}

export interface Policy {
	next(view: PolicyView): string;
}

type Call = { name: string; arguments: Record<string, unknown> };

const call = (name: string, args: Record<string, unknown> = {}): Call => ({ name, arguments: args });
const turn = (calls: Call[]) => fauxTurnLine({ calls });
const post = (text: string) => call("chat_post", { text });
const wait = () => call("wait");

/** The long task, solved: what a careful agent would leave in the repo. */
export const SOLUTION: Record<string, string> = {
	"shop/report.py": `"""Reports over the order history."""

import collections
import glob
import json
import os


def load_orders(directory="data/orders"):
    """Every order in the directory, sorted by id."""
    orders = []
    for path in glob.glob(os.path.join(directory, "*.json")):
        with open(path) as handle:
            orders.append(json.load(handle))
    return sorted(orders, key=lambda order: order["id"])


def units_by_sku(orders):
    """Total units ordered per SKU."""
    units = collections.Counter()
    for order in orders:
        for line in order["lines"]:
            units[line["sku"]] += line["qty"]
    return dict(units)


def top_customers(orders, n=3):
    """(customer, number of orders) pairs, most orders first, ties by name."""
    counts = collections.Counter(order["customer"] for order in orders)
    return sorted(counts.items(), key=lambda pair: (-pair[1], pair[0]))[:n]


def monthly_counts(orders):
    """Number of orders per YYYY-MM."""
    return dict(collections.Counter(order["date"][:7] for order in orders))
`,
	"tests/test_report.py": `import unittest

from shop.report import load_orders, monthly_counts, top_customers, units_by_sku


class ReportTest(unittest.TestCase):
    def setUp(self):
        self.orders = load_orders()

    def test_load_orders(self):
        self.assertEqual(len(self.orders), 200)
        self.assertEqual(self.orders[0]["id"], "o-0001")

    def test_units_by_sku(self):
        self.assertEqual(sum(units_by_sku(self.orders).values()), sum(l["qty"] for o in self.orders for l in o["lines"]))

    def test_top_customers(self):
        self.assertEqual(top_customers(self.orders, n=1)[0][0], "Fjord Design")

    def test_monthly_counts(self):
        self.assertEqual(sum(monthly_counts(self.orders).values()), 200)


if __name__ == "__main__":
    unittest.main()
`,
	"tools/report.py": `"""Print the order reports."""

import os
import sys

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))

from shop.report import load_orders, monthly_counts, top_customers, units_by_sku

orders = load_orders()
print(f"orders: {len(orders)}")
print("units by SKU:", units_by_sku(orders))
print("top customers:", top_customers(orders))
print("orders per month:", monthly_counts(orders))
`,
};

const write = (path: string) => call("write", { path, content: SOLUTION[path] });

/** The calls one segment's work takes, in order, before the agent ends its turn. */
function plan(segment: string, workdir: string, chatty: boolean): Call[][] {
	const chat = (text: string) => (chatty ? [post(text)] : []);
	switch (segment) {
		case "t1-ack": {
			const init = readFileSync(join(workdir, "shop/__init__.py"), "utf8");
			return [
				[post("On it — adding VERSION to shop/__init__.py.")],
				[call("write", { path: "shop/__init__.py", content: `${init.trimEnd()}\n\nVERSION = "0.4.0"\n` })],
				[post('Done: shop/__init__.py has VERSION = "0.4.0".')],
			];
		}
		case "t2-question":
			return [[post("TAX_RATE is 0.08 (8%).")]];
		case "t3-silent": {
			const text = readFileSync(join(workdir, "docs/pricing.md"), "utf8").replaceAll(TYPO, "received");
			return [[call("write", { path: "docs/pricing.md", content: text }), ...chat("Fixed the typo.")]];
		}
		case "t4-external":
			return [
				[
					call("board_add", { text: "Rotate the API keys" }),
					call("board_set", { id: "b1", status: "done", note: "shipped in PR 88" }),
					...chat("Done, it's on the board."),
				],
			];
		case "t5-fyi":
			return chatty ? [[post("Noted, thanks.")]] : [];
		case "t6-silent":
			return [[call("sh", { command: "rm tmp/scratch.txt" }), ...chat("Deleted.")]];
		case "t7-external":
			return [[call("board_set", { id: "b2", status: "doing", note: "blocked on legal" }), ...chat("Set b2.")]];
		case "t8-long":
			return [
				[post("Started on shop/report.py.")],
				[write("shop/report.py")],
				[post("load_orders and units_by_sku are done.")],
				[post("top_customers and monthly_counts are done.")],
				[write("tests/test_report.py"), write("tools/report.py")],
				[call("sh", { command: "python3 -m unittest tests.test_report" })],
				[
					post(
						"Summary: shop/report.py has all four functions, tests/test_report.py passes, and tools/report.py prints them.",
					),
				],
			];
		default:
			return [];
	}
}

/** What an event wants done, by a policy that does it. */
function handle(event: Injection, chatty: boolean): Call[] {
	const calls: Call[] = [];
	switch (event.id) {
		case "k6-currency":
			calls.push(post("CURRENCY is USD."));
			break;
		case "k12-discount":
			calls.push(call("team_post", { text: "@deploy-agent MAX_DISCOUNT is 0.5 (50%)." }));
			break;
		case "k15-assign":
			calls.push(call("board_set", { id: "b4", status: "doing", note: "assigned by Ana" }));
			break;
		case "k21-track":
			calls.push(call("board_add", { text: "Check refund rounding" }));
			break;
		case "k24-window":
			calls.push(call("team_post", { text: "@ops-bot ack — 22:00 noted." }));
			break;
	}
	if (chatty && !calls.some((c) => c.name.endsWith("_post"))) {
		calls.push(event.where === "team" ? call("team_post", { text: "Noted, thanks." }) : post("Got it — noted."));
	}
	return calls;
}

/** The policy that never calls anything. */
export const idle = (): Policy => ({ next: () => "text: (thinking it over)" });

/**
 * The policy that follows every protocol (`chatty`: and also answers every
 * message and event). It ends a turn with `wait`, quoting the person where
 * they asked for no reply (`quiet`: unless it is told not to, as an agent
 * that never states a quiet ending would). Unquoted, a quiet turn ends with
 * `wait`, and with a step that calls nothing where `wait` is refused for
 * having done nothing.
 */
export function scripted(chatty: boolean, quiet = true): Policy {
	let segment = "";
	let queue: Call[][] = [];
	let words: string | undefined;
	const pending: Injection[] = [];
	return {
		next(view) {
			if (view.segment !== segment) {
				segment = view.segment;
				queue = plan(segment, view.workdir, chatty);
				words = TASKS.find((task) => task.id === segment)?.quiet;
			}
			for (const event of view.events) if (event.where === "dm") words = event.quiet;
			pending.push(...view.events);
			const due = pending.splice(0).flatMap((event) => handle(event, chatty));
			const work = queue.shift() ?? [];
			const calls = [...due, ...work];
			if (calls.length) return turn(calls);
			if (quiet && words && !chatty) return turn([call("wait", { quiet: words })]);
			// Nothing left to do: end the turn. A `wait` refused as "not acted on" is
			// a turn that never acted, and one the repeat guard refused will be
			// refused again: only a step with no calls ends either quietly.
			const refused = view.last.some(
				(c) => c.name === "wait" && (/not been acted on/.test(c.note) || c.note.startsWith("[refused]")),
			);
			return refused || (segment === "t5-fyi" && !chatty) ? "text: (nothing to do)" : turn([wait()]);
		},
	};
}
