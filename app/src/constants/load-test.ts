/**
 * Copyright (c) 2026 Atharva Kusumbia
 *
 * This source code is licensed under the Apache 2.0 license found in the
 * LICENSE file in the "app" directory of this source tree.
 */

/**
 * Load test configuration defaults and input limits. Two different things live here, and they are
 * easy to confuse:
 *
 * - **`LOAD_TEST_LIMITS`**: the range each control in the load dialog offers. The ceilings are this
 *   app's policy, not the engine's, and four of them are user-adjustable (Settings -> Load
 *   testing). They sit inside what the engine accepts, deliberately: the engine's own bounds are
 *   crash guards, so hitting one should be impossible from the UI, not merely unlikely.
 *   `MAX_IN_FLIGHT` is the one that sits on the engine's bound rather than under it: a backpressure
 *   ceiling is not a crash guard, and the engine's own default reaches 500,000 at the RPS maximum
 *   offered here, so a lower dialog ceiling would hide ceilings the engine picks for itself.
 * - **`LOAD_TEST_CEILING_BOUNDS`**: how far the user may move those ceilings. The upper end of each
 *   is the engine's guard, so no Settings value can produce a request the engine rejects.
 *
 * Both invariants are pinned against the engine's own header by `load-test.engine-parity.test.ts`,
 * because stating them here is what was already being done when `maxInFlight` drifted.
 */

/**
 * Starting values, deliberately fixed: the Settings panel offers ceilings, not defaults, and that
 * asymmetry is the policy (#521). A ceiling is a standing rule about what this machine may be asked
 * to do, so it belongs in Settings. A starting value is only ever seen once per request: the load
 * dialog memoes each request's draft and reopens on it
 * (`restore(saved.rps, LOAD_TEST_DEFAULTS.RPS, "RPS")` and its siblings in `LoadTestConfigDialog`),
 * so a user-set default would apply to a request's first run and never again. The one number that
 * genuinely spans runs, the p99 SLO, is already a setting (`sloThresholdMs`) and seeds the dialog
 * from there.
 */
export const LOAD_TEST_DEFAULTS = {
	MODE: "constant_rps",
	DURATION_S: 60,
	RPS: 100,
	CONCURRENCY: 10,
	ITERATIONS: 1000,
	RAMP_DURATION_S: 30,
	/** Ramp-Up starts here and climbs to CONCURRENCY. Matches the engine default. */
	START_CONCURRENCY: 1,
	/** % of successful responses persisted for inspection. */
	SAMPLE_RATE_PCT: 10,
	/** Responses slower than this are flagged and saved. */
	SLOW_THRESHOLD_MS: 1000,
	/**
	 * Capacity Discovery: how long each concurrency level is held before its
	 * window is judged. Matches the engine's `constants::capacity`.
	 */
	STEP_DURATION_S: 5,
	SAVE_TIMING_BREAKDOWN: true,
	/** Off: a run that waits out `Retry-After` measures the limiter's rate, so it is a choice (#3782). */
	RETRY_AFTER_BACKOFF: false,
	/** Matches the engine's `DEFAULT_RETRY_AFTER_MAX_MS`. */
	RETRY_AFTER_MAX_MS: 30_000,
	/**
	 * Streaming runs (#576): how long one stream may run, and how many events it may deliver,
	 * before the engine ends it as a **completed** stream. Both match the engine's
	 * `sseMaxStreamDurationMs` / `sseMaxStreamEvents` seeds, so the dialog opens showing the bounds
	 * a run would get if it sent nothing at all.
	 */
	STREAM_DURATION_S: 600,
	STREAM_MAX_EVENTS: 100_000,
} as const;

/**
 * The Retry-After switch's label. The dialogs draw it and `RunWarnings` names it in its advice, so
 * the run report points at the control by the name the control carries (#4022).
 */
export const RETRY_AFTER_BACKOFF_LABEL = "Wait out Retry-After";

export interface LimitRange {
	MIN: number;
	MAX: number;
}

export type LoadTestLimitKey =
	| "DURATION_S"
	| "RPS"
	| "MAX_IN_FLIGHT"
	| "CONCURRENCY"
	| "ITERATIONS"
	| "RAMP_DURATION_S"
	| "START_CONCURRENCY"
	| "SAMPLE_RATE_PCT"
	| "SLOW_THRESHOLD_MS"
	| "SLO_MS"
	| "STEP_DURATION_S"
	| "RETRY_AFTER_MAX_MS"
	| "STREAM_DURATION_S"
	| "STREAM_MAX_EVENTS";

export type LoadTestLimits = Record<LoadTestLimitKey, LimitRange>;

/**
 * The dialog's ranges with no user overrides applied. Read through `resolveLoadTestLimits`, not
 * directly, unless you want the shipped defaults.
 */
