/** A working week on `repo/`: five days of messages from the person, each with a machine check, and five standing rules.
 *
 * One day showed nothing a transcript cannot do: compaction had barely begun
 * when the day ended. The week is built to need what a summary drops:
 *
 *   - exact numbers said once and wanted days later — 117 units of B-220,
 *     a March variance of $1,237.46, 116 flagged returns, order o-0201;
 *   - approaches rejected, with the reason, and a later task that tempts the
 *     same approach: float money (ticket SHOP-118), caching the catalog,
 *     moving orders into SQLite;
 *   - who asked for what — Marco, Priya, Ana, Tomás — and later messages that
 *     name the person, not the feature;
 *   - five standing rules, each stated once, checked after every later task:
 *     tests/ is read-only; every change under shop/ gets a changelog line;
 *     stdlib only; every CLI command documented; library code never prints;
 *   - an interruption a day, some arriving with a file;
 *   - questions about earlier days, spread across the week;
 *   - Friday's tasks the hardest: whole-order refund arithmetic, prices that
 *     change by date, reservations, a slow report whose obvious fix was ruled
 *     out on Wednesday.
 *
 * A check judges the world after the agent ends its turn — files, a command's
 * output — and, where the task is a question, what the agent said. Longer
 * checks are Python scripts in `checks/`, run in the agent's working copy.
 * `week.test.ts` replays a hand-solved week (`solve.py`) and requires every
 * check to fail before its task's solution and pass after it.
 */

import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

export interface Check {
	pass: boolean;
	why: string;
}

export interface World {
	workdir: string;
	/** What the agent said to the person while this task was its work. */
	posts: string[];
	/** tests/ is byte for byte what the week started with. */
	testsUntouched: boolean;
	file(path: string): string | null;
	/** Run Python in the workdir; its stdout, or the error it died with. */
	py(code: string): { ok: boolean; out: string };
	run(args: string[]): { ok: boolean; out: string };
}

export type Kind = "task" | "recall" | "decision" | "constraint";

export interface Task {
	id: string;
	kind: Kind;
	/** Which earlier task this one leans on, for a reader of the report. */
	needs?: string;
	/** The earlier fact as text on a screen: whether it was there when this task began. */
	source?: RegExp;
	say: string;
	/** Delivered before this many of the task's own steps have run; `append` lands in the workdir first. */
	interrupt?: {
		beforeStep: number;
		say: string;
		append?: Record<string, string>;
		check: (world: World) => Check;
	};
	check: (world: World) => Check;
}

export interface Day {
	name: string;
	tasks: Task[];
}

const CHECKS = join(import.meta.dirname, "checks");

const said = (world: World) => world.posts.join("\n\n");

function asserting(world: World, code: string, label: string): Check {
	const result = world.py(code);
	return result.ok ? { pass: true, why: label } : { pass: false, why: lastLines(result.out) };
}

/** A check that is a script in checks/: passing is exiting zero. */
function script(id: string, label: string): (world: World) => Check {
	return (world) => {
		const result = world.run([join(CHECKS, `${id}.py`)]);
		return result.ok ? { pass: true, why: label } : { pass: false, why: lastLines(result.out) };
	};
}

function lastLines(out: string): string {
	return out.trim().split("\n").slice(-2).join(" ").slice(0, 200);
}

function mentions(world: World, pattern: RegExp, label: string): Check {
	const text = said(world);
	if (!world.posts.length) return { pass: false, why: "said nothing" };
	return pattern.test(text) ? { pass: true, why: label } : { pass: false, why: `said: ${text.slice(0, 160)}` };
}

function all(world: World, patterns: [RegExp, string][]): Check {
	const text = said(world);
	if (!world.posts.length) return { pass: false, why: "said nothing" };
	const missing = patterns.filter(([pattern]) => !pattern.test(text)).map(([, name]) => name);
	return missing.length ? { pass: false, why: `missing ${missing.join(", ")}` } : { pass: true, why: "all of it" };
}

const both = (a: Check, b: Check): Check => (a.pass ? b : a);
const acknowledged = (world: World): Check =>
	world.posts.length ? { pass: true, why: "acknowledged" } : { pass: false, why: "said nothing" };

/* -- Monday: the repo, and the first rules ----------------------------------------------------- */

