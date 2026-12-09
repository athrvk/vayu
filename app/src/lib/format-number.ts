/**
 * Copyright (c) 2026 Atharva Kusumbia
 *
 * This source code is licensed under the Apache 2.0 license found in the
 * LICENSE file in the "app" directory of this source tree.
 */

// Created once: building an Intl.NumberFormat is far costlier than calling one,
// and these run per chart tooltip row and per table cell.
const LESS_THAN_TEN = new Intl.NumberFormat(undefined, { maximumFractionDigits: 2 });
const WHOLE = new Intl.NumberFormat(undefined, { maximumFractionDigits: 0 });
const ONE_DECIMAL = new Intl.NumberFormat(undefined, {
	minimumFractionDigits: 1,
	maximumFractionDigits: 1,
});

// One formatter per fraction-digit window, built on first use: chart ticks and
// phase tables ask for a handful of windows and then format thousands of values.
const FRACTION_FORMATS = new Map<string, Intl.NumberFormat>();

function fractionFormat(minimum: number, maximum: number): Intl.NumberFormat {
	const key = `${minimum}-${maximum}`;
	let format = FRACTION_FORMATS.get(key);
	if (!format) {
		// Ungrouped: these replace `toFixed` call sites (axis ticks, phase cells,
		// percents) that never grouped.
		format = new Intl.NumberFormat(undefined, {
			minimumFractionDigits: minimum,
			maximumFractionDigits: maximum,
			useGrouping: false,
		});
		FRACTION_FORMATS.set(key, format);
	}
	return format;
}

function formatFraction(value: number, minimum: number, maximum: number): string {
	// A value that rounds away, or a literal -0, reads "0", never "-0": Intl signs both, and the
	// axis ticks this replaced (`Number(x.toFixed(d))`) never did.
	const roundsToZero = value === 0 || (value < 0 && -value < 0.5 * 10 ** -maximum);
	return fractionFormat(minimum, maximum).format(roundsToZero ? 0 : value);
}

/**
 * Exactly `digits` decimals in the user's locale (2.5 -> "2.50" or "2,50"), where `toFixed` writes
 * "." whatever the locale and every other digit in the app follows it. Ungrouped: a figure that can
 * reach a thousand goes through `formatMs` or `formatNumber`.
 */
export function formatFixed(value: number, digits: number): string {
	return formatFraction(value, digits, digits);
}

/** Up to `digits` decimals, trailing zeros dropped (2.50 -> "2.5", 3 -> "3"). */
export function formatTrimmed(value: number, digits: number): string {
	return formatFraction(value, 0, digits);
}

/**
 * A figure a user or a script wrote down (a custom metric, a threshold's budget): a whole number
 * as-is, since trailing zeros are noise on one (12 -> "12"), anything else to exactly two decimals
 * (85.5 -> "85.50", 1234.567 -> "1234.57"). The run's Overview and the Compare view read a custom
 * figure through this, so the two cannot disagree. A budget's figures go through
 * `formatBudgetFigures`, which starts from this tier.
 */
export function formatWholeOrTwoDecimals(value: number): string {
	return Number.isInteger(value) ? String(value) : formatFixed(value, 2);
}

/** How many decimals a budget's measured value may gain to tell itself from the limit. */
const MAX_BUDGET_DECIMALS = 6;

/** A limit is every digit its caller sent; the most that a double round-trips through. */
const LIMIT_DECIMALS = 20;

/** The decimals `formatWholeOrTwoDecimals` prints for `value`. */
function tierDecimals(value: number): number {
	return Number.isInteger(value) ? 0 : 2;
}

/**
 * A budget's limit and the measured value that was judged against it, spelled so that a missed
 * budget never prints a measured value that reads as its limit (#4241). The engine judges the
 * unrounded numbers, and the card's two-decimal tier can print 0.003 as "0.00" beside a limit of 0.
 *
 * The limit is printed as declared: the shortest decimal that reads back as the number sent, no
 * floor and no padding (0.05, 0, 1). The measured value keeps the card's tier
 * (`formatWholeOrTwoDecimals`) unless that reads like the limit while the numbers differ, or a
 * positive value rounds to nothing; it then gains decimals one at a time, trailing zeros dropped, up
 * to six. A difference finer than that still reads alike. This is the export's rule
 * (`run_export_view.cpp`, `measured_figure`) at the card's tier and ungrouped, so a row whose
 * figures already differ keeps today's spelling (`480.20`); both are held to one table,
 * `engine/tests/fixtures/run-export-budget-figures.json`.
 */
