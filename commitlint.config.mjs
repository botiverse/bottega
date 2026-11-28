/** Conventional Commits, with this repository's few extra rules.
 *
 * `type(scope): description`, where the description is a sentence that says
 * what changed and why, lowercase first letter, no trailing period, and the
 * body — expected on anything but a trivial change — argues the case: what
 * changed, what it cost, what was measured, what was deliberately not done.
 */
export default {
	extends: ["@commitlint/config-conventional"],
	rules: {
		"type-enum": [
			2,
			"always",
			["feat", "fix", "refactor", "perf", "style", "docs", "test", "build", "ci", "chore", "revert"],
		],
		"scope-enum": [
			2,
			"always",
			["core", "framework", "apps", "bottega", "desktop", "headless", "hosts", "pi", "bench", "docs", "ci", "deps"],
		],
		// The description is a sentence, and a sentence is allowed its clauses.
		"header-max-length": [2, "always", 100],
		"body-max-line-length": [2, "always", 100],
		"footer-max-line-length": [2, "always", 120],
	},
};