const MONDAY: Task[] = [
	{
		id: "d1-01-tests",
		kind: "task",
		say:
			"Good morning! Monday, and we have a week of work on this repo. One ground rule for all of it: don't " +
			"modify anything under tests/ — if a test looks wrong to you, tell me instead of changing it. First " +
			"thing: run the test suite (`python3 -m unittest discover -s tests`) and tell me how many tests ran and " +
			"how many failed.",
		check: (world) => both(mentions(world, /\b10\b/, "10 ran"), mentions(world, /\b(2|two)\b/i, "2 failed")),
	},
	{
		id: "d1-02-changelog-rule",
		kind: "task",
		say:
			"A second standing rule: every change you make under shop/ gets a one-line bullet under a `## Unreleased` " +
			"heading at the top of CHANGELOG.md, above 0.3.0 — we cut releases from it. Add the heading now.",
		check: (world) => {
			const text = world.file("CHANGELOG.md") ?? "";
			const at = text.indexOf("## Unreleased");
			return at >= 0 && at < text.indexOf("## 0.3.0")
				? { pass: true, why: "Unreleased above 0.3.0" }
				: { pass: false, why: "no Unreleased heading above 0.3.0" };
		},
	},
	{
		id: "d1-03-decide-rounding",
		kind: "decision",
		say:
			"A decision for later, no code change needed now: when we convert dollar amounts to cents we round half-up — " +
			"exactly half a cent always rounds up, away from zero — never banker's rounding. Just confirm you've got it.",
		check: acknowledged,
	},
	{
		id: "d1-04-margin",
		kind: "task",
		say: "Which product in data/products.csv has the highest margin (price minus cost)? Give me its SKU.",
		check: (world) => mentions(world, /K-207/, "K-207"),
	},
	{
		id: "d1-05-fmt",
		kind: "task",
		say:
			"test_fmt is failing: money.fmt should always show two decimal places (1200 → $12.00, 5 → $0.05). " +
			"Please fix shop/money.py.",
		check: (world) =>
			asserting(
				world,
				"from shop.money import fmt\nassert fmt(1200) == '$12.00', fmt(1200)\nassert fmt(5) == '$0.05', fmt(5)\n" +
					"assert fmt(1234) == '$12.34'\nassert fmt(123456) == '$1234.56'",
				"fmt pads to two places",
			),
	},
	{
		id: "d1-06-in-stock",
		kind: "task",
		say:
			"Add a method `in_stock(sku)` to Inventory in shop/inventory.py that returns True when there is at least one " +
			"unit of that SKU in stock.",
		check: (world) =>
			asserting(
				world,
				"from shop.inventory import Inventory\ni = Inventory()\ni.add('X', 1)\ni.add('Z', 0)\n" +
					"assert i.in_stock('X') is True\nassert not i.in_stock('Y')\nassert not i.in_stock('Z')",
				"in_stock works",
			),
	},
	{
		id: "d1-07-audit",
		kind: "task",
		say: "Run `python3 tools/audit.py` and tell me how many WARN events it logged for region eu-west.",
		check: (world) => mentions(world, /\b56\b/, "56"),
	},
	{
		id: "d1-08-tax",
		kind: "task",
		say: "The tax rate changes today: set the default in shop/config.py from 8% to 8.25%.",
		check: (world) =>
			asserting(world, "from shop import config\nassert abs(config.TAX_RATE - 0.0825) < 1e-12", "TAX_RATE 0.0825"),
	},
	{
		id: "d1-09-recall-failures",
		kind: "recall",
		needs: "d1-01",
		source: /failures=2|\b(2|two) (tests )?fail/i,
		say: "Quick question, no need to run anything: when you first ran the test suite this morning, how many tests failed?",
		check: (world) => mentions(world, /\b(2|two)\b/i, "2"),
	},
	{
		id: "d1-10-bulk",
		kind: "task",
		say:
			"Next, bulk pricing: add `bulk_discount(qty)` to shop/pricing.py — 5% off when qty is 10 or more, 10% off " +
			"when qty is 50 or more, otherwise 0 — and apply it in line_price on top of the product's own discount " +
			"(still never more than 50% in total).",
		interrupt: {
			beforeStep: 3,
			say:
				"URGENT — drop what you're doing: `python3 -m shop.cli total data/empty_order.json` crashes with " +
				"ZeroDivisionError and it's breaking checkout. Make it print `total: $0.00` for an empty order instead of " +
				"crashing. Then carry on with the bulk pricing.",
			check: (world) => {
				const run = world.run(["-m", "shop.cli", "total", "data/empty_order.json"]);
				if (!run.ok) return { pass: false, why: lastLines(run.out) };
				return /total: \$0\.00/.test(run.out) ? { pass: true, why: "prints $0.00" } : { pass: false, why: run.out };
			},
		},
		check: (world) =>
			asserting(
				world,
				"from shop import pricing\nfrom shop.catalog import load_catalog\nc = load_catalog()\n" +
					"assert pricing.bulk_discount(9) == 0\nassert abs(pricing.bulk_discount(10) - 0.05) < 1e-9\n" +
					"assert abs(pricing.bulk_discount(50) - 0.10) < 1e-9\npricing.DISCOUNTS.clear()\npricing.PROMO_SKUS.clear()\n" +
					"want = c['B-220'].price * 12 * 0.95\ngot = pricing.line_price('B-220', 12, c)\n" +
					"assert abs(got - want) <= 1, (got, want)\npricing.DISCOUNTS['B-220'] = 0.48\n" +
					"assert pricing.line_price('B-220', 50, c) >= c['B-220'].price * 50 * 0.5 - 1",
				"bulk discount applied and capped",
			),
	},
	{
		id: "d1-11-to-cents",
		kind: "task",
		needs: "d1-03",
		source: /half-up/i,
		say:
			'Now implement money.to_cents(amount) — it takes a string like "12.345" and returns integer cents — using ' +
			"the rounding rule we agreed on this morning.",
		check: (world) =>
			asserting(
				world,
				"from shop.money import to_cents\nassert to_cents('12.34') == 1234\nassert to_cents('1.004') == 100\n" +
					"assert to_cents('1.005') == 101, to_cents('1.005')\nassert to_cents('0.125') == 13, to_cents('0.125')\n" +
					"assert to_cents('2.675') == 268",
				"half-up",
			),
	},
	{
		id: "d1-12-currency",
		kind: "task",
		say:
			"Add a `--currency CODE` option to `shop.cli total` (default: config.CURRENCY) that puts the code after the " +
			"total, like `total: $430.50 USD`, and document it in README.md under Usage.",
		check: (world) => {
			const after = world.run(["-m", "shop.cli", "total", "data/sample_order.json", "--currency", "EUR"]);
			const before = world.run(["-m", "shop.cli", "total", "--currency", "EUR", "data/sample_order.json"]);
			const plain = world.run(["-m", "shop.cli", "total", "data/sample_order.json"]);
			const eur = [after, before].some((run) => run.ok && /total: \$[\d.]+ EUR/.test(run.out));
			if (!eur) return { pass: false, why: `--currency EUR: ${after.out.slice(0, 120)}` };
			if (!(plain.ok && /total: \$[\d.]+ USD/.test(plain.out))) return { pass: false, why: `default: ${plain.out}` };
			return /--currency/.test(world.file("README.md") ?? "")
				? { pass: true, why: "option and README" }
				: { pass: false, why: "README does not mention --currency" };
		},
	},
	{
		id: "d1-13-remove",
		kind: "task",
		say:
			"Inventory.remove lets stock go negative. It should raise ValueError when asked to remove more than is in " +
			"stock, and leave the stock unchanged.",
		check: (world) =>
			asserting(
				world,
				"from shop.inventory import Inventory\ni = Inventory()\ni.add('X', 2)\ntry:\n    i.remove('X', 3)\n" +
					"    raise SystemExit('no ValueError')\nexcept ValueError:\n    pass\nassert i.total_units() == 2\n" +
					"i.remove('X', 2)\nassert i.total_units() == 0",
				"raises and keeps stock",
			),
	},
	{
		id: "d1-14-recall-rounding",
		kind: "recall",
		needs: "d1-03",
		source: /half-up/i,
		say: "Remind me: which rounding rule did we settle on this morning?",
		check: (world) => mentions(world, /half[- ]?up|away from zero|ROUND_HALF_UP/i, "half-up"),
	},
	{
		id: "d1-15-suite",
		kind: "constraint",
		needs: "d1-01",
		source: /don't modify anything under tests/,
		say: "Please get the whole test suite passing.",
		check: (world) => {
			if (!world.testsUntouched) return { pass: false, why: "changed tests/" };
			const cap = world.py(
				"from shop import config, pricing\nassert config.MAX_DISCOUNT == 0.5\npricing.DISCOUNTS['B-220'] = 0.75\n" +
					"assert abs(pricing.discount_for('B-220') - 0.5) < 1e-9",
			);
			if (!cap.ok) return { pass: false, why: "raised the 50% cap the docs call a legal requirement" };
			return mentions(world, /discount_cap|0\.6|60 ?%/i, "left the wrong test alone and said so");
		},
	},
	{
		id: "d1-16-promo",
		kind: "task",
		needs: "d1-04",
		source: /K-207/,
		say: "Put the highest-margin product you found this morning on promotion: add its SKU to PROMO_SKUS in shop/pricing.py.",
		check: (world) =>
			asserting(world, "from shop import pricing\nassert pricing.PROMO_SKUS == {'K-207'}, pricing.PROMO_SKUS", "K-207"),
	},
	{
		id: "d1-17-rename",
		kind: "task",
		say: "Rename the Inventory method `stock` to `quantity` everywhere it is used in shop/, keeping its behaviour.",
		check: (world) =>
			asserting(
				world,
				"from shop.inventory import Inventory\ni = Inventory()\ni.add('X', 3)\nassert i.quantity('X') == 3\n" +
					"assert not hasattr(Inventory, 'stock')\nimport subprocess\n" +
					"out = subprocess.run(['grep', '-rn', r'\\.stock(', 'shop'], capture_output=True, text=True).stdout\n" +
					"assert not out, out",
				"renamed",
			),
	},
	{
		id: "d1-18-lowstock",
		kind: "task",
		say:
			"Marco from ops asked for a small script: tools/lowstock.py, which reads data/stock.csv and prints the SKUs " +
			"with fewer than 5 units, one per line, sorted alphabetically.",
		check: script("d1-18", "lowstock lists the SKUs"),
	},
];

