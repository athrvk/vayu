/**
 * Copyright (c) 2026 Atharva Kusumbia
 *
 * This source code is licensed under the Apache 2.0 license found in the
 * LICENSE file in the "app" directory of this source tree.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const mockStreamOpened = vi.fn();
const mockStreamLost = vi.fn();
const mockStreamClosed = vi.fn();
const mockSetFinalReport = vi.fn();
const mockAddMetricsBatch = vi.fn();
const mockEngineStopped = vi.fn();
// Which run the dashboard is showing *right now*. Every writer names its run
// and the real store drops one for a run it is not holding
// (`dashboard-store.test.ts`), so what this suite pins is the run named.
const dashboard = {
	currentRunId: null as string | null,
	phase: { phase: "streaming" } as { phase: string },
};
// The user's standing answer to "keep this machine awake" (#1357), which the
// service reads at start. Off is the shipped default, so it is the default here.
const settings = { keepAwakeDuringRuns: false };
vi.mock("@/stores", async () => ({
	// The real predicate: what counts as a live run is not this suite's to restate.
	isDashboardRunLive: (
		await vi.importActual<typeof import("@/stores/dashboard-store")>("@/stores/dashboard-store")
	).isDashboardRunLive,
	useDashboardStore: {
		getState: () => ({
			currentRunId: dashboard.currentRunId,
			phase: dashboard.phase,
			loadTestConfig: null,
			streamOpened: mockStreamOpened,
			streamLost: mockStreamLost,
			streamClosed: mockStreamClosed,
			setFinalReport: mockSetFinalReport,
			addMetricsBatch: mockAddMetricsBatch,
			engineStopped: mockEngineStopped,
		}),
	},
	useClientSettingsStore: {
		getState: () => ({ liveRefreshMs: 0, keepAwakeDuringRuns: settings.keepAwakeDuringRuns }),
	},
	// The fraction a committed batch carries to the taskbar (#1362). No batch is
	// committed in this suite; the wiring has its own file.
	deriveRunProgress: () => null,
}));
vi.mock("./sse-client", () => ({ sseClient: { connect: vi.fn(), disconnect: vi.fn() } }));
vi.mock("./api", () => ({
	apiService: { getRunReport: vi.fn().mockResolvedValue({ summary: {}, latency: {} }) },
}));
const { mockWakeLockHold, mockWakeLockRelease } = vi.hoisted(() => ({
	mockWakeLockHold: vi.fn(),
	mockWakeLockRelease: vi.fn(),
}));
vi.mock("./wake-lock", () => ({
	wakeLock: { hold: mockWakeLockHold, release: mockWakeLockRelease },
	WAKE_LOCK_KEYS: { loadRun: "load-run", collectionRun: "collection-run" },
}));
// The system notification a terminal run posts (#1358). Mocked at the service
// boundary: whether the OS shows it is `electron/notify.ts`'s question, and
// whether the user asked for it is `services/notify.ts`'s.
const { mockNotifyPost } = vi.hoisted(() => ({ mockNotifyPost: vi.fn() }));
vi.mock("./notify", async (importOriginal) => ({
	...(await importOriginal<typeof import("./notify")>()),
	systemNotify: { post: mockNotifyPost, availability: vi.fn() },
}));
// The Dock/taskbar mark for a failed run (#1364), mocked at the same boundary
// as `notify` above: whether and how the OS shows it is `electron/os-icon.ts`'s
// question.
const { mockOsIconRunFailed, mockOsIconRunFinished } = vi.hoisted(() => ({
	mockOsIconRunFailed: vi.fn(),
	mockOsIconRunFinished: vi.fn(),
}));
vi.mock("./os-icon", () => ({
	osIcon: {
		captured: vi.fn(),
		inboxOpened: vi.fn(),
		runFailed: mockOsIconRunFailed,
		runFinished: mockOsIconRunFinished,
		recents: vi.fn(),
	},
}));

import { loadTestService, SETTLE_POLL_INTERVAL_MS, SETTLE_POLL_MAX_MS } from "./load-test-service";
import { sseClient } from "./sse-client";
import { apiService } from "./api";
import { WAKE_LOCK_KEYS } from "./wake-lock";
import { NOTIFY_KINDS } from "./notify";
import { queryClient } from "@/lib/query-client";
import { queryKeys } from "@/queries/keys";
import { ApiError } from "./http-client";
import { OUTCOME_TITLE, reportOutcome } from "@/components/shared/run-outcome";
import { resultSubtitle } from "@/modules/history/sidebar/result-subtitle";
import { formatValue } from "@/modules/history/main/components/run-comparison-format";

/**
 * `handleClose` is private; the SSE client is what calls it in production, with
 * the status off the engine's completion frame (#1415). `null` is a stream that
 * ended without one. `frame` says whether the engine's frame arrived at all
 * (#2140): a bare frame, as opposed to a connection that dropped.
 */
type CloseStatus = "completed" | "stopped" | "failed" | null;
function closeStream(
	status: CloseStatus = null,
	info: { frame: boolean } = { frame: false }
): Promise<void> {
	return (
		loadTestService as unknown as {
			handleClose: (status: CloseStatus, info: { frame: boolean }) => Promise<void>;
		}
	).handleClose(status, info);
}

