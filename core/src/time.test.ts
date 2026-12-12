/** The clock a screen dates things by: one zone for the day and the hour.
 *
 *     node --test src/time.test.ts
 */

import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { clockIn } from "./time.ts";

// 17:26 UTC on 12 December: already 01:26 on the 13th in Shanghai.
const LATE = Date.UTC(2026, 11, 12, 17, 26);

describe("clockIn", () => {
	test("a zone moves the day and the hour together", () => {
		const shanghai = clockIn("Asia/Shanghai");
		assert.equal(shanghai.day(LATE), "2026-12-13");
		assert.equal(shanghai.time(LATE), "01:26");
		const utc = clockIn("UTC");
		assert.equal(utc.day(LATE), "2026-12-12");
		assert.equal(utc.time(LATE), "17:26");
	});

	test("midnight is 00:00, never 24:00", () => {
		assert.equal(clockIn("Asia/Shanghai").time(Date.UTC(2026, 11, 12, 16, 0)), "00:00");
	});

	test("no zone is the machine's own, for the day as much as the hour", () => {
		const local = new Date(LATE);
		const pad = (n: number) => String(n).padStart(2, "0");
		const clock = clockIn();
		assert.equal(clock.day(LATE), `${local.getFullYear()}-${pad(local.getMonth() + 1)}-${pad(local.getDate())}`);
		assert.equal(clock.time(LATE), `${pad(local.getHours())}:${pad(local.getMinutes())}`);
	});

	test("an unknown zone is refused when the clock is made, by name", () => {
		assert.throws(() => clockIn("Asia/Shangai"), /unknown time zone "Asia\/Shangai"/);
	});
});