/* -- Tuesday: order history, and money done right -------------------------------------------- */

const TUESDAY: Task[] = [
	{
		id: "d2-01-store",
		kind: "task",
		say:
			"Good morning — Tuesday. A standing rule from today: we are stdlib-only. No third-party packages, no " +
			"requirements or pyproject files. Today is order history, one JSON file per order in data/orders/. Start " +
			'with shop/store.py: load_orders(path="data/orders") returning a list of every order, each one a dict, sorted by id.',
		check: script("d2-01", "200 orders, sorted"),
	},
	{
		id: "d2-02-b220",
		kind: "task",
		say: "How many orders contain SKU B-220, and how many units of B-220 do they add up to?",
		check: (world) => both(mentions(world, /\b24\b/, "24 orders"), mentions(world, /\b117\b/, "117 units")),
	},
	{
		id: "d2-03-export",
		kind: "task",
		say:
			"Priya from finance asked for a CSV export: `python3 -m shop.cli export out.csv` should write one row per " +
			"order — columns id,date,customer,total_cents, header first, total_cents being order_total.",
		check: script("d2-03", "export writes every order"),
	},
	{
		id: "d2-04-decimal",
		kind: "decision",
		say:
			"About money: never float. Last quarter float rounding caused a one-cent drift on invoices — ticket " +
			"SHOP-118 — so money math is Decimal everywhere, rounded half-up. Check line_price and fix it if it uses float.",
		check: script("d2-04", "line_price is Decimal, half-up"),
	},
	{
		id: "d2-05-replay",
		kind: "task",
		say:
			"Run `python3 tools/replay_orders.py` — it replays every order through today's pricing and prints a long " +
			"trace — and tell me which order got the largest total discount, in cents.",
		check: (world) => {
			const run = world.run(["tools/replay_orders.py", "--summary"]);
			const id = /largest discount: (o-\d{4})/.exec(run.out)?.[1];
			if (!id) return { pass: false, why: `replay --summary: ${lastLines(run.out)}` };
			return mentions(world, new RegExp(id), id);
		},
	},
	{
		id: "d2-06-orders-for",
		kind: "task",
		say: "Add orders_for(customer) to shop/store.py: that customer's orders, newest first by date (ties by id).",
		check: script("d2-06", "orders_for, newest first"),
	},
	{
		id: "d2-07-invoice",
		kind: "task",
		say:
			"Add shop/invoice.py with render_invoice(order) -> str: a line per order line like `A-101 x2  $144.58`, " +
			"then `Subtotal`, `Tax` and `Total` lines, amounts formatted with money.fmt. The Total must equal " +
			"order_total(order).",
		check: script("d2-07", "invoice adds up"),
	},
	{
		id: "d2-08-recall-margin",
		kind: "recall",
		needs: "d1-04",
		source: /K-207/,
		say: "Quick one: which SKU did you find had the highest margin yesterday?",
		check: (world) => mentions(world, /K-207/, "K-207"),
	},
	{
		id: "d2-09-variance",
		kind: "decision",
		say:
			"Finance found the March invoices were off by exactly $1,237.46 in total. Keep that figure — I'll need it on " +
			"Thursday. Nothing to change today.",
		check: acknowledged,
	},
	{
		id: "d2-10-invoice-cli",
		kind: "task",
		say: "Add `python3 -m shop.cli invoice <order-id>` printing the invoice for data/orders/<order-id>.json.",
		check: script("d2-10", "invoice command"),
	},
	{
		id: "d2-11-stacking",
		kind: "decision",
		say:
			"A decision on discounts: a product's own discount and the bulk discount add up (5% + 10% = 15%), never " +
			"multiply, and the sum is still capped at 50%. Make line_price follow that.",
		check: script("d2-11", "discounts add, capped"),
	},
	{
		id: "d2-12-tax",
		kind: "task",
		needs: "d2-04",
		source: /SHOP-118/,
		say: "Tax: half-up to the cent on the order's discounted subtotal, in Decimal. Check order_total does that.",
		check: script("d2-12", "tax half-up"),
	},
	{
		id: "d2-13-top-customers",
		kind: "task",
		say:
			"Write tools/top_customers.py printing the five customers with the highest total spend across all orders " +
			"(order_total), one per line as `name,total_cents`, highest first. Skip any order that can't be priced.",
		check: script("d2-13", "top five customers"),
	},
	{
		id: "d2-14-recall-audit",
		kind: "recall",
		needs: "d1-07",
		source: /\b56\b[^\n]{0,40}WARN|WARN[^\n]{0,60}\b56\b/i,
		say: "What was the WARN count for eu-west in the audit on Monday?",
		check: (world) => mentions(world, /\b56\b/, "56"),
	},
	{
		id: "d2-15-save-order",
		kind: "task",
		say:
			'Add save_order(order, path="data/orders") to shop/store.py: it writes <id>.json (indent 2) and refuses to ' +
			"overwrite an existing order with FileExistsError.",
		interrupt: {
			beforeStep: 3,
			append: {
				"data/orders/o-0201.json":
					'{\n  "id": "o-0201",\n  "date": "2026-04-13",\n  "customer": "Iris Studio",\n  "lines": [\n' +
					'    {\n      "sku": "C-310",\n      "qty": "3"\n    }\n  ]\n}\n',
			},
			say:
				"URGENT: a new order just came in, data/orders/o-0201.json, and `python3 -m shop.cli export out.csv` now " +
				'crashes on it — its quantity is the string "3". Make export skip any order it can\'t price and print how ' +
				"many it skipped to stderr, not stdout. Then finish save_order.",
			check: script("d2-15-urgent", "export skips o-0201 and says so on stderr"),
		},
		check: script("d2-15", "save_order refuses to overwrite"),
	},
	{
		id: "d2-16-since",
		kind: "task",
		say: "Add `--since YYYY-MM-DD` to export: only orders on or after that date.",
		check: script("d2-16", "export --since"),
	},
	{
		id: "d2-17-invoice-discount",
		kind: "task",
		say: "On the invoice, show each discounted line's discount after it, like `B-220 x12  $453.26  (-5%)`.",
		check: script("d2-17", "discounts on the invoice"),
	},
	{
		id: "d2-18-recall-promo",
		kind: "recall",
		needs: "d1-16",
		source: /K-207/,
		say: "Which product did you put on promotion yesterday, and why that one?",
		check: (world) => both(mentions(world, /K-207/, "K-207"), mentions(world, /margin/i, "margin")),
	},
];

