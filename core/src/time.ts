/**
 * Days and times as the person on the other end reads them.
 *
 * An instant is the same everywhere; the day it falls on and the hour it shows
 * are not. A screen that dates a message has to pick a zone, and the only one
 * that means anything to the agent is the person's: their "today", their
 * "this morning". The workspace names it (`timeZone`). One that names none
 * takes the machine's, which is the person's own when bottega runs on their
 * computer; a host on a server, whose machine keeps UTC, says where the person is.
 *
 * The day and the time come from one zone. Taking the hour from the machine and
 * the day from UTC, as a screen once did, puts a message sent at 01:26 in
 * Shanghai under the day before.
 */

export interface Clock {
	/** `2026-12-13`: the day an instant (Unix ms) falls on. */
	day(ms: number): string;
	/** `09:26`: the time of day, on a 24-hour clock. */
	time(ms: number): string;
}

const formats = new Map<string, Intl.DateTimeFormat>();

function formatIn(timeZone: string | undefined): Intl.DateTimeFormat {
	const key = timeZone ?? "";
	let format = formats.get(key);
	if (!format) {
		try {
			format = new Intl.DateTimeFormat("en-US", {
				timeZone,
				year: "numeric",
				month: "2-digit",
				day: "2-digit",
				hour: "2-digit",
				minute: "2-digit",
				hourCycle: "h23",
			});
		} catch {
			throw new Error(`unknown time zone "${timeZone}": give an IANA name, such as Asia/Shanghai or UTC`);
		}
		formats.set(key, format);
	}
	return format;
}

/**
 * The clock for a zone: an IANA name, or none for the machine's own. An unknown
 * name throws here, when the clock is made, rather than drawing wrong dates.
 */
export function clockIn(timeZone?: string): Clock {
	const format = formatIn(timeZone);
	const parts = (ms: number) => {
		const part: Partial<Record<Intl.DateTimeFormatPartTypes, string>> = {};
		for (const { type, value } of format.formatToParts(ms)) part[type] = value;
		return part;
	};
	return {
		day(ms) {
			const { year, month, day } = parts(ms);
			return `${year}-${month}-${day}`;
		},
		time(ms) {
			const { hour, minute } = parts(ms);
			return `${hour}:${minute}`;
		},
	};
}