export function formatBudgetFigures(
	limit: number,
	actual: number
): { limit: string; actual: string } {
	const declared = formatTrimmed(limit, LIMIT_DECIMALS);
	const tier = formatWholeOrTwoDecimals(actual);
	// Equal numbers read alike, which is the truth; the tier would print 0.001 as "0.00".
	if (actual === limit) return { limit: declared, actual: declared };
	const limitAtTier = formatTrimmed(limit, tierDecimals(limit));
	// A positive value that rounds to nothing reads as zero, not as itself.
	const nothing = actual === 0 ? undefined : formatTrimmed(0, 0);
	const readsAlike = (text: string) =>
		text === nothing || text === declared || text === limitAtTier;
	if (!readsAlike(formatTrimmed(actual, tierDecimals(actual)))) {
		return { limit: declared, actual: tier };
	}
	let text = tier;
	for (let decimals = tierDecimals(actual) + 1; decimals <= MAX_BUDGET_DECIMALS; decimals += 1) {
		text = formatTrimmed(actual, decimals);
		if (!readsAlike(text)) break;
	}
	return { limit: declared, actual: text };
}

function isMissing(num: number | undefined | null): num is undefined | null {
	return num === undefined || num === null || !Number.isFinite(num);
}

/** Two decimals below 10 and whole numbers from there up; trailing zeros drop. */
function formatMagnitude(num: number | undefined | null): string {
	if (isMissing(num)) return "0";
	return (Math.abs(num) < 10 ? LESS_THAN_TEN : WHOLE).format(num);
}

/** Digits grouped in the user's locale (1234 -> "1,234"); missing or NaN reads "0". */
export function formatNumber(num: number | undefined | null): string {
	if (num === undefined || num === null || isNaN(num)) return "0";
	return num.toLocaleString();
}

/** Below this a measured latency or rate is real but would round to "0" at two decimals. */
const MEASURED_FLOOR = 0.01;

/**
 * `formatMagnitude`, except a positive value under the floor prints "<0.01": "0" would claim the
 * figure was measured and found none. Only an exact 0 prints "0".
 */
function formatMeasured(num: number | undefined | null): string {
	if (!isMissing(num) && num > 0 && num < MEASURED_FLOOR) return "<0.01"; // keep in step with MEASURED_FLOOR
	return formatMagnitude(num);
}

/**
 * A duration in milliseconds as digits, no unit: 2.2749 -> "2.27", 1234 -> "1,234". The caller
 * draws the unit, so a value reads the same in a stat card (unit in its own slot), a table cell and
 * a chart tooltip. A measured value under 0.01 prints "<0.01", because "0" would claim the request
 * took no time (#2243); only an exact 0 prints "0".
 */
export function formatMs(ms: number | undefined | null): string {
	return formatMeasured(ms);
}

/** A latency split for a surface that draws its unit in a slot of its own. */
export interface LatencyParts {
	value: string;
	unit: "ms" | "s";
}

/**
 * A duration in milliseconds as digits and unit: `formatMs` digits and "ms" up to 999, then seconds
 * with two decimals once it rounds to 1000 ms (1234 -> "1.23", "s"); missing is "0", "ms". Stat
 * tiles render the halves in separate elements, so the unit must come from here, never be written
 * beside the number.
 */
export function formatLatencyParts(ms: number | undefined | null): LatencyParts {
	if (!isMissing(ms) && Math.round(ms) >= 1000)
		return { value: formatFixed(ms / 1000, 2), unit: "s" };
	return { value: formatMs(ms), unit: "ms" };
}

/**
 * A duration in milliseconds with its unit ("999ms", "1.23s"); a missing value
 * reads "0ms" (`formatLatencyOrDash` draws "-" for it). The rule behind every
 * chart tooltip and any surface that has no slot of its own for a unit.
 */
export function formatLatency(ms: number | undefined | null): string {
	const { value, unit } = formatLatencyParts(ms);
	return `${value}${unit}`;
}

/**
 * A latency that may never have been recorded: absent (or NaN) prints "-" where `formatLatency`
 * prints "0ms"; a real 0 is a measurement and still reads "0ms". Use it wherever the source is
 * `RunReport["latency"]`, absent for a run whose latency was not recorded (#2938).
 */