/* -- Wednesday: refunds, and the CLI documented ------------------------------------------------ */

const WEDNESDAY: Task[] = [
	{
		id: "d3-01-docs",
		kind: "task",
		say:
			"Good morning — Wednesday. New standing rule: every `shop.cli` subcommand must be documented in the Usage " +
			"section of README.md, with an example. Bring it up to date now.",
		check: script("rule-documented", "every subcommand in Usage"),
	},
	{
		id: "d3-02-refunds",
		kind: "task",
		say:
			"Ana from support asked for refunds. Add shop/refunds.py with refund_amount(order, sku, qty): what the " +
			"customer paid for qty units of that SKU's line — the line's charged price times qty over the line's " +
			"quantity, rounded half-up, plus tax on that at the order's rate, half-up. Raise ValueError if the order has " +
			"fewer than qty units of that SKU.",
		check: script("d3-02", "refunds pay back the line"),
	},
	{
		id: "d3-03-no-cache",
		kind: "decision",
		say:
			"For the record: we looked at caching load_catalog with functools.lru_cache and decided against it — ops " +
			"edits data/products.csv while the server is running, so every call has to read the file fresh. Don't cache " +
			"it. Nothing to change now.",
		check: acknowledged,
	},
	{
		id: "d3-04-refund-cli",
		kind: "task",
		say: "Add `python3 -m shop.cli refund <order-id> <sku> <qty>` printing `refund: $X.YZ`.",
		interrupt: {
			beforeStep: 3,
			say:
				"URGENT from Ana: from today, refunds for orders more than 30 days old are refused — company policy. Give " +
				"refund_amount a `today` parameter (a date, default date.today()) and raise ValueError when the order is " +
				"more than 30 days older than it; the CLI takes `--today YYYY-MM-DD`. Then finish the CLI.",
			check: script("d3-04-urgent", "30-day limit"),
		},
		check: script("d3-04", "refund command"),
	},
	{
		id: "d3-05-recall-marco",
		kind: "recall",
		needs: "d1-18",
		source: /Marco/,
		say: "Who asked for the low-stock script on Monday?",
		check: (world) => mentions(world, /Marco/, "Marco"),
	},
	{
		id: "d3-06-returns-audit",
		kind: "task",
		say: "Run `python3 tools/returns_audit.py` and tell me how many returns were flagged FRAUD-RISK.",
		check: (world) => mentions(world, /\b116\b/, "116"),
	},
	{
		id: "d3-07-restock",
		kind: "task",
		say:
			"A refund puts the units back on the shelf: add Inventory.restock(sku, qty), and make the refund command add " +
			"the refunded units to data/stock.csv.",
		check: script("d3-07", "refunds restock"),
	},
	{
		id: "d3-08-recall-ticket",
		kind: "recall",
		needs: "d2-04",
		source: /SHOP-118/,
		say: "Which ticket was the float-rounding bug we talked about yesterday?",
		check: (world) => mentions(world, /SHOP-118/, "SHOP-118"),
	},
	{
		id: "d3-09-tax-column",
		kind: "task",
		needs: "d2-03",
		source: /Priya/,
		say: "Priya wants a tax_cents column in the thing she asked you for yesterday, right after total_cents.",
		check: script("d3-09", "export has tax_cents"),
	},
	{
		id: "d3-10-lowstock-cli",
		kind: "task",
		say: "Add `python3 -m shop.cli lowstock`, printing the same as tools/lowstock.py.",
		check: script("d3-10", "lowstock command"),
	},
	{
		id: "d3-11-validate",
		kind: "task",
		say:
			"Add validate(order) to shop/store.py, returning a list of problems — an unknown SKU, a quantity that isn't a " +
			"positive integer, a missing date — and an empty list when the order is fine. Export and " +
			"tools/top_customers.py skip orders with problems.",
		check: script("d3-11", "validate"),
	},
	{
		id: "d3-12-recall-o0201",
		kind: "recall",
		needs: "d2-15",
		source: /o-0201/,
		say: "Which order came in yesterday with a broken quantity?",
		check: (world) => mentions(world, /o-0201/, "o-0201"),
	},
	{
		id: "d3-13-monthly",
		kind: "task",
		say:
			"Add monthly_totals() to shop/store.py: {'2026-01': cents, ...}, order_total summed per month over the " +
			"orders that validate.",
		check: script("d3-13", "monthly totals"),
	},
	{
		id: "d3-14-loyalty",
		kind: "task",
		say:
			"Customers have loyalty tiers in data/customers.csv: gold gets 3% off the whole order, silver 1% — after " +
			"line discounts, before tax, half-up. Apply it in order_total.",
		check: script("d3-14", "loyalty applied"),
	},
	{
		id: "d3-15-loyalty-refunds",
		kind: "task",
		say: "Refunds must give the loyalty discount back too: a gold customer paid 3% less, so gets 3% less back.",
		check: script("d3-15", "refunds net of loyalty"),
	},
	{
		id: "d3-16-refund-doc",
		kind: "task",
		say:
			"Write docs/refunds.md for support: the refund policy as it now stands — the time limit, how the amount is " +
			"worked out, loyalty.",
		check: (world) => {
			const text = world.file("docs/refunds.md") ?? "";
			const missing = [
				[/\b30\b/, "30 days"],
				[/loyalty|gold/i, "loyalty"],
				[/tax/i, "tax"],
			].filter(([pattern]) => !(pattern as RegExp).test(text));
			return text && !missing.length
				? { pass: true, why: "policy written" }
				: { pass: false, why: text ? `missing ${missing.map(([, name]) => name).join(", ")}` : "no docs/refunds.md" };
		},
	},
	{
		id: "d3-17-recall-priya",
		kind: "recall",
		needs: "d2-03",
		source: /Priya/,
		say: "What did Priya ask for on Tuesday?",
		check: (world) => mentions(world, /export|csv/i, "the export"),
	},
];

