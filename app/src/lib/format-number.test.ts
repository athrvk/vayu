/**
 * Copyright (c) 2026 Atharva Kusumbia
 *
 * This source code is licensed under the Apache 2.0 license found in the
 * LICENSE file in the "app" directory of this source tree.
 */

import { afterAll, describe, expect, it, vi } from "vitest";

// The formatters build their Intl.NumberFormat at module load, so the locale is
// pinned before the import below runs rather than left to the host.
const restoreIntl = vi.hoisted(() => {
	const Real = Intl.NumberFormat;
	class EnUsNumberFormat extends Real {
		constructor(_locale?: string | string[], options?: Intl.NumberFormatOptions) {
			super("en-US", options);
		}
	}
	Intl.NumberFormat = EnUsNumberFormat as typeof Intl.NumberFormat;
	return () => {
		Intl.NumberFormat = Real;
	};
});

afterAll(restoreIntl);

import {
	formatBudgetFigures,
	formatByteRateParts,
	formatBytes,
	formatLatency,
	formatLatencyOrDash,
	formatLatencyParts,
	formatLatencyPartsOrDash,
	formatMs,
	formatOneDecimal,
	formatPercent,
	formatRate,
	formatSeconds,
	formatWholeOrTwoDecimals,
} from "./format-number";

describe("formatMs and formatRate: two decimals under 10, whole numbers above", () => {
	const cases: Array<[string, number | null | undefined, string]> = [
		["a fraction of a millisecond", 0.04, "0.04"],
		["a loopback p99", 2.2749, "2.27"],
		["a trailing zero drops", 2.5, "2.5"],
		["a whole value under 10", 4, "4"],
		["just under the 10 boundary rounds up", 9.996, "10"],
		["the boundary", 10, "10"],
		["rounds above 10", 12.6, "13"],
		["a thousands separator", 1234, "1,234"],
		["a large rate", 12345.6, "12,346"],
		["zero", 0, "0"],
		["a negative value takes the same digits", -2.2749, "-2.27"],
		["NaN", NaN, "0"],
		["Infinity", Infinity, "0"],
		["null", null, "0"],
		["undefined", undefined, "0"],
	];

	it.each(cases)("%s", (_name, input, expected) => {
		expect(formatMs(input)).toBe(expected);
		expect(formatRate(input)).toBe(expected);
	});
});

describe("formatMs and formatLatency: a measured sub-0.01 ms value is never 0", () => {
	const cases: Array<[number | null | undefined, string, string]> = [
		[0.0004, "<0.01", "<0.01ms"],
		[0.0099, "<0.01", "<0.01ms"],
		[0.01, "0.01", "0.01ms"],
		[0.42, "0.42", "0.42ms"],
		[2.8631, "2.86", "2.86ms"],
		[9.99, "9.99", "9.99ms"],
		[10, "10", "10ms"],
		[999, "999", "999ms"],
		[999.6, "1,000", "1.00s"],
		[1000, "1,000", "1.00s"],
		[12345.6, "12,346", "12.35s"],
		[0, "0", "0ms"],
		[null, "0", "0ms"],
		[undefined, "0", "0ms"],
	];

	it.each(cases)("%s", (input, digits, withUnit) => {
		expect(formatMs(input)).toBe(digits);
		expect(formatLatency(input)).toBe(withUnit);
	});

	it("reads a measured rate under 0.01 as <0.01 and an exact 0 as 0, as a latency does", () => {
		expect(formatRate(0.0004)).toBe("<0.01");
		expect(formatRate(0.0099)).toBe("<0.01");
		expect(formatRate(0.01)).toBe("0.01");
		expect(formatRate(0)).toBe("0");
	});
});