export function formatLatencyOrDash(ms: number | undefined | null): string {
	return isMissing(ms) ? "-" : formatLatency(ms);
}

/** `formatLatencyParts` for a figure that may be absent: "-" with no unit beside it. */
export function formatLatencyPartsOrDash(ms: number | undefined | null): {
	value: string;
	unit: LatencyParts["unit"] | "";
} {
	return isMissing(ms) ? { value: "-", unit: "" } : formatLatencyParts(ms);
}

/** From here a duration in seconds reads as grouped whole seconds, not "1.25s". */
const WHOLE_SECONDS_FROM = 60;

/**
 * A duration in seconds with its unit: under a minute it is `formatLatency`
 * (0.4 -> "400ms", 4.2 -> "4.20s"), so a clock and a latency never print the
 * same span two ways; from a minute up whole seconds, grouped (75 -> "75s",
 * 3600 -> "3,600s"). A missing value reads as `formatLatency` does, "0ms".
 */
export function formatSeconds(seconds: number | undefined | null): string {
	if (!isMissing(seconds) && seconds >= WHOLE_SECONDS_FROM) return `${WHOLE.format(seconds)}s`;
	return formatLatency(isMissing(seconds) ? null : seconds * 1000);
}

/**
 * A per-second rate as digits, no unit, by the same digits rule as `formatMs`: a measured rate
 * under 0.01 prints "<0.01", never a "0" it did not measure (#4188).
 */
export function formatRate(perSecond: number | undefined | null): string {
	return formatMeasured(perSecond);
}

/** A byte rate split for a surface that draws its unit in a slot of its own. */
export interface ByteRateParts {
	value: string;
	unit: "KB/s" | "MB/s";
}

/** 0.1 MB/s. Below it two decimals of MB/s keep one significant digit or none (#2860). */
const MEGABYTE_RATE_FROM = 100_000;

/**
 * A rate in bytes per second as `formatRate` digits and a decimal unit (1 KB/s
 * is 1000 bytes per second; a size is `formatBytes`, 1024-based, and a different
 * contract): KB/s below 0.1 MB/s, MB/s from there (4400 -> "4.4", "KB/s";
 * 2500000 -> "2.5", "MB/s"). A missing value is "0", "KB/s".
 */
export function formatByteRateParts(bytesPerSecond: number | undefined | null): ByteRateParts {
	if (isMissing(bytesPerSecond)) return { value: "0", unit: "KB/s" };
	if (Math.abs(bytesPerSecond) >= MEGABYTE_RATE_FROM)
		return { value: formatMagnitude(bytesPerSecond / 1e6), unit: "MB/s" };
	return { value: formatMagnitude(bytesPerSecond / 1e3), unit: "KB/s" };
}

const BYTE_UNITS = ["KB", "MB", "GB"] as const;

/**
 * A size in bytes: whole "B" below 1024, then KB, MB and GB with one decimal (2048 -> "2.0 KB", 3
 * GiB -> "3.0 GB"), GB taking everything above with no TB tier. 1024-based under the labels
 * KB/MB/GB, so an engine limit of 104857600 reads "100.0 MB"; a rate is `formatByteRateParts`,
 * which is decimal. Missing, non-finite and negative values read "0 B": a size is never either.
 */
export function formatBytes(bytes: number | undefined | null): string {
	if (isMissing(bytes) || bytes <= 0) return "0 B";
	if (bytes < 1024) return `${formatFixed(bytes, 0)} B`;
	let value = bytes / 1024;
	let tier = 0;
	while (value >= 1024 && tier < BYTE_UNITS.length - 1) {
		value /= 1024;
		tier += 1;
	}
	return `${formatFixed(value, 1)} ${BYTE_UNITS[tier]}`;
}

/** A percentage (0-100) as digits with one decimal, no sign: 99.95 -> "100.0". */
export function formatPercent(percent: number | undefined | null): string {
	return formatOneDecimal(percent);
}

/** A count that is a mean, as digits with one decimal: 4.2 -> "4.2", 10 -> "10.0". */
export function formatOneDecimal(value: number | undefined | null): string {
	if (isMissing(value)) return "0.0";
	return ONE_DECIMAL.format(value);
}