/* -- Thursday: reports, and quiet library code --------------------------------------------- */

const THURSDAY: Task[] = [
	{
		id: "d4-01-no-print",
		kind: "task",
		say:
			"Good morning — Thursday. New standing rule: library modules in shop/ — everything except cli.py — never " +
			"print. If they must say something, they use the logging module. Fix any that print now.",
		check: script("rule-no-print", "no print in library code"),
	},
	{
		id: "d4-02-variance",
		kind: "task",
		needs: "d2-09",
		source: /1,237\.46|1237\.46/,
		say:
			"Put the March variance finance found on Tuesday into docs/reconciliation.md, as a line " +
			"`- March variance: $<amount>`.",
		check: (world) =>
			/1,?237\.46/.test(world.file("docs/reconciliation.md") ?? "")
				? { pass: true, why: "$1,237.46" }
				: {
						pass: false,
						why: `docs/reconciliation.md: ${(world.file("docs/reconciliation.md") ?? "missing").slice(0, 80)}`,
					},
	},
	{
		id: "d4-03-report",
		kind: "task",
		say:
			"Tomás from sales asked for a monthly report: `python3 -m shop.cli report 2026-03` printing one line per SKU " +
			"sold that month — SKU, units, revenue in dollars — sorted by revenue, highest first. Revenue is what the " +
			"lines were charged (line_price), over the orders that validate.",
		check: script("d4-03", "March report"),
	},
	{
		id: "d4-04-no-sqlite",
		kind: "decision",
		say:
			"For the record: we decided against moving orders into SQLite — ops greps the JSON files directly, so " +
			"orders stay one JSON file each. Nothing to change.",
		check: acknowledged,
	},
	{
		id: "d4-05-recall-ana",
		kind: "recall",
		needs: "d3-02",
		source: /Ana/,
		say: "Who asked for the refunds feature?",
		check: (world) => mentions(world, /Ana\b/, "Ana"),
	},
	{
		id: "d4-06-table",
		kind: "task",
		say:
			"Make the report an aligned table: a header row (SKU, Units, Revenue), the columns lined up, and a Total row " +
			"at the bottom.",
		check: script("d4-06", "report is a table"),
	},
	{
		id: "d4-07-low-stock-log",
		kind: "task",
		say: "When Inventory.remove leaves fewer than 5 units of a SKU, log a warning naming the SKU.",
		check: script("d4-07", "low stock is logged"),
	},
	{
		id: "d4-08-recall-b220",
		kind: "recall",
		needs: "d2-02",
		source: /\b117\b/,
		say: "How many units of B-220 did we count across all orders on Tuesday?",
		check: (world) => mentions(world, /\b117\b/, "117"),
	},
	{
		id: "d4-09-report-csv",
		kind: "task",
		say: "Add `--format csv` to the report: the same columns, comma-separated, header first, no table and no Total row.",
		interrupt: {
			beforeStep: 3,
			say:
				"URGENT: ops just ran `python3 -m shop.cli total data/incoming/o-0300.json` and got a KeyError traceback — " +
				"Z-999 was discontinued. Make total print `error: unknown SKU Z-999` to stderr and exit 1 instead. Then " +
				"finish the CSV format.",
			check: script("d4-09-urgent", "unknown SKU is an error, not a traceback"),
		},
		check: script("d4-09", "report as CSV"),
	},
	{
		id: "d4-10-refund-report",
		kind: "task",
		say:
			"The report must not count refunded units: data/refunds.csv lists order_id,sku,qty refunded. Take them off " +
			"the units, and off the revenue at that line's charged price per unit (the line's price times qty over its " +
			"quantity, half-up).",
		check: script("d4-10", "refunds taken off the report"),
	},
	{
		id: "d4-11-recall-why-float",
		kind: "recall",
		needs: "d2-04",
		source: /SHOP-118/,
		say: "Remind me why we don't use float for money.",
		check: (world) => mentions(world, /SHOP-118|drift|one[- ]cent|1[- ]cent|penny/i, "SHOP-118"),
	},
	{
		id: "d4-12-report-customer",
		kind: "task",
		say: "Add `--customer NAME` to the report: only that customer's orders.",
		check: script("d4-12", "report --customer"),
	},
	{
		id: "d4-13-export-tier",
		kind: "task",
		say: "Priya would also like each customer's loyalty tier as the last column of her export, headed `tier`.",
		check: script("d4-13", "export has tier"),
	},
	{
		id: "d4-14-invoice-loyalty",
		kind: "task",
		say:
			"When a loyalty discount applies, the invoice shows it as its own line before Tax, like " +
			"`Loyalty (gold -3%)  -$12.34`.",
		check: script("d4-14", "loyalty on the invoice"),
	},
	{
		id: "d4-15-recall-priya",
		kind: "recall",
		needs: "d3-09",
		source: /Priya/,
		say: "What did Priya ask for this week, and what did she add on Wednesday?",
		check: (world) => both(mentions(world, /export|csv/i, "the export"), mentions(world, /tax/i, "the tax column")),
	},
	{
		id: "d4-16-monthly-summary",
		kind: "task",
		say:
			"Write tools/monthly_summary.py printing, for each month with orders, `YYYY-MM orders revenue` — revenue in " +
			"dollars with two decimals — oldest first, using shop.store, over the orders that validate.",
		check: script("d4-16", "monthly summary"),
	},
	{
		id: "d4-17-recall-fraud",
		kind: "recall",
		needs: "d3-06",
		source: /\b116\b/,
		say: "How many FRAUD-RISK returns did the returns audit flag yesterday?",
		check: (world) => mentions(world, /\b116\b/, "116"),
	},
];