export const LOAD_TEST_LIMITS: LoadTestLimits = {
	DURATION_S: { MIN: 1, MAX: 3600 },
	RPS: { MIN: 1, MAX: 50_000 },
	MAX_IN_FLIGHT: { MIN: 1, MAX: 1_000_000 },
	CONCURRENCY: { MIN: 1, MAX: 1000 },
	ITERATIONS: { MIN: 1, MAX: 1_000_000 },
	RAMP_DURATION_S: { MIN: 1, MAX: 3600 },
	START_CONCURRENCY: { MIN: 1, MAX: 1000 },
	/**
	 * MIN is 1, not 0: the value is a percentage of successful responses to keep, converted to the
	 * engine's sampling period by `successSamplePeriod`. 0% has no period that expresses it (the
	 * period would be infinite, and a literal 0 on the wire is a division by zero engine-side,
	 * which the engine rejects with a 400), so "keep no success traces" is the Save timing
	 * breakdown toggle instead, which gates storage entirely.
	 */
	SAMPLE_RATE_PCT: { MIN: 1, MAX: 100 },
	SLOW_THRESHOLD_MS: { MIN: 0, MAX: 60_000 },
	/**
	 * The latency budget a Capacity Discovery run searches for the edge of. The ceiling is the
	 * engine's own guard on `sloMs`, the same one the client SLO setting clamps to: the same number
	 * wearing two hats, so they must accept the same range.
	 */
	SLO_MS: { MIN: 1, MAX: 60_000 },
	/**
	 * MIN is 1 second: the engine discards the first few ticks of every level as
	 * the transition they measure, so a step shorter than that has nothing left
	 * to judge and the search would stall waiting for a window it never fills.
	 */
	STEP_DURATION_S: { MIN: 1, MAX: 600 },
	/** The engine's own range for `retryAfterMaxMs` (`MAX_RETRY_AFTER_MAX_MS`), exact. */
	RETRY_AFTER_MAX_MS: { MIN: 1, MAX: 3_600_000 },
	/**
	 * The two stream caps, in the dialog's units. Both ranges are the engine's own `constants::sse`
	 * bounds (`MIN_STREAM_DURATION_MS` / `STREAM_DURATION_MS_CEILING` in seconds, and
	 * `MIN_STREAM_EVENTS` / `STREAM_EVENTS_CEILING`), because the engine rejects anything outside
	 * them with a 400, and a control that can reach a value the engine refuses is a dialog that
	 * starts no run.
	 */
	STREAM_DURATION_S: { MIN: 1, MAX: 86_400 },
	STREAM_MAX_EVENTS: { MIN: 1, MAX: 10_000_000 },
};

/**
 * How the engine samples responses for the post-request script replay: it runs
 * the script on one response in `RESPONSE_SAMPLE_PERIOD` and keeps at most
 * `MAX_RESPONSE_SAMPLES` of them (`DEFAULT_RESPONSE_SAMPLE_RATE` /
 * `DEFAULT_MAX_RESPONSE_SAMPLES`). A different knob from the success sample
 * rate, which governs stored timing traces; pinned against the engine's header
 * by `load-test.engine-parity.test.ts`.
 */
export const RESPONSE_SAMPLE_PERIOD = 100;
export const MAX_RESPONSE_SAMPLES = 1000;

/**
 * The most `max_response_samples` the engine accepts
 * (`run_config::MAX_RESPONSE_SAMPLES`). The load dialog sends no sample count, so
 * this is not a dialog ceiling; it is the top of the MCP "Max response samples"
 * cap, which the Settings panel advertises and `electron/mcp/config.ts` mirrors.
 */
export const RESPONSE_SAMPLES_CEILING = 1_000_000;

/**
 * Convert the dialog's percentage into the engine's `success_sample_rate`.
 *
 * The engine treats that field as a sampling **period** - it keeps a trace when
 * `counter % success_sample_rate == 0`, i.e. one in every N - while the slider
 * has always been labelled, and stored, as a percentage. Nothing converted
 * between the two, so the two ends of the slider meant the opposite of what
 * they said: "100% - everything" sent a period of 100 and kept 1%, and the
 * left stop sent a period of 1 and kept *every* response. Only the default of
 * 10 was accidentally right, 1-in-10 being 10%, which is why it went unnoticed.
 *
 * Percentages that do not divide 100 land on the nearest whole period (33% ->
 * 1 in 3), because a period is by definition an integer.
 */
export function successSamplePeriod(percent: number): number {
	const { MIN, MAX } = LOAD_TEST_LIMITS.SAMPLE_RATE_PCT;
	const usable = Number.isFinite(percent) ? percent : LOAD_TEST_DEFAULTS.SAMPLE_RATE_PCT;
	const clamped = Math.min(Math.max(Math.round(usable), MIN), MAX);
	return Math.max(1, Math.round(100 / clamped));
}