describe("LoadTestService", () => {
	beforeEach(() => {
		vi.clearAllMocks();
		dashboard.currentRunId = null;
		dashboard.phase = { phase: "streaming" };
	});
	afterEach(() => loadTestService.stopMonitoring());

	it("connects to SSE synchronously (no setTimeout delay)", () => {
		loadTestService.startMonitoring("run_1");
		expect(sseClient.connect).toHaveBeenCalledTimes(1);
		expect(sseClient.connect).toHaveBeenCalledWith(
			"run_1",
			expect.any(Function),
			expect.any(Function),
			expect.any(Function),
			// No step handler - a load run emits none - but a monitor handler,
			// because a run configured with a `monitor` block streams its
			// scrapes on this same connection.
			undefined,
			expect.any(Function),
			// No plan handler either: that frame is a collection run's
			// denominator. Last is the hand-off - how this service hears that a
			// collection run took the shared client from it (#1417).
			undefined,
			expect.any(Function)
		);
	});

	it("fetches the stored report once when the run completes (terminal convergence)", async () => {
		dashboard.currentRunId = "run_2";
		loadTestService.startMonitoring("run_2");
		await closeStream();
		expect(apiService.getRunReport).toHaveBeenCalledWith("run_2");
		expect(mockSetFinalReport).toHaveBeenCalled();
	});

	/*
	 * A History tab opened on a running load test caches its mid-run report under
	 * the same key (#1934). The close must read the engine again - under the
	 * five-minute stale time it resolved from that copy and handed the dashboard,
	 * and the notification, a report that predates the run's end.
	 *
	 * Mutation check: restore `staleTime: RUNS_STALE_TIME_MS` in
	 * `fetchStoredReport` and both assertions redden.
	 */
	it("reads the report afresh when a mid-run copy of it is already cached", async () => {
		const midRun = { summary: {}, latency: {}, metadata: { status: "running" } };
		queryClient.setQueryData(queryKeys.runs.report("run_cached"), midRun, {
			updatedAt: Date.now() - 4000,
		});
		vi.mocked(apiService.getRunReport).mockResolvedValueOnce({
			summary: {},
			latency: {},
			metadata: { status: "completed" },
		} as never);
		dashboard.currentRunId = "run_cached";
		loadTestService.startMonitoring("run_cached");

		await closeStream("completed");

		expect(apiService.getRunReport).toHaveBeenCalledWith("run_cached");
		expect(mockSetFinalReport.mock.calls[0]?.[1]).toMatchObject({
			metadata: { status: "completed" },
		});
	});

	/*
	 * The status, the report and the per-tick series a History tab holds were
	 * all read while the run was live, and the series are cached as final. A
	 * tab that is mounted refetches on invalidation; one opened later finds the
	 * entries stale.
	 *
	 * Mutation check: drop `invalidateRunData` from `finishRun` and every key
	 * stays valid.
	 */
	it("invalidates what a History tab read while the run was live, once it ends", async () => {
		const runId = "run_invalidate";
		const keys = [
			queryKeys.runs.detail(runId),
			queryKeys.runs.report(runId),
			queryKeys.runs.timeSeries(runId),
			queryKeys.runs.monitorSeries(runId),
		];
		// The report is the one `fetchQuery` rewrites; the rest are written by hand.
		for (const key of keys) queryClient.setQueryData(key, { status: "running" });
		dashboard.currentRunId = runId;
		loadTestService.startMonitoring(runId);

		await closeStream("completed");

		for (const key of keys) {
			expect(queryClient.getQueryState(key)?.isInvalidated, JSON.stringify(key)).toBe(true);
		}
	});

	/*
	 * Finish run A, start run B before A's report comes back. The fetch is one
	 * local round trip, so the window is small and entirely reachable: A's
	 * report landed on B's dashboard, flipping a running test to "completed"
	 * with A's percentiles. The report is addressed to A, and the store drops
	 * a write for a run it is not holding (`run-supersession.test.ts` drives
	 * that against the real store).
	 */
	it("addresses a finished run's report to that run, not the one now shown", async () => {
		dashboard.currentRunId = "run_A";
		loadTestService.startMonitoring("run_A");

		let release: () => void = () => {};
		vi.mocked(apiService.getRunReport).mockImplementationOnce(
			() =>
				new Promise((resolve) => {
					release = () => resolve({ summary: {}, latency: {} } as never);
				})
		);

		const closed = closeStream();
		// The user starts run B while A's report is still in flight.
		dashboard.currentRunId = "run_B";
		release();
		await closed;

		expect(apiService.getRunReport).toHaveBeenCalledWith("run_A");
		expect(mockSetFinalReport).toHaveBeenCalledWith("run_A", expect.anything());
		expect(mockSetFinalReport).not.toHaveBeenCalledWith("run_B", expect.anything());
	});

	/*
	 * A stream can end with no `complete` frame while the engine is still
	 * running the load test (#1925). The stored report says so, and taking it
	 * as final painted Completed and removed Stop while the run kept going.
	 */
	describe("a stream that drops while the run is still going", () => {
		type Report = Awaited<ReturnType<typeof apiService.getRunReport>>;
		const reportWith = (status: string) =>
			({ summary: {}, latency: {}, metadata: { status } }) as unknown as Report;

		/*
		 * Mutation check: drop the `isRunInProgress` branch in `handleClose`
		 * and every assertion here reddens - the report is handed over as
		 * final, no error is set, and "Load test finished" is posted.
		 */
		it("raises the stream error and finalises and announces nothing", async () => {
			vi.mocked(apiService.getRunReport).mockResolvedValueOnce(reportWith("running"));
			dashboard.currentRunId = "run_drop_1";
			loadTestService.startMonitoring("run_drop_1");

			await closeStream(null);

			expect(mockStreamLost).toHaveBeenLastCalledWith(
				expect.any(String),
				expect.stringContaining("still running")
			);
			expect(mockSetFinalReport).not.toHaveBeenCalled();
			expect(mockNotifyPost).not.toHaveBeenCalled();
		});

		it("lets the same run be watched again", async () => {
			vi.mocked(apiService.getRunReport).mockResolvedValueOnce(reportWith("pending"));
			dashboard.currentRunId = "run_drop_2";
			loadTestService.startMonitoring("run_drop_2");
			await closeStream(null);
			expect(loadTestService.isMonitoring("run_drop_2")).toBe(false);

			loadTestService.startMonitoring("run_drop_2");

			expect(sseClient.connect).toHaveBeenCalledTimes(2);
		});

		/*
		 * The live copy went into the query cache under the run's report key,
		 * where a reader honouring the five-minute stale time would hand it back
		 * when the reconnected run really ends. The service's own read bypasses
		 * the cache, so this one asserts on the cache and on the final report.
		 * Mutation check: drop the invalidation in `loseStream` and the cached
		 * entry is no longer invalidated.
		 */
		it("reads a fresh report when the reconnected run ends", async () => {
			vi.mocked(apiService.getRunReport)
				.mockResolvedValueOnce(reportWith("running"))
				.mockResolvedValueOnce(reportWith("completed"));
			dashboard.currentRunId = "run_drop_3";
			loadTestService.startMonitoring("run_drop_3");
			await closeStream(null);

			loadTestService.startMonitoring("run_drop_3");
			await closeStream("completed");

			expect(mockSetFinalReport).toHaveBeenCalledTimes(1);
			expect(mockSetFinalReport.mock.calls[0]?.[1]).toMatchObject({
				metadata: { status: "completed" },
			});
		});

		it("marks the cached running report stale and leaves the run's other data alone", async () => {
			vi.mocked(apiService.getRunReport).mockResolvedValueOnce(reportWith("running"));
			const detailKey = queryKeys.runs.detail("run_drop_5");
			queryClient.setQueryData(detailKey, { status: "running" });
			dashboard.currentRunId = "run_drop_5";
			loadTestService.startMonitoring("run_drop_5");

			await closeStream(null);

			expect(
				queryClient.getQueryState(queryKeys.runs.report("run_drop_5"))?.isInvalidated
			).toBe(true);
			// Nothing ended, so the run's status is not stale.
			expect(queryClient.getQueryState(detailKey)?.isInvalidated).toBe(false);
		});

		/*
		 * The frame is the engine's word that the run ended; a stored row that
		 * has not caught up yet does not overrule it. Mutation check: drop the
		 * `status === null` half of the test and the stream error is raised for
		 * a run that finished.
		 */
		it("believes a completion frame over a report that still says running", async () => {
			vi.mocked(apiService.getRunReport).mockResolvedValueOnce(reportWith("running"));
			dashboard.currentRunId = "run_drop_4";
			loadTestService.startMonitoring("run_drop_4");
			mockStreamLost.mockClear();

			await closeStream("completed", { frame: true });

			expect(mockStreamLost).not.toHaveBeenCalled();
			expect(mockNotifyPost).toHaveBeenCalledWith(
				expect.objectContaining({ kind: NOTIFY_KINDS.loadRunFinished })
			);
		});
	});

	/*
	 * The engine's 60 s timeout ends the stream with a bare `complete` frame
	 * while the run is still being settled (#2140). The stored row catches up a
	 * moment later, so this is waited out; a dropped connection, which says
	 * nothing about the run, is not.
	 */
	describe("a completion frame that carries no status", () => {
		type Report = Awaited<ReturnType<typeof apiService.getRunReport>>;
		const reportWith = (status: string) =>
			({ summary: {}, latency: {}, metadata: { status } }) as unknown as Report;
		const getRunReport = vi.mocked(apiService.getRunReport);
		const INTERVAL_MS = SETTLE_POLL_INTERVAL_MS;
		const MAX_MS = SETTLE_POLL_MAX_MS;

		beforeEach(() => {
			vi.useFakeTimers();
		});
		afterEach(() => {
			// Stop first, so a wait the case left standing is cancelled against the
			// fake clock it was armed on.
			loadTestService.stopMonitoring();
			vi.useRealTimers();
			getRunReport.mockReset().mockResolvedValue({ summary: {}, latency: {} } as never);
		});

		/** Begin a run, end its stream with a bare frame, and sit mid-wait. */
		async function startWaiting(runId: string): Promise<{ closed: Promise<void> }> {
			dashboard.currentRunId = runId;
			getRunReport.mockResolvedValue(reportWith("running"));
			loadTestService.startMonitoring(runId);
			const closed = closeStream(null, { frame: true });
			await vi.advanceTimersByTimeAsync(INTERVAL_MS);
			// Boxed: an async function would otherwise await the promise it returns.
			return { closed };
		}

		/** The report now says completed: a wait still alive would finish the run. */
		async function letReportComplete(closed: Promise<void>): Promise<void> {
			getRunReport.mockResolvedValue(reportWith("completed"));
			mockStreamLost.mockClear();
			mockSetFinalReport.mockClear();
			mockNotifyPost.mockClear();
			getRunReport.mockClear();
			await vi.advanceTimersByTimeAsync(MAX_MS * 2);
			await closed;
			// Stale means silent on the wire too, not only on the dashboard.
			expect(getRunReport).not.toHaveBeenCalled();
		}

		/*
		 * Mutation check: send `onClose(null)` for both endings (or ignore
		 * `info.frame` in `handleClose`) and the stream error is raised at once,
		 * for a run that was seconds from done.
		 */
		it("finishes the run once the report settles, raising no error", async () => {
			dashboard.currentRunId = "run_settle_1";
			getRunReport
				.mockResolvedValueOnce(reportWith("running"))
				.mockResolvedValueOnce(reportWith("running"))
				.mockResolvedValueOnce(reportWith("completed"));
			loadTestService.startMonitoring("run_settle_1");
			mockStreamLost.mockClear();

			const closed = closeStream(null, { frame: true });
			await vi.advanceTimersByTimeAsync(INTERVAL_MS);
			// Still running on this read: nothing has been decided either way.
			expect(mockSetFinalReport).not.toHaveBeenCalled();
			expect(mockNotifyPost).not.toHaveBeenCalled();
			await vi.advanceTimersByTimeAsync(INTERVAL_MS);
			await closed;

			expect(getRunReport).toHaveBeenCalledTimes(3);
			expect(mockSetFinalReport.mock.calls[0]?.[1]).toMatchObject({
				metadata: { status: "completed" },
			});
			expect(mockNotifyPost).toHaveBeenCalledWith(
				expect.objectContaining({ kind: NOTIFY_KINDS.loadRunFinished })
			);
			expect(mockStreamLost).not.toHaveBeenCalled();
			expect(loadTestService.getActiveRunId()).toBeNull();
		});

		it("reports a stop the report settles on as a stop, and raises the cue (issue #3606)", async () => {
			dashboard.currentRunId = "run_settle_stop";
			getRunReport
				.mockResolvedValueOnce(reportWith("running"))
				.mockResolvedValueOnce(reportWith("stopped"));
			loadTestService.startMonitoring("run_settle_stop");
			mockNotifyPost.mockClear();
			mockOsIconRunFinished.mockClear();

			const closed = closeStream(null, { frame: true });
			await vi.advanceTimersByTimeAsync(INTERVAL_MS);
			await closed;

			expect(mockNotifyPost).toHaveBeenCalledTimes(1);
			expect(mockNotifyPost).toHaveBeenCalledWith(
				expect.objectContaining({
					kind: NOTIFY_KINDS.loadRunStopped,
					title: "Load test stopped",
				})
			);
			expect(mockOsIconRunFinished).toHaveBeenCalledTimes(1);
		});

		it("reports a failure the report settles on as a failure", async () => {
			dashboard.currentRunId = "run_settle_2";
			getRunReport
				.mockResolvedValueOnce(reportWith("running"))
				.mockResolvedValueOnce(reportWith("failed"));
			loadTestService.startMonitoring("run_settle_2");

			const closed = closeStream(null, { frame: true });
			await vi.advanceTimersByTimeAsync(INTERVAL_MS);
			await closed;

			expect(mockNotifyPost).toHaveBeenCalledWith(
				expect.objectContaining({ kind: NOTIFY_KINDS.loadRunFailed })
			);
		});

		it("keeps asking through a read that fails", async () => {
			dashboard.currentRunId = "run_settle_3";
			vi.spyOn(console, "warn").mockImplementation(() => {});
			getRunReport
				.mockResolvedValueOnce(reportWith("running"))
				// A 4xx is final to the query client, so the read fails at once
				// instead of sleeping through its retry backoff.
				.mockRejectedValueOnce(new ApiError(404, "NOT_FOUND", "no such run"))
				.mockResolvedValueOnce(reportWith("completed"));
			loadTestService.startMonitoring("run_settle_3");
			mockStreamLost.mockClear();

			const closed = closeStream(null, { frame: true });
			await vi.advanceTimersByTimeAsync(INTERVAL_MS * 2);
			await closed;

			expect(mockSetFinalReport).toHaveBeenCalledTimes(1);
			expect(mockStreamLost).not.toHaveBeenCalled();
		});

		/*
		 * Mutation check: drop the deadline from `waitForSettledReport` and the
		 * second half never raises the error.
		 */
		it("gives up after 30 s and raises the stream error", async () => {
			dashboard.currentRunId = "run_settle_4";
			getRunReport.mockResolvedValue(reportWith("running"));
			loadTestService.startMonitoring("run_settle_4");

			const closed = closeStream(null, { frame: true });
			await vi.advanceTimersByTimeAsync(INTERVAL_MS * 3);
			// Once for the close itself, then one per interval.
			expect(getRunReport).toHaveBeenCalledTimes(4);
			await vi.advanceTimersByTimeAsync(MAX_MS - INTERVAL_MS * 3 - 1);
			expect(mockStreamLost).not.toHaveBeenLastCalledWith(
				expect.any(String),
				expect.stringContaining("still running")
			);

			await vi.advanceTimersByTimeAsync(1);
			await closed;

			expect(mockStreamLost).toHaveBeenLastCalledWith(
				expect.any(String),
				expect.stringContaining("still running")
			);
			expect(mockSetFinalReport).not.toHaveBeenCalled();
			expect(mockNotifyPost).not.toHaveBeenCalled();
			expect(loadTestService.getActiveRunId()).toBeNull();
		});

		it("raises the stream error at once for a connection that dropped", async () => {
			dashboard.currentRunId = "run_settle_5";
			getRunReport.mockResolvedValue(reportWith("running"));
			loadTestService.startMonitoring("run_settle_5");

			// No timer is advanced: a close that waited would never resolve.
			await closeStream(null, { frame: false });

			expect(mockStreamLost).toHaveBeenLastCalledWith(
				expect.any(String),
				expect.stringContaining("still running")
			);
			expect(getRunReport).toHaveBeenCalledTimes(1);
		});

		it("does not wait on a report that already settled", async () => {
			dashboard.currentRunId = "run_settle_6";
			getRunReport.mockResolvedValue(reportWith("completed"));
			loadTestService.startMonitoring("run_settle_6");

			await closeStream(null, { frame: true });

			expect(mockSetFinalReport).toHaveBeenCalledTimes(1);
			expect(getRunReport).toHaveBeenCalledTimes(1);
		});

		/*
		 * A wait that outlives the thing that made it stale must do nothing:
		 * finish a run nobody is watching, announce it, or paint an error over
		 * the run that replaced it. Mutation check: remove the `generation`
		 * comparisons from `handleClose` and `waitForSettledReport` and every
		 * case here reddens.
		 */
		describe("a wait that has gone stale", () => {
			it("does nothing after the user stops the run", async () => {
				const { closed } = await startWaiting("run_stale_1");

				loadTestService.stopMonitoring();
				await letReportComplete(closed);

				expect(mockSetFinalReport).not.toHaveBeenCalled();
				expect(mockNotifyPost).not.toHaveBeenCalled();
				expect(mockStreamLost).not.toHaveBeenCalled();
			});

			it("does nothing after Reconnect watches the same run again", async () => {
				const { closed } = await startWaiting("run_stale_2");

				loadTestService.startMonitoring("run_stale_2");
				await letReportComplete(closed);

				expect(mockSetFinalReport).not.toHaveBeenCalled();
				expect(mockNotifyPost).not.toHaveBeenCalled();
				// The run is being watched again, and the old wait forgot it.
				expect(loadTestService.isMonitoring("run_stale_2")).toBe(true);
			});

			it("does nothing after a new run starts", async () => {
				const { closed } = await startWaiting("run_stale_3");

				loadTestService.startMonitoring("run_stale_4");
				await letReportComplete(closed);

				expect(mockSetFinalReport).not.toHaveBeenCalled();
				expect(mockNotifyPost).not.toHaveBeenCalled();
				expect(loadTestService.isMonitoring("run_stale_4")).toBe(true);
			});

			it("does nothing after the stream errors", async () => {
				const { closed } = await startWaiting("run_stale_5");
				vi.spyOn(console, "error").mockImplementation(() => {});

				(loadTestService as unknown as { handleError: (e: Error) => void }).handleError(
					new Error("The stream failed.")
				);
				await letReportComplete(closed);

				expect(mockSetFinalReport).not.toHaveBeenCalled();
				expect(mockNotifyPost).not.toHaveBeenCalled();
				expect(mockStreamLost).not.toHaveBeenCalled();
			});

			it("does nothing after another stream takes the client", async () => {
				const { closed } = await startWaiting("run_stale_6");

				(loadTestService as unknown as { handleSuperseded: () => void }).handleSuperseded();
				await letReportComplete(closed);

				expect(mockSetFinalReport).not.toHaveBeenCalled();
				expect(mockNotifyPost).not.toHaveBeenCalled();
				expect(mockStreamLost).not.toHaveBeenCalled();
			});
		});
	});

	// The guard this replaces asserted `store.reset()` was not called on start -
	// doing so nulls the currentRunId that startRun just registered and the
	// dashboard shows "no active tests". The store no longer has a `reset`, so
	// that mistake is now a compile error rather than a mock assertion. What is
	// still worth pinning is the positive form: start only opens the stream.
	/*
	 * The sidecar's `crashed` push, through `useEngineLifecycle` (#3605): the run
	 * ended with its engine, and the engine-lost notification is the only one
	 * the user gets. Mutation checks: drop `sseClient.disconnect()` from
	 * `handleEngineStopped` and the first case reddens (the `EventSource` keeps
	 * retrying the dead port); drop the `notifiedRunId` latch and the second
	 * does (the close already awaiting the report posts the run's ending);
	 * drop the store call outside the `activeRunId` guard and the third does.
	 */
	describe("an engine that stops under the run (#3605)", () => {
		type Report = Awaited<ReturnType<typeof apiService.getRunReport>>;
		const failedReport = {
			summary: { totalRequests: 40, errorRate: 0, partial: true },
			latency: {},
			metadata: { status: "failed" },
		} as unknown as Report;

		it("lets go of the stream, the wake lock and the run, and says nothing", () => {
			dashboard.currentRunId = "run_crash_1";
			loadTestService.startMonitoring("run_crash_1");

			loadTestService.handleEngineStopped();

			expect(sseClient.disconnect).toHaveBeenCalledTimes(1);
			expect(mockWakeLockRelease).toHaveBeenCalledWith(WAKE_LOCK_KEYS.loadRun);
			expect(mockEngineStopped).toHaveBeenCalledExactlyOnceWith("run_crash_1");
			expect(loadTestService.getActiveRunId()).toBeNull();
			expect(loadTestService.isMonitoring()).toBe(false);
			expect(mockNotifyPost).not.toHaveBeenCalled();
			expect(mockOsIconRunFailed).not.toHaveBeenCalled();
			expect(mockOsIconRunFinished).not.toHaveBeenCalled();
		});

		it("posts nothing when a close already reading the report lands after it", async () => {
			let answer: (report: Report) => void = () => undefined;
			vi.mocked(apiService.getRunReport).mockImplementationOnce(
				() => new Promise<Report>((resolve) => (answer = resolve))
			);
			dashboard.currentRunId = "run_crash_2";
			loadTestService.startMonitoring("run_crash_2");
			const closing = closeStream("completed", { frame: true });
			await vi.waitFor(() =>
				expect(apiService.getRunReport).toHaveBeenCalledWith("run_crash_2")
			);

			loadTestService.handleEngineStopped();
			answer(failedReport);
			await closing;

			expect(mockNotifyPost).not.toHaveBeenCalled();
		});

		it("settles the dashboard's run when no stream is attached to it", () => {
			// A lost or superseded stream leaves the run live with nothing watching.
			dashboard.currentRunId = "run_crash_3";

			loadTestService.handleEngineStopped();

			expect(mockEngineStopped).toHaveBeenCalledExactlyOnceWith("run_crash_3");
			expect(sseClient.disconnect).not.toHaveBeenCalled();
			expect(mockWakeLockRelease).not.toHaveBeenCalled();
		});

		// The answer `useEngineLifecycle` records beside the crash, for the
		// engine-lost notification's sentence. Mutation check: return `true`
		// unconditionally and the settled-run case reddens; return `false` and
		// the live cases do.
		it.each([
			[{ phase: "streaming" }, true],
			[{ phase: "streamLost" }, true],
			[{ phase: "awaitingReport", stopped: false }, true],
			[{ phase: "awaitingReport", stopped: true }, false],
			[{ phase: "reportError" }, false],
			[{ phase: "finished" }, false],
		])("answers whether the run was live: %j is %s", (phase, live) => {
			dashboard.currentRunId = "run_crash_5";
			dashboard.phase = phase;

			expect(loadTestService.handleEngineStopped()).toBe(live);
		});

		it("does nothing without a run", () => {
			expect(loadTestService.handleEngineStopped()).toBe(false);

			expect(mockEngineStopped).not.toHaveBeenCalled();
			expect(sseClient.disconnect).not.toHaveBeenCalled();
		});

		// The dashboard's mount check finding the run terminal once an engine is back.
		it("posts nothing when the stored report is found afterwards", () => {
			dashboard.currentRunId = "run_crash_4";
			loadTestService.startMonitoring("run_crash_4");
			loadTestService.handleEngineStopped();

			loadTestService.settleOnStoredReport("run_crash_4", failedReport);

			expect(mockNotifyPost).not.toHaveBeenCalled();
			expect(sseClient.disconnect).toHaveBeenCalledTimes(1);
		});
	});

	it("only opens the stream on start, touching no run state the caller registered", () => {
		loadTestService.startMonitoring("run_3");
		expect(mockStreamOpened).toHaveBeenCalledWith("run_3");
		expect(mockStreamLost).not.toHaveBeenCalled();
		expect(mockSetFinalReport).not.toHaveBeenCalled();
		expect(mockAddMetricsBatch).not.toHaveBeenCalled();
	});

	describe("wake lock (issue #1357)", () => {
		afterEach(() => {
			settings.keepAwakeDuringRuns = false;
		});

		it("holds nothing on start while the preference is off", () => {
			// The shipped default. Overriding the machine's power settings is the
			// user's decision, so a run takes no lock until they have made it -
			// `KeepAwakePrompt` is what asks, for a run long enough to matter.
			loadTestService.startMonitoring("run_4a");
			expect(mockWakeLockHold).not.toHaveBeenCalled();
		});

		it("holds the load-run key on start once the preference is on", () => {
			settings.keepAwakeDuringRuns = true;
			loadTestService.startMonitoring("run_4");
			// Pins the `wakeLock.hold(...)` call in `startMonitoring`, and the
			// condition around it: drop the condition and the case above fails,
			// drop the call and this one does.
			expect(mockWakeLockHold).toHaveBeenCalledWith(
				WAKE_LOCK_KEYS.loadRun,
				expect.any(String)
			);
		});

		it("releases the load-run key on stop", () => {
			loadTestService.startMonitoring("run_5");
			mockWakeLockRelease.mockClear();
			loadTestService.stopMonitoring();
			// Pins the `wakeLock.release(...)` call in `stopMonitoring`.
			expect(mockWakeLockRelease).toHaveBeenCalledWith(WAKE_LOCK_KEYS.loadRun);
		});

		it("releases the load-run key when the stream closes, before the report fetch resolves", async () => {
			dashboard.currentRunId = "run_6";
			loadTestService.startMonitoring("run_6");
			mockWakeLockRelease.mockClear();

			let releaseCalledBeforeFetch = false;
			vi.mocked(apiService.getRunReport).mockImplementationOnce(() => {
				// The lock must already be gone by the time the report fetch is
				// even asked for - reverting the release's position in `handleClose`
				// (moving it after the `await`) leaves this false.
				releaseCalledBeforeFetch = mockWakeLockRelease.mock.calls.length > 0;
				return Promise.resolve({ summary: {}, latency: {} } as never);
			});

			await closeStream();

			expect(releaseCalledBeforeFetch).toBe(true);
			expect(mockWakeLockRelease).toHaveBeenCalledWith(WAKE_LOCK_KEYS.loadRun);
		});

		it("releases the load-run key on a stream error", () => {
			loadTestService.startMonitoring("run_7");
			mockWakeLockRelease.mockClear();
			(loadTestService as unknown as { handleError: (e: Error) => void }).handleError(
				new Error("transport gone")
			);
			// Pins the `wakeLock.release(...)` call in `handleError`.
			expect(mockWakeLockRelease).toHaveBeenCalledWith(WAKE_LOCK_KEYS.loadRun);
		});
	});

	describe("system notifications (issue #1358)", () => {
		function failStream(message: string): void {
			(loadTestService as unknown as { handleError: (e: Error) => void }).handleError(
				new Error(message)
			);
		}

		it("posts what the run did, not that it is over", async () => {
			dashboard.currentRunId = "run_8";
			vi.mocked(apiService.getRunReport).mockResolvedValueOnce({
				summary: { totalRequests: 12400, errorRate: 0.3 },
				latency: { p95: 210.4 },
			} as never);
			loadTestService.startMonitoring("run_8");

			await closeStream();

			expect(mockNotifyPost).toHaveBeenCalledWith({
				kind: NOTIFY_KINDS.loadRunFinished,
				title: "Load test finished",
				body: "12,400 requests, p95 210ms, 0.3% errors",
				target: { view: "run", runId: "run_8" },
			});
		});

		it("floors an error rate that rounds to nothing at <0.1% (#4238)", async () => {
			dashboard.currentRunId = "run_8b";
			vi.mocked(apiService.getRunReport).mockResolvedValueOnce({
				summary: { totalRequests: 12400, errorRate: 0.03 },
				latency: { p95: 210.4 },
			} as never);
			loadTestService.startMonitoring("run_8b");

			await closeStream();

			expect(mockNotifyPost).toHaveBeenCalledWith(
				expect.objectContaining({ body: "12,400 requests, p95 210ms, <0.1% errors" })
			);
		});

		/*
		 * One stored error rate reads the same digits on the History row, in the Compare cell and in
		 * the completion notification (#4238). Mutation check: restore `formatPercent` in the notification
		 * or the Compare cell and this case reddens on `0.0%`.
		 */
		it("prints one error rate alike in the History row, the Compare cell and the notification", async () => {
			const errorRate = 0.03;
			dashboard.currentRunId = "run_8c";
			vi.mocked(apiService.getRunReport).mockResolvedValueOnce({
				summary: { totalRequests: 12400, errorRate },
				latency: { p95: 210.4 },
			} as never);
			loadTestService.startMonitoring("run_8c");

			await closeStream();

			const notification = mockNotifyPost.mock.calls[0]?.[0].body as string;
			const historyRow = resultSubtitle({ errorRate });
			const compareCell = formatValue({ metric: "summary.errorRate" }, errorRate);
			expect(compareCell).toBe("<0.1%");
			expect(historyRow).toBe(`${compareCell} errors`);
			expect(notification.endsWith(`${compareCell} errors`)).toBe(true);
		});

		/*
		 * The verdict is the banner's, in the notification (#3546): the same report
		 * reads Failed, Passed or Not judged, and a missed budget is the one the
		 * user must hear about, so it is `failed` kind even though the engine ended
		 * the run `completed`.
		 *
		 * Mutation check: drop the verdict from `terminalNotification`'s body and
		 * the three body assertions redden; drop `judgement?.outcome === "failed"`
		 * from `failed` and the missed-budget kind reddens.
		 */
		describe("the verdict (issue #3546)", () => {
			const budgetBlock = (missed: boolean) => ({
				checks: [
					{ metric: "latencyP50Ms", limit: 100, actual: 40, passed: true },
					{ metric: "latencyP95Ms", limit: 300, actual: 210, passed: true },
					{
						metric: "latencyP99Ms",
						limit: 400,
						actual: missed ? 900 : 380,
						passed: !missed,
					},
				],
				passed: missed ? 2 : 3,
				failed: missed ? 1 : 0,
			});
			const completed = (extra: Record<string, unknown>) =>
				({
					metadata: { status: "completed" },
					summary: { totalRequests: 12400, errorRate: 0 },
					latency: { p95: 210.4 },
					...extra,
				}) as never;

			async function endWith(runId: string, report: never | null): Promise<void> {
				dashboard.currentRunId = runId;
				if (report === null) {
					vi.mocked(apiService.getRunReport).mockRejectedValueOnce(
						new Error("engine gone")
					);
					vi.spyOn(console, "warn").mockImplementation(() => {});
				} else {
					vi.mocked(apiService.getRunReport).mockResolvedValueOnce(report);
				}
				loadTestService.startMonitoring(runId);
				await closeStream("completed");
			}

			it("posts a missed budget as a failure, with what was missed", async () => {
				await endWith("run_v1", completed({ thresholdValidation: budgetBlock(true) }));

				expect(mockNotifyPost).toHaveBeenCalledWith(
					expect.objectContaining({
						kind: NOTIFY_KINDS.loadRunFailed,
						title: "Load test failed",
						body: "Failed. 1 of 3 budgets missed: p99. 12,400 requests, p95 210ms, 0.0% errors",
					})
				);
				expect(mockOsIconRunFailed).toHaveBeenCalledTimes(1);
			});

			it("posts met budgets as a pass", async () => {
				await endWith("run_v2", completed({ thresholdValidation: budgetBlock(false) }));

				expect(mockNotifyPost).toHaveBeenCalledWith(
					expect.objectContaining({
						kind: NOTIFY_KINDS.loadRunFinished,
						body: "Passed. All 3 budgets met. 12,400 requests, p95 210ms, 0.0% errors",
					})
				);
				expect(mockOsIconRunFailed).not.toHaveBeenCalled();
			});

			it("posts a run that met its budgets but failed assertions as finished, saying why", async () => {
				await endWith(
					"run_v3",
					completed({
						thresholdValidation: budgetBlock(false),
						assertions: { exact: { passed: 95, failed: 5 } },
					})
				);

				expect(mockNotifyPost).toHaveBeenCalledWith(
					expect.objectContaining({
						kind: NOTIFY_KINDS.loadRunFinished,
						body: "Not judged. All 3 budgets met, but 5 assertions failed. 12,400 requests, p95 210ms, 0.0% errors",
					})
				);
			});

			it("posts a run with no budgets as finished, saying it was not judged", async () => {
				await endWith("run_v4", completed({}));

				expect(mockNotifyPost).toHaveBeenCalledWith(
					expect.objectContaining({
						kind: NOTIFY_KINDS.loadRunFinished,
						body: "Not judged. No budgets set. 0.0% errors. 12,400 requests, p95 210ms",
					})
				);
			});

			it("does not say the error rate twice when the verdict already does", async () => {
				await endWith(
					"run_v4b",
					completed({
						summary: { totalRequests: 12400, errorRate: 3 },
						thresholdValidation: budgetBlock(false),
					})
				);

				expect(mockNotifyPost).toHaveBeenCalledWith(
					expect.objectContaining({
						kind: NOTIFY_KINDS.loadRunFinished,
						body: "Not judged. All 3 budgets met, but 3.0% errors. 12,400 requests, p95 210ms",
					})
				);
			});

			it("leads with exactly the verdict the banner shows for the same report", async () => {
				const report = completed({ thresholdValidation: budgetBlock(true) });
				const judgement = reportOutcome(report);
				expect(judgement).not.toBeNull();

				await endWith("run_v4c", report);

				const body = mockNotifyPost.mock.calls[0]?.[0].body as string;
				expect(
					body.startsWith(`${OUTCOME_TITLE[judgement!.outcome]}. ${judgement!.reason}. `)
				).toBe(true);
			});

			it("keeps the numbers alone for a report that states no status", async () => {
				await endWith("run_v5", {
					summary: { totalRequests: 12400, errorRate: 0.3 },
					latency: { p95: 210.4 },
				} as never);

				expect(mockNotifyPost).toHaveBeenCalledWith(
					expect.objectContaining({
						kind: NOTIFY_KINDS.loadRunFinished,
						body: "12,400 requests, p95 210ms, 0.3% errors",
					})
				);
			});

			it("keeps the plain line when the report could not be read", async () => {
				await endWith("run_v6", null);

				expect(mockNotifyPost).toHaveBeenCalledWith(
					expect.objectContaining({
						kind: NOTIFY_KINDS.loadRunFinished,
						body: "Couldn't read this run's report.",
					})
				);
			});

			it("announces a stopped run as stopped, with its numbers and no verdict (issue #3606)", async () => {
				dashboard.currentRunId = "run_v7";
				vi.mocked(apiService.getRunReport).mockResolvedValueOnce(
					completed({ metadata: { status: "stopped" } })
				);
				loadTestService.startMonitoring("run_v7");

				await closeStream("stopped");

				expect(mockNotifyPost).toHaveBeenCalledWith(
					expect.objectContaining({
						kind: NOTIFY_KINDS.loadRunStopped,
						title: "Load test stopped",
						body: "12,400 requests, p95 210ms, 0.0% errors",
					})
				);
			});

			it("announces a stop the stored report records, when the frame carried no status", async () => {
				dashboard.currentRunId = "run_v7b";
				vi.mocked(apiService.getRunReport).mockResolvedValueOnce(
					completed({ metadata: { status: "stopped" } })
				);
				loadTestService.startMonitoring("run_v7b");

				await closeStream(null);

				expect(mockNotifyPost).toHaveBeenCalledWith(
					expect.objectContaining({
						kind: NOTIFY_KINDS.loadRunStopped,
						title: "Load test stopped",
					})
				);
			});

			it("announces a stop found on mount as stopped, with its numbers (settleOnStoredReport)", () => {
				loadTestService.startMonitoring("run_v7c");

				loadTestService.settleOnStoredReport(
					"run_v7c",
					completed({ metadata: { status: "stopped" } })
				);

				expect(mockNotifyPost).toHaveBeenCalledTimes(1);
				expect(mockNotifyPost).toHaveBeenCalledWith(
					expect.objectContaining({
						kind: NOTIFY_KINDS.loadRunStopped,
						title: "Load test stopped",
						body: "12,400 requests, p95 210ms, 0.0% errors",
					})
				);
			});

			it("leaves the stop the user pressed unchanged", () => {
				loadTestService.startMonitoring("run_v8");

				loadTestService.stopMonitoring();

				expect(mockNotifyPost).toHaveBeenCalledWith(
					expect.objectContaining({
						kind: NOTIFY_KINDS.loadRunStopped,
						body: "The run was stopped before it finished.",
					})
				);
			});

			it("posts a verdict found on mount the same way (settleOnStoredReport)", () => {
				loadTestService.startMonitoring("run_v9");

				loadTestService.settleOnStoredReport(
					"run_v9",
					completed({ thresholdValidation: budgetBlock(true) })
				);

				expect(mockNotifyPost).toHaveBeenCalledWith(
					expect.objectContaining({
						kind: NOTIFY_KINDS.loadRunFailed,
						body: "Failed. 1 of 3 budgets missed: p99. 12,400 requests, p95 210ms, 0.0% errors",
					})
				);
			});
		});

		it("reports the share of HTTP errors, not only transport failures (issue #2124)", async () => {
			// The report's errorRate is the one definition: 15 responses of 100 with a
			// 5xx status are errors even though every request got an answer.
			dashboard.currentRunId = "run_10";
			vi.mocked(apiService.getRunReport).mockResolvedValueOnce({
				summary: {
					totalRequests: 100,
					failedRequests: 15,
					httpErrorRequests: 15,
					noResponseRequests: 0,
					errorRate: 15,
				},
				statusCodes: { "200": 85, "500": 15 },
				latency: { p95: 50 },
			} as never);
			loadTestService.startMonitoring("run_10");

			await closeStream();

			expect(mockNotifyPost).toHaveBeenCalledWith(
				expect.objectContaining({ body: "100 requests, p95 50ms, 15.0% errors" })
			);
		});

		it("does not round a sub-millisecond p95 to 0ms (issue #2243)", async () => {
			dashboard.currentRunId = "run_11";
			vi.mocked(apiService.getRunReport).mockResolvedValueOnce({
				summary: { totalRequests: 500, errorRate: 0 },
				latency: { p95: 0.42 },
			} as never);
			loadTestService.startMonitoring("run_11");

			await closeStream();

			expect(mockNotifyPost).toHaveBeenCalledWith(
				expect.objectContaining({ body: "500 requests, p95 0.42ms, 0.0% errors" })
			);
		});

		it("does not report zeros as a measurement for a run with no summary (issue #2895)", async () => {
			dashboard.currentRunId = "run_13";
			vi.mocked(apiService.getRunReport).mockResolvedValueOnce({
				metadata: { status: "failed" },
				summary: { totalRequests: 0, errorRate: 0, summaryMissing: true },
				latency: { p95: 0 },
			} as never);
			loadTestService.startMonitoring("run_13");

			await closeStream();

			expect(mockNotifyPost).toHaveBeenCalledWith(
				expect.objectContaining({
					kind: NOTIFY_KINDS.loadRunFailed,
					body: "Failed. The run failed before it finished. The run ended before its totals were saved.",
				})
			);
		});

		it("gives a crashed run's last counts and leaves out the latency it never measured (issue #2895)", async () => {
			dashboard.currentRunId = "run_14";
			vi.mocked(apiService.getRunReport).mockResolvedValueOnce({
				metadata: { status: "failed" },
				summary: { totalRequests: 12400, errorRate: 0.3, partial: true },
				latency: { p95: 0 },
			} as never);
			loadTestService.startMonitoring("run_14");

			await closeStream();

			expect(mockNotifyPost).toHaveBeenCalledWith(
				expect.objectContaining({
					kind: NOTIFY_KINDS.loadRunFailed,
					body: "Failed. The run failed before it finished. At least 12,400 requests, 0.3% errors, latency not recorded",
				})
			);
		});

		it("says so plainly when the report cannot supply the numbers", async () => {
			// The shipped fixture for a report the engine answered with nothing
			// usable. Reverting `runSummaryLine`'s checks turns this body into
			// "0 requests, p95 0ms, 0.0% errors" - numbers the user would read as
			// their run's own.
			dashboard.currentRunId = "run_9";
			loadTestService.startMonitoring("run_9");

			await closeStream();

			expect(mockNotifyPost).toHaveBeenCalledWith(
				expect.objectContaining({
					kind: NOTIFY_KINDS.loadRunFinished,
					body: "Couldn't read this run's report.",
				})
			);
		});

		it("posts the failure, with the reason", () => {
			loadTestService.startMonitoring("run_10");

			failStream("transport gone");

			expect(mockNotifyPost).toHaveBeenCalledWith({
				kind: NOTIFY_KINDS.loadRunFailed,
				title: "Lost live updates for this load test",
				body: "transport gone The load test itself is unaffected.",
				target: { view: "run", runId: "run_10" },
			});
		});

		it("posts once for a run that fails and then closes", async () => {
			dashboard.currentRunId = "run_11";
			loadTestService.startMonitoring("run_11");

			failStream("transport gone");
			await closeStream();

			// Pins the per-run latch. Drop it and a failed run tells the user twice,
			// the second time that it "finished".
			expect(mockNotifyPost).toHaveBeenCalledTimes(1);
			expect(mockNotifyPost).toHaveBeenCalledWith(
				expect.objectContaining({ kind: NOTIFY_KINDS.loadRunFailed })
			);
		});

		it("posts a run found terminal on mount as how it ended, once, never as stopped (issue #3380)", () => {
			loadTestService.startMonitoring("run_13");

			loadTestService.settleOnStoredReport("run_13", {
				metadata: { status: "completed" },
				summary: { totalRequests: 40, errorRate: 0 },
				latency: { p95: 12 },
			} as never);
			// A late close for the same run must not post a second one.
			loadTestService.stopMonitoring();

			expect(mockNotifyPost).toHaveBeenCalledTimes(1);
			expect(mockNotifyPost).toHaveBeenCalledWith(
				expect.objectContaining({ kind: NOTIFY_KINDS.loadRunFinished })
			);
			expect(sseClient.disconnect).toHaveBeenCalled();
			expect(loadTestService.getActiveRunId()).toBeNull();
		});

		it("posts a failed run found terminal on mount as failed (issue #3380)", () => {
			loadTestService.startMonitoring("run_14");

			loadTestService.settleOnStoredReport("run_14", {
				metadata: { status: "failed" },
			} as never);

			expect(mockNotifyPost).toHaveBeenCalledTimes(1);
			expect(mockNotifyPost).toHaveBeenCalledWith(
				expect.objectContaining({ kind: NOTIFY_KINDS.loadRunFailed })
			);
		});

		it("does nothing for a run it is not attached to (issue #3380)", () => {
			loadTestService.startMonitoring("run_15");

			loadTestService.settleOnStoredReport("run_other", {
				metadata: { status: "completed" },
			} as never);

			expect(mockNotifyPost).not.toHaveBeenCalled();
			expect(loadTestService.getActiveRunId()).toBe("run_15");
		});

		it("posts a stop as a stop", () => {
			loadTestService.startMonitoring("run_12");

			loadTestService.stopMonitoring();

			expect(mockNotifyPost).toHaveBeenCalledWith(
				expect.objectContaining({ kind: NOTIFY_KINDS.loadRunStopped })
			);
		});
	});

	describe("Dock/taskbar mark for a failed run (issue #1364)", () => {
		function failStream(message: string): void {
			(loadTestService as unknown as { handleError: (e: Error) => void }).handleError(
				new Error(message)
			);
		}

		it("marks the icon when a run fails", () => {
			loadTestService.startMonitoring("run_13");

			failStream("transport gone");

			expect(mockOsIconRunFailed).toHaveBeenCalledTimes(1);
		});

		/*
		 * Mutation check: call `osIcon.runFailed()` beside `runProgress.fail` in
		 * `handleError` instead of inside `notifyTerminal`, and this reddens -
		 * `notifyTerminal`'s `notifiedRunId` latch is what a genuinely once-only
		 * mark depends on; a call sitting beside `runProgress.fail` would fire
		 * again for a run whose failure had already been reported.
		 */
		it("does not mark the icon a second time for a run already reported failed", async () => {
			dashboard.currentRunId = "run_14";
			loadTestService.startMonitoring("run_14");

			failStream("transport gone");
			await closeStream();

			expect(mockOsIconRunFailed).toHaveBeenCalledTimes(1);
		});

		it("does not mark the icon for a run that finishes cleanly", async () => {
			dashboard.currentRunId = "run_15";
			loadTestService.startMonitoring("run_15");

			await closeStream();

			expect(mockOsIconRunFailed).not.toHaveBeenCalled();
		});

		/*
		 * The quieter cue (#1364 item 4): a run the user was not watching ended,
		 * so the taskbar button flashes where the notification they turned off
		 * would have spoken. The service sends it for every terminal state; the
		 * opt-in check and the platform rules are the two layers below.
		 *
		 * Mutation check: drop the `runFinished` call from `notifyTerminal` and
		 * this reddens - a user with notifications off would get nothing at all
		 * when a run ends, which is the gap the cue exists to close.
		 */
		it("raises the quieter end-of-run cue for a run that finished", async () => {
			dashboard.currentRunId = "run_15b";
			loadTestService.startMonitoring("run_15b");

			await closeStream();

			expect(mockOsIconRunFinished).toHaveBeenCalledTimes(1);
		});

		/*
		 * #1415: until the completion frame's status was read, every terminal
		 * close reported `loadRunFinished` - so a failed run notified "finished",
		 * left the taskbar bar unmarked and never reached this icon mark at all.
		 *
		 * Mutation check: go back to the unconditional `loadRunFinished` and
		 * this reddens, which is the whole of what #1415 was.
		 */
		it("marks the icon when the engine's frame says the run failed", async () => {
			dashboard.currentRunId = "run_15d";
			loadTestService.startMonitoring("run_15d");

			await closeStream("failed");

			expect(mockOsIconRunFailed).toHaveBeenCalledTimes(1);
			expect(mockNotifyPost).toHaveBeenCalledWith(
				expect.objectContaining({ kind: NOTIFY_KINDS.loadRunFailed })
			);
		});

		/*
		 * The fallback, for a stream that ended without a frame - a dropped
		 * connection, or an engine older than #1415's change. Mutation check:
		 * drop the `reportStatus` half and this reddens while the case above
		 * still passes, which is why both are here.
		 */
		it("falls back to the stored report when the frame carried no status", async () => {
			vi.mocked(apiService.getRunReport).mockResolvedValueOnce({
				summary: {},
				latency: {},
				metadata: { status: "failed" },
			} as Awaited<ReturnType<typeof apiService.getRunReport>>);
			dashboard.currentRunId = "run_15e";
			loadTestService.startMonitoring("run_15e");

			await closeStream(null);

			expect(mockOsIconRunFailed).toHaveBeenCalledTimes(1);
		});

		/*
		 * #1415's fourth criterion. The report fetch is the source of the
		 * notification's body, not of its kind, and it can fail - so a failure
		 * that could not be read must still be reported as one rather than
		 * quietly reported as success.
		 *
		 * Mutation check: read the kind from `reportStatus` alone and this
		 * reddens, because there is no report to read it from.
		 */
		it("still reports a failure when the frame said so and the report could not be read", async () => {
			vi.mocked(apiService.getRunReport).mockRejectedValueOnce(new Error("engine gone"));
			vi.spyOn(console, "warn").mockImplementation(() => {});
			dashboard.currentRunId = "run_15g";
			loadTestService.startMonitoring("run_15g");

			await closeStream("failed");

			expect(mockOsIconRunFailed).toHaveBeenCalledTimes(1);
			expect(mockNotifyPost).toHaveBeenCalledWith(
				expect.objectContaining({
					kind: NOTIFY_KINDS.loadRunFailed,
					body: "Couldn't read this run's report.",
				})
			);
		});

		it("still says finished when neither the frame nor the report says otherwise", async () => {
			dashboard.currentRunId = "run_15f";
			loadTestService.startMonitoring("run_15f");

			await closeStream("completed");

			expect(mockOsIconRunFailed).not.toHaveBeenCalled();
			expect(mockNotifyPost).toHaveBeenCalledWith(
				expect.objectContaining({ kind: NOTIFY_KINDS.loadRunFinished })
			);
		});

		/*
		 * Mutation check: skip the cue by kind (`kind !== loadRunStopped`) instead
		 * of by who stopped it and these two redden - a stop from MCP or History
		 * is the user elsewhere, which is the case the cue exists for (#3606).
		 */
		it("raises the cue for a stop learned from the stream", async () => {
			dashboard.currentRunId = "run_15h";
			loadTestService.startMonitoring("run_15h");

			await closeStream("stopped");

			expect(mockOsIconRunFinished).toHaveBeenCalledTimes(1);
		});

		it("raises the cue for a stop learned from the stored report", () => {
			loadTestService.startMonitoring("run_15i");

			loadTestService.settleOnStoredReport("run_15i", {
				metadata: { status: "stopped" },
			} as never);

			expect(mockOsIconRunFinished).toHaveBeenCalledTimes(1);
		});

		it("raises no cue for a run the user stopped themselves", () => {
			loadTestService.startMonitoring("run_15c");

			loadTestService.stopMonitoring();

			expect(mockOsIconRunFinished).not.toHaveBeenCalled();
		});

		it("does not mark the icon for a run the user stopped", () => {
			loadTestService.startMonitoring("run_16");

			loadTestService.stopMonitoring();

			expect(mockOsIconRunFailed).not.toHaveBeenCalled();
		});
	});
});