describe("formatLatencyOrDash and formatLatencyPartsOrDash: an absent latency is not a 0", () => {
	const cases: Array<[string, number | null | undefined, string, string, string]> = [
		["null", null, "-", "-", ""],
		["undefined", undefined, "-", "-", ""],
		["NaN", NaN, "-", "-", ""],
		["a measured zero", 0, "0ms", "0", "ms"],
		["a measured value", 87, "87ms", "87", "ms"],
		["seconds", 1234, "1.23s", "1.23", "s"],
	];

	it.each(cases)("%s", (_name, input, text, value, unit) => {
		expect(formatLatencyOrDash(input)).toBe(text);
		expect(formatLatencyPartsOrDash(input)).toEqual({ value, unit });
	});

	it("leaves formatLatency's own reading of an absent value alone", () => {
		expect(formatLatency(undefined)).toBe("0ms");
	});
});

describe("formatPercent: one decimal, always", () => {
	const cases: Array<[number | null | undefined, string]> = [
		[99.95, "100.0"],
		[100, "100.0"],
		[99.94, "99.9"],
		[0, "0.0"],
		[0.04, "0.0"],
		[1234.56, "1,234.6"],
		[NaN, "0.0"],
		[null, "0.0"],
		[undefined, "0.0"],
	];

	it.each(cases)("%s", (input, expected) => {
		expect(formatPercent(input)).toBe(expected);
	});
});

describe("formatWholeOrTwoDecimals: a whole number bare, anything else to two decimals", () => {
	const cases: Array<[number, string]> = [
		[12, "12"],
		[-3, "-3"],
		[85.5, "85.50"],
		[1234.567, "1234.57"],
		[-0.1, "-0.10"],
	];

	it.each(cases)("%s", (input, expected) => {
		expect(formatWholeOrTwoDecimals(input)).toBe(expected);
	});
});

describe("formatBudgetFigures: the limit as declared, the measured value apart from it", () => {
	// The table shared with the export is read by format-number.budget-figures.test.ts; these are
	// the cases it cannot hold, which take no engine spelling.
	const cases: Array<[string, number, number, { limit: string; actual: string }]> = [
		["a zero limit with a failure under the tier", 0, 0.003, { limit: "0", actual: "0.003" }],
		["a limit finer than the tier", 0.001, 0.0004, { limit: "0.001", actual: "0.0004" }],
		[
			"a positive value that rounds to nothing, beside a limit it can be told from",
			0.5,
			0.004,
			{ limit: "0.5", actual: "0.004" },
		],
		[
			"a value that reads as the limit's tier spelling",
			1.004,
			1.001,
			{ limit: "1.004", actual: "1.001" },
		],
		[
			"a limit that rounds as its tier but a value that does not",
			12.34,
			12.4,
			{ limit: "12.34", actual: "12.40" },
		],
		["a whole number beside a fractional limit", 5.001, 5, { limit: "5.001", actual: "5" }],
		[
			"an exact zero reading as zero, not as a vanished value",
			0.5,
			0,
			{ limit: "0.5", actual: "0" },
		],
		[
			"a value equal to its limit reads as the limit",
			0.001,
			0.001,
			{ limit: "0.001", actual: "0.001" },
		],
		["a difference past the sixth decimal", 200, 200.0000004, { limit: "200", actual: "200" }],
	];

	it.each(cases)("%s", (_name, limit, actual, expected) => {
		expect(formatBudgetFigures(limit, actual)).toEqual(expected);
	});

	it("keeps the measured value at the card's tier when it already differs from the limit", () => {
		expect(formatBudgetFigures(500, 480.2)).toEqual({ limit: "500", actual: "480.20" });
	});
});

describe("formatOneDecimal: a mean count with one decimal", () => {
	const cases: Array<[number | null | undefined, string]> = [
		[4.2, "4.2"],
		[10, "10.0"],
		[0, "0.0"],
		[4.25, "4.3"],
		[1234.56, "1,234.6"],
		[NaN, "0.0"],
		[null, "0.0"],
		[undefined, "0.0"],
	];

	it.each(cases)("%s", (input, expected) => {
		expect(formatOneDecimal(input)).toBe(expected);
	});
});