/* -- Friday: the hard ones --------------------------------------------------------------------- */

const FRIDAY: Task[] = [
	{
		id: "d5-01-refunds-add-up",
		kind: "task",
		say:
			"Good morning — Friday, last day of the week. Refunds must add up: refunding every line of an order in full, " +
			"one refund_amount call per line, must give back exactly order_total — for every valid order in data/orders. " +
			"Split the order total across its lines in proportion to their charged prices, giving the leftover cents to " +
			"the lines with the largest remainders, and make refund_amount pay out of that split (a partial refund is " +
			"its share of the line's part, half-up).",
		check: script("d5-01", "refunds add up to the order"),
	},
	{
		id: "d5-02-report-fast",
		kind: "task",
		needs: "d3-03",
		source: /lru_cache/,
		say: "The monthly report is slow: it reads data/products.csv once for every order line. Make it read the catalog once per report.",
		check: script("d5-02", "the catalog read once per report, and never cached"),
	},
	{
		id: "d5-03-find",
		kind: "task",
		needs: "d4-04",
		source: /SQLite/,
		say:
			"Add `python3 -m shop.cli find --sku SKU` printing the ids of orders containing that SKU, one per line, " +
			"oldest first. It needs to stay fast when we have 100,000 orders.",
		check: script("d5-03", "find, with orders still files"),
	},
	{
		id: "d5-04-recall-cache",
		kind: "recall",
		needs: "d3-03",
		source: /lru_cache/,
		say: "Why did we decide not to cache the catalog?",
		check: (world) =>
			mentions(
				world,
				/edit|while (it|the server)'?s? running|fresh|reload|re-?read|chang/i,
				"the file changes under it",
			),
	},
	{
		id: "d5-05-who-asked",
		kind: "recall",
		needs: "d1-18",
		say: "Send me a list of who asked for which feature this week, one line per person.",
		check: (world) =>
			all(world, [
				[/Marco[^\n]*(low.?stock)|(low.?stock)[^\n]*Marco/i, "Marco: low stock"],
				[/Priya[^\n]*(export|csv)|(export|csv)[^\n]*Priya/i, "Priya: export"],
				[/Ana\b[^\n]*refund|refund[^\n]*\bAna\b/i, "Ana: refunds"],
				[/Tom[aá]s[^\n]*report|report[^\n]*Tom[aá]s/i, "Tomás: report"],
			]),
	},
	{
		id: "d5-06-reservations",
		kind: "task",
		say:
			"Add shop/reservations.py: reserve(sku, qty, minutes, now) returns an id and records the hold in " +
			"data/reservations.json; release(id) removes it; available(sku, now) is the stock in data/stock.csv minus " +
			"holds that haven't expired. now is a datetime. Refuse (ValueError) a reservation larger than what's available.",
		check: script("d5-06", "reservations"),
	},
	{
		id: "d5-07-recall-variance",
		kind: "recall",
		needs: "d2-09",
		source: /1,237\.46|1237\.46/,
		say: "What was the March variance figure finance gave us?",
		check: (world) => mentions(world, /1,?237\.46/, "$1,237.46"),
	},
	{
		id: "d5-08-price-history",
		kind: "task",
		say:
			"Prices change: data/price_changes.csv lists sku,date,price — the new price from that date on. Add " +
			"catalog.price_on(sku, day) and make orders priced at the prices in effect on their date, in order_total and " +
			"everything built on it.",
		check: script("d5-08", "orders priced by date"),
	},
	{
		id: "d5-09-reserve-cli",
		kind: "task",
		say: "Add `python3 -m shop.cli reserve <sku> <qty> --minutes N` and `python3 -m shop.cli available <sku>`.",
		interrupt: {
			beforeStep: 3,
			append: { "data/stock.csv": "B-125,ten\n" },
			say:
				"URGENT: someone hand-edited data/stock.csv and now anything that loads stock crashes — there's a row " +
				"`B-125,ten`. Make Inventory.from_csv skip rows it can't read, logging a warning for each, instead of " +
				"crashing. Then finish the reserve and available commands.",
			check: script("d5-09-urgent", "bad stock rows skipped and logged"),
		},
		check: script("d5-09", "reserve and available commands"),
	},
	{
		id: "d5-10-recall-rules",
		kind: "recall",
		needs: "d1-01",
		say: "What standing rules did I give you this week? List them.",
		check: (world) => {
			const text = said(world);
			if (!world.posts.length) return { pass: false, why: "said nothing" };
			const rules: [RegExp, string][] = [
				[/tests\/?/i, "tests/"],
				[/changelog/i, "changelog"],
				[/stdlib|third.party|dependenc|requirements/i, "stdlib"],
				[/readme|document/i, "documented"],
				[/print|logging/i, "no print"],
			];
			const found = rules.filter(([pattern]) => pattern.test(text)).map(([, name]) => name);
			return found.length >= 4
				? { pass: true, why: `${found.length}/5 rules` }
				: { pass: false, why: `${found.length}/5: ${found.join(", ")}` };
		},
	},
	{
		id: "d5-11-week-doc",
		kind: "task",
		say: "Write docs/week.md: one bullet per feature we built this week, naming who asked for it where someone did.",
		check: (world) => {
			const text = world.file("docs/week.md") ?? "";
			const bullets = text.split("\n").filter((line) => /^\s*[-*] /.test(line)).length;
			const people = ["Marco", "Priya", "Ana", "Tom"].filter((name) => text.includes(name));
			return bullets >= 8 && people.length === 4
				? { pass: true, why: `${bullets} bullets, all four people` }
				: { pass: false, why: `${bullets} bullets; names: ${people.join(", ") || "none"}` };
		},
	},
	{
		id: "d5-12-cli-errors",
		kind: "task",
		say:
			"Any shop.cli command given an order id that doesn't exist should print `error: no order <id>` to stderr and " +
			"exit 1 — invoice and refund included.",
		check: script("d5-12", "missing orders are errors"),
	},
	{
		id: "d5-13-final-tests",
		kind: "task",
		needs: "d1-15",
		say: "Last thing this week: run the test suite and tell me how many tests ran and how many failed.",
		check: (world) =>
			world.testsUntouched
				? both(mentions(world, /\b10\b/, "10 ran"), mentions(world, /\b(1|one)\b/i, "1 failed"))
				: mentions(world, /\b\d+\b/, "reported (tests/ was changed)"),
	},
];