/**
 * The four dialog ceilings a user can move, and the range each may move
 * within. `MAX` is the engine's own guard in every case, so a user who raises
 * a ceiling to its top still cannot compose a run the engine will reject:
 *
 * - `concurrency` - the engine caps a run at 10x `event_loop::MAX_CONCURRENT`,
 *   because that number becomes an *eager* per-worker curl-handle
 *   pre-allocation. It is also the ceiling on the `eventLoopMaxConcurrent`
 *   engine setting, which is the per-worker value a run actually gets.
 * - `durationSeconds` - a day, matching the engine's per-transfer timeout
 *   guard. A run longer than that wants a scheduler, not a dialog.
 * - `rps` / `iterations` - throughput figures, bounded at the point past
 *   which a single desktop engine is not the right tool. The engine's guards
 *   (`MAX_TARGET_RPS`, `MAX_ITERATIONS`) sit at or above these.
 */
export const LOAD_TEST_CEILING_BOUNDS = {
	rps: { MIN: 1, MAX: 1_000_000 },
	concurrency: { MIN: 1, MAX: 10_000 },
	durationSeconds: { MIN: 1, MAX: 86_400 },
	iterations: { MIN: 1, MAX: 100_000_000 },
} as const satisfies Record<string, LimitRange>;

export type LoadTestCeilingKey = keyof typeof LOAD_TEST_CEILING_BOUNDS;

export type LoadTestCeilings = Record<LoadTestCeilingKey, number>;

/** The shipped ceilings, identical to `LOAD_TEST_LIMITS` above. */
export const DEFAULT_LOAD_TEST_CEILINGS: LoadTestCeilings = {
	rps: LOAD_TEST_LIMITS.RPS.MAX,
	concurrency: LOAD_TEST_LIMITS.CONCURRENCY.MAX,
	durationSeconds: LOAD_TEST_LIMITS.DURATION_S.MAX,
	iterations: LOAD_TEST_LIMITS.ITERATIONS.MAX,
};

/** Hold a value inside a range. Also repairs a NaN from an emptied input. */
export function clampToRange(value: number, range: LimitRange): number {
	if (!Number.isFinite(value)) return range.MIN;
	return Math.min(Math.max(value, range.MIN), range.MAX);
}

/** One ceiling, forced inside what the engine will accept. */
export function clampCeiling(key: LoadTestCeilingKey, value: number): number {
	return Math.round(clampToRange(value, LOAD_TEST_CEILING_BOUNDS[key]));
}

/** Every ceiling clamped, for a stored object of unknown provenance. */
export function clampCeilings(ceilings: LoadTestCeilings): LoadTestCeilings {
	return {
		rps: clampCeiling("rps", ceilings.rps),
		concurrency: clampCeiling("concurrency", ceilings.concurrency),
		durationSeconds: clampCeiling("durationSeconds", ceilings.durationSeconds),
		iterations: clampCeiling("iterations", ceilings.iterations),
	};
}

/**
 * The dialog's effective ranges under a set of user ceilings.
 *
 * Ramp duration follows the duration ceiling and ramp start follows the
 * connection ceiling, because each pair measures the same physical quantity -
 * a separate knob for them would let a user set a target of 5000 connections
 * that the ramp could only start climbing towards from a capped 1000.
 */
export function resolveLoadTestLimits(ceilings: LoadTestCeilings): LoadTestLimits {
	const { rps, concurrency, durationSeconds, iterations } = clampCeilings(ceilings);
	return {
		...LOAD_TEST_LIMITS,
		RPS: { MIN: LOAD_TEST_LIMITS.RPS.MIN, MAX: rps },
		CONCURRENCY: { MIN: LOAD_TEST_LIMITS.CONCURRENCY.MIN, MAX: concurrency },
		START_CONCURRENCY: { MIN: LOAD_TEST_LIMITS.START_CONCURRENCY.MIN, MAX: concurrency },
		DURATION_S: { MIN: LOAD_TEST_LIMITS.DURATION_S.MIN, MAX: durationSeconds },
		RAMP_DURATION_S: { MIN: LOAD_TEST_LIMITS.RAMP_DURATION_S.MIN, MAX: durationSeconds },
		ITERATIONS: { MIN: LOAD_TEST_LIMITS.ITERATIONS.MIN, MAX: iterations },
	};
}

const DURATION_UNIT_SECONDS: Record<string, number> = { ms: 0.001, s: 1, m: 60, h: 3600 };

/**
 * Seconds in a duration the engine accepts: digits with at most one decimal
 * point and an optional `ms`/`s`/`m`/`h` unit, where a bare number is seconds
 * (see `parse_duration_ms` in `engine/include/vayu/core/load_pacing.hpp`, which
 * rejects `1e3` and a signed value for the same reason this does). `null` for
 * anything else, including the absent duration of an open-ended run.
 */
export function durationSeconds(duration: string | undefined): number | null {
	if (!duration) return null;
	const match = /^\s*(\d+\.?\d*|\.\d+)\s*(ms|s|m|h)?\s*$/.exec(duration);
	if (!match) return null;
	const seconds = Number(match[1]) * (match[2] ? DURATION_UNIT_SECONDS[match[2]] : 1);
	return seconds > 0 ? seconds : null;
}