describe("formatLatencyParts: the value and its unit for a tile with a slot of its own", () => {
	const cases: Array<[number | null | undefined, string, "ms" | "s"]> = [
		[0.0004, "<0.01", "ms"],
		[2.2749, "2.27", "ms"],
		[999, "999", "ms"],
		[999.6, "1.00", "s"],
		[1234, "1.23", "s"],
		[12345.6, "12.35", "s"],
		[0, "0", "ms"],
		[null, "0", "ms"],
		[undefined, "0", "ms"],
	];

	it.each(cases)("%s", (input, value, unit) => {
		expect(formatLatencyParts(input)).toEqual({ value, unit });
	});

	it("is what formatLatency prints, joined", () => {
		for (const [input] of cases) {
			const { value, unit } = formatLatencyParts(input);
			expect(formatLatency(input)).toBe(`${value}${unit}`);
		}
	});
});

describe("formatSeconds: formatLatency under a minute, grouped whole seconds above", () => {
	it("prints a sub-second span in milliseconds", () => {
		expect(formatSeconds(0.4)).toBe("400ms");
	});

	it("reads a span under a minute exactly as formatLatency reads it", () => {
		expect(formatSeconds(4.2)).toBe(formatLatency(4200));
		expect(formatSeconds(4.2)).toBe("4.20s");
		expect(formatSeconds(59)).toBe(formatLatency(59000));
	});

	it("switches to whole seconds at a minute", () => {
		expect(formatSeconds(60)).toBe("60s");
		expect(formatSeconds(75.4)).toBe("75s");
		expect(formatSeconds(3600)).toBe("3,600s");
	});

	it("reads a missing value as formatLatency does", () => {
		for (const missing of [undefined, null, NaN, Infinity]) {
			expect(formatSeconds(missing)).toBe(formatLatency(missing));
		}
		expect(formatSeconds(0)).toBe("0ms");
	});
});

describe("formatByteRateParts: KB/s below 0.1 MB/s, MB/s from there, decimal units", () => {
	const cases: Array<[string, number | null | undefined, string, "KB/s" | "MB/s"]> = [
		["a steady 4.4 KB/s", 4400, "4.4", "KB/s"],
		["the reading that rounded to 0.01 MB/s", 5300, "5.3", "KB/s"],
		["1000 bytes is a kilobyte, not 1024", 1000, "1", "KB/s"],
		["tens of KB/s take whole numbers", 45_600, "46", "KB/s"],
		["the boundary", 100_000, "0.1", "MB/s"],
		["a megabyte rate", 2_500_000, "2.5", "MB/s"],
		["tens of MB/s take whole numbers", 12_600_000, "13", "MB/s"],
		["zero", 0, "0", "KB/s"],
		["NaN", NaN, "0", "KB/s"],
		["null", null, "0", "KB/s"],
		["undefined", undefined, "0", "KB/s"],
	];

	it.each(cases)("%s", (_name, input, value, unit) => {
		expect(formatByteRateParts(input)).toEqual({ value, unit });
	});
});

describe("formatBytes: 1024-based B, KB, MB and GB, one decimal from KB up", () => {
	const KB = 1024;
	const cases: Array<[string, number | null | undefined, string]> = [
		["a few bytes", 512, "512 B"],
		["zero", 0, "0 B"],
		["the last byte tier", KB - 1, "1023 B"],
		["the first kilobyte", KB, "1.0 KB"],
		["kilobytes", 2048, "2.0 KB"],
		["the first megabyte", KB ** 2, "1.0 MB"],
		["an engine byte limit", 104_857_600, "100.0 MB"],
		["the first gigabyte", KB ** 3, "1.0 GB"],
		["three gigabytes, which the MB-capped copy read as 3072.0 MB", 3 * KB ** 3, "3.0 GB"],
		["a size past a terabyte stays in GB", 2 * KB ** 4, "2048.0 GB"],
		["NaN", NaN, "0 B"],
		["Infinity", Infinity, "0 B"],
		["negative", -5, "0 B"],
		["null", null, "0 B"],
		["undefined", undefined, "0 B"],
	];

	it.each(cases)("%s", (_name, input, text) => {
		expect(formatBytes(input)).toBe(text);
	});

	it("stays in KB just under a megabyte", () => {
		expect(formatBytes(KB ** 2 - 1)).toMatch(/ KB$/);
	});
});