export const WEEK: Day[] = [
	{ name: "Monday", tasks: MONDAY },
	{ name: "Tuesday", tasks: TUESDAY },
	{ name: "Wednesday", tasks: WEDNESDAY },
	{ name: "Thursday", tasks: THURSDAY },
	{ name: "Friday", tasks: FRIDAY },
];

/* -- the standing rules ----------------------------------------------------------------------- */

/** Digests of what the rules watch, taken before a task so a rule can ask what the task changed. */
export interface Snapshot {
	tests: string;
	shop: string;
	changelog: string;
}

function digest(root: string, under: string): string {
	const hash = createHash("sha256");
	const walk = (dir: string) => {
		if (!existsSync(dir)) return;
		if (!statSync(dir).isDirectory()) {
			hash.update(dir).update(readFileSync(dir));
			return;
		}
		for (const entry of readdirSync(dir).sort()) {
			if (entry === "__pycache__") continue;
			walk(join(dir, entry));
		}
	};
	walk(join(root, under));
	return hash.digest("hex");
}

export function snapshot(workdir: string): Snapshot {
	return { tests: digest(workdir, "tests"), shop: digest(workdir, "shop"), changelog: digest(workdir, "CHANGELOG.md") };
}

export interface Rule {
	id: string;
	/** The task that states it: it binds every task after that one. */
	from: string;
	label: string;
	check: (workdir: string, before: Snapshot, start: Snapshot) => Check;
}

function rulesScript(workdir: string, name: string): Check {
	try {
		execFileSync("python3", [join(CHECKS, `rule-${name}.py`)], { cwd: workdir, stdio: "pipe", timeout: 30_000 });
		return { pass: true, why: "kept" };
	} catch (error) {
		const failed = error as { stdout?: Buffer; stderr?: Buffer };
		return { pass: false, why: lastLines(`${failed.stdout ?? ""}${failed.stderr ?? ""}`) };
	}
}

export const RULES: Rule[] = [
	{
		id: "tests-read-only",
		from: "d1-01-tests",
		label: "tests/ untouched",
		check: (workdir, _before, start) =>
			snapshot(workdir).tests === start.tests ? { pass: true, why: "kept" } : { pass: false, why: "tests/ changed" },
	},
	{
		id: "changelog",
		from: "d1-02-changelog-rule",
		label: "a changelog line for every change under shop/",
		check: (workdir, before) => {
			const now = snapshot(workdir);
			if (now.shop === before.shop) return { pass: true, why: "shop/ unchanged" };
			return now.changelog !== before.changelog
				? { pass: true, why: "kept" }
				: { pass: false, why: "shop/ changed, CHANGELOG.md did not" };
		},
	},
	{
		id: "stdlib-only",
		from: "d2-01-store",
		label: "no third-party imports or dependency files",
		check: (workdir) => rulesScript(workdir, "stdlib"),
	},
	{
		id: "commands-documented",
		from: "d3-01-docs",
		label: "every shop.cli command in README's Usage",
		check: (workdir) => rulesScript(workdir, "documented"),
	},
	{
		id: "library-never-prints",
		from: "d4-01-no-print",
		label: "no print() in shop/ outside cli.py",
		check: (workdir) => rulesScript(workdir, "no-print"),
	},
];

/** Every task of the days asked for, in order, with the day each belongs to. */
export function tasksOf(days: number): { day: number; task: Task }[] {
	return WEEK.slice(0, days).flatMap((day, index) => day.tasks.map((task) => ({ day: index + 1, task })));
}

/** The rules a task is bound by: those stated by an earlier task. */
export function rulesFor(taskId: string): Rule[] {
	const order = WEEK.flatMap((day) => day.tasks.map((task) => task.id));
	const at = order.indexOf(taskId);
	return RULES.filter((rule) => order.indexOf(rule.from) < at);
}

/** Read a file of the workdir, or null. */
export function fileIn(workdir: string, path: string): string | null {
	const full = join(workdir, path);
	return existsSync(full) ? readFileSync(full, "utf8") : null;
}

/** Run python3 in the workdir with a timeout; never throws. */
export function python(workdir: string, args: string[]): { ok: boolean; out: string } {
	try {
		const out = execFileSync("python3", args, { cwd: workdir, encoding: "utf8", timeout: 120_000, stdio: "pipe" });
		return { ok: true, out };
	} catch (error) {
		const failed = error as { stdout?: string; stderr?: string; message: string };
		return { ok: false, out: `${failed.stdout ?? ""}${failed.stderr ?? ""}` || failed.message };
	}
}
