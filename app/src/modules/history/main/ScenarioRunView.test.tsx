/**
 * @vitest-environment jsdom
 */
/**
 * Copyright (c) 2026 Atharva Kusumbia
 *
 * This source code is licensed under the Apache 2.0 license found in the
 * LICENSE file in the "app" directory of this source tree.
 */

/**
 * The collection-run tab.
 *
 * Five things are worth pinning here and none of them are layout: that a live
 * `step` event reaches the list, that all four outcomes render distinctly and
 * `skipped` is counted apart from `passed`, that a stored step's response comes
 * back through the shared restore path rather than a second reading of the
 * trace, that a run whose step store filled says so, and that a live run can be
 * stopped from here while a finished one offers nothing to stop.
 */

import type { ReactElement } from "react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, within, fireEvent, act, waitFor } from "@testing-library/react";
import ScenarioRunView from "./ScenarioRunView";
import { TooltipProvider } from "@/components/ui/tooltip";
import { useDataFileStore, useScenarioRunStore, useToastStore } from "@/stores";
import { formatNumber } from "@/lib/format-number";
import type { Run, RunReport, StepOutcome } from "@/types";
import { bindDataFile } from "@/test/file-bindings.testkit";

const reportQuery = {
	data: undefined as RunReport | undefined,
	isLoading: false,
};

// The three the run's `SentRequestScope` resolves its variables from: none are defined here.
vi.mock("@/queries", () => ({
	useRunReportQuery: () => reportQuery,
	useGlobalsQuery: () => ({ data: undefined }),
	useCollectionsQuery: () => ({ data: undefined }),
	useEnvironmentsQuery: () => ({ data: undefined }),
}));

const stopRun = vi.fn<(id: string) => Promise<unknown>>();

vi.mock("@/services/api", () => ({
	apiService: {
		stopRun: (id: string) => stopRun(id),
	},
}));

// Monaco under the response body is irrelevant to every question here and
// costs a jsdom mount per expanded row.
vi.mock("@/components/shared/response-viewer/ResponseBody", () => ({
	default: ({ body }: { body: string }) => <div data-testid="response-body">{body}</div>,
}));

const RUN: Run = { id: "run-1", type: "scenario", status: "completed", startTime: 1, endTime: 2 };

function report(partial: Partial<RunReport>): RunReport {
	return {
		summary: {
			totalRequests: 0,
			successfulRequests: 0,
			failedRequests: 0,
			errorRate: 0,
			totalDurationSeconds: 0,
			avgRps: 0,
		},
		latency: { min: 0, max: 0, avg: 0, p50: 0, p90: 0, p95: 0, p99: 0 },
		statusCodes: {},
		errors: { total: 0, withDetails: 0, types: {} },
		...partial,
	};
}

function storedStep(
	iteration: number,
	stepIndex: number,
	outcome: StepOutcome,
	overrides: {
		name?: string;
		body?: string;
		statusCode?: number;
		dataRowIndex?: number;
		stepsNotRun?: number;
	} = {}
) {
	return {
		timestamp: 1_700_000_000_000,
		statusCode: overrides.statusCode ?? 200,
		statusText: "OK",
		latencyMs: 12.5,
		trace: {
			iteration,
			stepIndex,
			dataRowIndex: overrides.dataRowIndex,
			stepsNotRun: overrides.stepsNotRun,
			stepName: overrides.name ?? `Step ${stepIndex + 1}`,
			requestId: `req_${stepIndex}`,
			outcome,
			request: { method: "GET", url: "https://example.test/", headers: {} },
			response: {
				headers: { "content-type": "application/json" },
				body: overrides.body ?? '{"ok":true}',
			},
		},
	};
}

/** The four-number summary chips, read by their data attribute. */
function outcomeCount(outcome: StepOutcome): string {
	const chip = document.querySelector(`[data-outcome-count="${outcome}"]`);
	return chip?.textContent ?? "";
}

beforeEach(() => {
	reportQuery.data = undefined;
	reportQuery.isLoading = false;
	useScenarioRunStore.setState({
		runId: null,
		steps: [],
		plan: null,
		isStreaming: false,
		error: null,
		endedByEngineStop: false,
	});
	stopRun.mockReset();
	stopRun.mockResolvedValue({});
	useToastStore.setState({ toasts: [] });
});

/** The Stop control, or null when the tab is not offering one. */
function stopButton(): HTMLElement | null {
	return screen.queryByRole("button", { name: /^stop/i });
}

describe("live progress", () => {
	it("advances the list as step events arrive", () => {
		render(<ScenarioRunView run={{ ...RUN, status: "running" }} />);

		expect(screen.getByText(/waiting for the first step/i)).toBeTruthy();

		act(() => {
			const store = useScenarioRunStore.getState();
			store.startRun("run-1");
			store.addSteps("run-1", [
				{
					iteration: 0,
					stepIndex: 0,
					name: "Log in",
					outcome: "passed",
					statusCode: 200,
					latencyMs: 40,
				},
			]);
		});

		expect(screen.getByText("Log in")).toBeTruthy();

		act(() => {
			useScenarioRunStore.getState().addSteps("run-1", [
				{
					iteration: 0,
					stepIndex: 1,
					name: "Browse",
					outcome: "failed",
					statusCode: 200,
					latencyMs: 12,
				},
			]);
		});

		expect(screen.getByText("Browse")).toBeTruthy();
		expect(outcomeCount("passed")).toContain("1");
		expect(outcomeCount("failed")).toContain("1");
	});

	it("does not duplicate a row when the stream replays after a gap", () => {
		render(<ScenarioRunView run={{ ...RUN, status: "running" }} />);

		act(() => {
			const store = useScenarioRunStore.getState();
			store.startRun("run-1");
			for (const step of [0, 1, 0, 1]) {
				store.addSteps("run-1", [
					{
						iteration: 0,
						stepIndex: step,
						name: `Step ${step + 1}`,
						outcome: "passed",
						statusCode: 200,
						latencyMs: 1,
					},
				]);
			}
		});

		expect(screen.getAllByText("Step 1")).toHaveLength(1);
		expect(outcomeCount("passed")).toContain("2");
	});

	it("ignores steps belonging to a different run", () => {
		render(<ScenarioRunView run={{ ...RUN, status: "running" }} />);

		act(() => {
			const store = useScenarioRunStore.getState();
			// A second run started elsewhere; this tab is not it.
			store.startRun("run-2");
			store.addSteps("run-2", [
				{
					iteration: 0,
					stepIndex: 0,
					name: "Somebody else's step",
					outcome: "passed",
					statusCode: 200,
					latencyMs: 1,
				},
			]);
		});

		expect(screen.queryByText("Somebody else's step")).toBeNull();
	});
});

describe("outcomes", () => {
	it("renders all four distinctly and counts skipped apart from passed", () => {
		reportQuery.data = report({
			results: [
				storedStep(0, 0, "passed", { name: "One" }),
				storedStep(0, 1, "failed", { name: "Two" }),
				storedStep(0, 2, "skipped", { name: "Three" }),
				storedStep(0, 3, "errored", { name: "Four" }),
			],
			scenario: {
				iterations: 1,
				iterationsCompleted: 1,
				stepsExecuted: 4,
				passed: 1,
				failed: 1,
				skipped: 1,
				errored: 1,
				stepsStored: 4,
				stepsDropped: 0,
			},
		});

		render(<ScenarioRunView run={RUN} />);

		// Four separate numbers, not two. Fold `skipped` into `passed` and the
		// first two assertions flip to 2 and 0.
		expect(outcomeCount("passed")).toContain("1");
		expect(outcomeCount("skipped")).toContain("1");
		expect(outcomeCount("failed")).toContain("1");
		expect(outcomeCount("errored")).toContain("1");

		// And each row wears its own outcome, so a skipped step is never dressed
		// as a pass on the row either.
		for (const outcome of ["passed", "failed", "skipped", "errored"]) {
			expect(screen.getAllByText(outcome).length).toBeGreaterThan(0);
		}
	});

	/**
	 * #3397. A step a Stop cut short has its own chip beside the four, drawn only
	 * for a run that has one: "0 stopped" on every other run is noise.
	 */
	it("draws a stopped chip for a run a Stop cut short, and none otherwise", () => {
		const summary = {
			iterations: 1,
			iterationsCompleted: 0,
			stepsExecuted: 3,
			passed: 2,
			failed: 0,
			skipped: 0,
			errored: 0,
			stepsStored: 3,
			stepsDropped: 0,
		};
		reportQuery.data = report({
			results: [storedStep(0, 0, "passed"), storedStep(0, 2, "stopped", { name: "Cut" })],
			scenario: { ...summary, stopped: 1 },
		});
		const { unmount } = render(<ScenarioRunView run={RUN} />);

		expect(outcomeCount("stopped")).toContain("1");
		// A stopped step is in no failure chip.
		expect(outcomeCount("failed")).toContain("0");
		expect(outcomeCount("errored")).toContain("0");
		unmount();

		// A summary stored before `stopped` existed has no key at all.
		reportQuery.data = report({
			results: [storedStep(0, 0, "passed")],
			scenario: summary,
		});
		render(<ScenarioRunView run={RUN} />);

		expect(document.querySelector('[data-outcome-count="stopped"]')).toBeNull();
		expect(outcomeCount("passed")).toContain("2");
	});

	/**
	 * Issue #726. Thinning drops passing rows only, so tallying the rows makes
	 * the `passed` chip mean something different per run size - and disagree
	 * with the step total in the same header strip.
	 */
	it("counts the whole run on a thinned run, not the rows that survived", () => {
		reportQuery.data = report({
			// One row kept out of 6,000 executed - the failure, as thinning
			// guarantees.
			results: [storedStep(0, 0, "failed", { name: "Kept" })],
			scenario: {
				iterations: 1,
				iterationsCompleted: 1,
				stepsExecuted: 6_000,
				passed: 5_990,
				failed: 10,
				skipped: 0,
				errored: 0,
				stepsStored: 1,
				stepsDropped: 5_999,
			},
		});

		render(<ScenarioRunView run={RUN} />);

		// Tally the rows and this reads "0 passed" beside a header claiming
		// 6,000 steps.
		expect(outcomeCount("passed")).toContain(formatNumber(5_990));
		expect(outcomeCount("failed")).toContain("10");
	});

	it("falls back to the streaming rows while the run has no report yet", () => {
		render(<ScenarioRunView run={{ ...RUN, status: "running" }} />);

		act(() => {
			const store = useScenarioRunStore.getState();
			store.startRun("run-1");
			store.addSteps("run-1", [
				{
					iteration: 0,
					stepIndex: 0,
					name: "Log in",
					outcome: "passed",
					statusCode: 200,
					latencyMs: 40,
				},
			]);
		});

		// The report's totals are the truth once it exists; until then the only
		// evidence is what has streamed, and four zeros would be wrong.
		expect(outcomeCount("passed")).toContain("1");
	});

	it("gives a skipped step a different row treatment than a passed one", () => {
		reportQuery.data = report({
			results: [
				storedStep(0, 0, "passed", { name: "Ran" }),
				storedStep(0, 1, "skipped", { name: "Did not run" }),
			],
		});

		render(<ScenarioRunView run={RUN} />);

		const passedRow = screen.getByText("Ran").closest("button")!;
		const skippedRow = screen.getByText("Did not run").closest("button")!;

		// The icon is what says "this one did not run" at a glance; sharing the
		// passed tint is the false-pass this pins against.
		const tint = (row: Element) =>
			Array.from(row.querySelectorAll("svg"))
				.map((n) => n.getAttribute("class") ?? "")
				.join(" ");
		expect(tint(passedRow)).toContain("text-status-success-text");
		expect(tint(skippedRow)).not.toContain("text-status-success-text");
	});
});

describe("stored step results", () => {
	it("restores a step's response through the shared restore path", () => {
		reportQuery.data = report({
			results: [storedStep(0, 0, "passed", { name: "Log in", body: '{"token":"abc"}' })],
		});

		render(<ScenarioRunView run={RUN} />);
		fireEvent.click(screen.getByText("Log in").closest("button")!);

		// The body reaches the pane, which only happens through
		// `responseFromRunResult` - the row itself never reads `trace.response`.
		expect(screen.getByTestId("response-body").textContent).toContain("abc");
	});

	it("shows the truncation notice a stored slice carries", () => {
		const step = storedStep(0, 0, "passed", { name: "Big" });
		step.trace.response = {
			...step.trace.response,
			bodyTruncated: true,
			bodyBytes: 1_048_576,
		} as never;
		reportQuery.data = report({ results: [step] });

		render(<ScenarioRunView run={RUN} />);
		fireEvent.click(screen.getByText("Big").closest("button")!);

		expect(screen.getByText(/body truncated for storage/i)).toBeTruthy();
	});

	it("expands a live row that has no stored exchange yet without inventing one", () => {
		render(<ScenarioRunView run={{ ...RUN, status: "running" }} />);
		act(() => {
			const store = useScenarioRunStore.getState();
			store.startRun("run-1");
			store.addSteps("run-1", [
				{
					iteration: 0,
					stepIndex: 0,
					name: "In flight",
					outcome: "passed",
					statusCode: 200,
					latencyMs: 5,
				},
			]);
		});

		fireEvent.click(screen.getByText("In flight").closest("button")!);

		expect(screen.queryByTestId("response-body")).toBeNull();
		// Not an empty panel, though: an accordion that opens onto nothing at
		// all reads as a broken app rather than as a step whose exchange has
		// not been written yet, which is what it is.
		expect(screen.getByText(/once the run finishes/i)).toBeTruthy();
	});
});

describe("iterations", () => {
	it("labels rows by iteration once a run has more than one", () => {
		reportQuery.data = report({
			results: [
				storedStep(0, 0, "passed", { name: "Only step" }),
				storedStep(1, 0, "passed", { name: "Only step" }),
			],
		});

		render(<ScenarioRunView run={RUN} />);

		expect(screen.getByText("Iteration 1")).toBeTruthy();
		expect(screen.getByText("Iteration 2")).toBeTruthy();
	});

	it("names the data row an iteration bound, beside the iteration", () => {
		// Two iterations over one row: the numbers disagree, which is exactly
		// what the row label is for - "Iteration 2" alone cannot say that this
		// pass re-used row 1.
		reportQuery.data = report({
			results: [
				storedStep(0, 0, "passed", { name: "Only step", dataRowIndex: 0 }),
				storedStep(1, 0, "passed", { name: "Only step", dataRowIndex: 0 }),
			],
		});

		render(<ScenarioRunView run={RUN} />);

		expect(screen.getAllByText("Iteration 1 · Row 1")).toHaveLength(1);
		expect(screen.getAllByText("Iteration 2 · Row 1")).toHaveLength(1);
	});

	it("says nothing about a data row for a run that had none", () => {
		reportQuery.data = report({
			results: [
				storedStep(0, 0, "passed", { name: "Only step" }),
				storedStep(1, 0, "passed", { name: "Only step" }),
			],
		});

		render(<ScenarioRunView run={RUN} />);

		expect(screen.queryByText(/Row/)).toBeNull();
	});

	it("says nothing about iterations for a single pass", () => {
		reportQuery.data = report({ results: [storedStep(0, 0, "passed", { name: "Only" })] });

		render(<ScenarioRunView run={RUN} />);

		expect(screen.queryByText(/^Iteration/)).toBeNull();
	});
});

describe("thinned results", () => {
	it("discloses what a filled step store dropped", () => {
		reportQuery.data = report({
			results: [storedStep(0, 0, "failed", { name: "Kept" })],
			scenario: {
				iterations: 1,
				iterationsCompleted: 1,
				stepsExecuted: 10_000,
				passed: 9_999,
				failed: 1,
				skipped: 0,
				errored: 0,
				stepsStored: 5_000,
				stepsDropped: 5_000,
			},
		});

		render(<ScenarioRunView run={RUN} />);

		const notice = screen.getByText(/bounded step storage/i).closest("div")!;
		expect(within(notice).getByText(/5,000/)).toBeTruthy();
		expect(notice.textContent).toContain("every step that did not pass was kept");
	});

	it("stays silent when the run dropped nothing", () => {
		reportQuery.data = report({
			results: [storedStep(0, 0, "passed", { name: "Kept" })],
			scenario: {
				iterations: 1,
				iterationsCompleted: 1,
				stepsExecuted: 1,
				passed: 1,
				failed: 0,
				skipped: 0,
				errored: 0,
				stepsStored: 1,
				stepsDropped: 0,
			},
		});

		render(<ScenarioRunView run={RUN} />);

		expect(screen.queryByText(/bounded step storage/i)).toBeNull();
	});
});

describe("HTTP/2 fallback", () => {
	const withDowngraded = (httpVersionDowngraded: number | undefined) => {
		const base = report({
			results: [storedStep(0, 0, "passed")],
			scenario: {
				iterations: 1,
				iterationsCompleted: 1,
				stepsExecuted: 1,
				passed: 1,
				failed: 0,
				skipped: 0,
				errored: 0,
				stepsStored: 1,
				stepsDropped: 0,
			},
		});
		reportQuery.data = { ...base, summary: { ...base.summary, httpVersionDowngraded } };
	};

	it("counts the requests that fell back when there were any", () => {
		withDowngraded(40);

		render(<ScenarioRunView run={RUN} />);

		const note = screen.getByText("HTTP/2 not negotiated");
		expect(note.closest("[title]")?.getAttribute("title")).toContain(
			"40 of this run's requests"
		);
	});

	it.each([
		["none fell back", 0],
		["the report predates the count", undefined],
	])("says nothing when %s", (_case, count) => {
		withDowngraded(count);

		render(<ScenarioRunView run={RUN} />);

		expect(screen.queryByText("HTTP/2 not negotiated")).toBeNull();
	});
});

/** A collection run whose snapshot manifest names the data file that drove it (#2051). */
function runWithDataFile(file: {
	dataFileName?: string;
	dataFileHash?: string;
	dataFileCastNumbers?: boolean;
}): Run {
	return { ...RUN, configSnapshot: { scenario: { collectionId: "col_1", ...file } } };
}

describe("the data file the run was driven by", () => {
	const HASH_A = "a".repeat(64);
	const HASH_B = "b".repeat(64);

	beforeEach(() => {
		vi.unstubAllGlobals();
		useDataFileStore.setState({ locations: {} });
	});

	it("is named in the header from the snapshot's scenario block", () => {
		render(<ScenarioRunView run={runWithDataFile({ dataFileName: "users.csv" })} />);

		expect(screen.getByText("Data: users.csv")).toBeTruthy();
	});

	// Mutation check: print `dataFileName` bare again and this fails (#2540).
	it("says in the header when the run read the file's numbers as numbers", () => {
		render(
			<ScenarioRunView
				run={runWithDataFile({ dataFileName: "plans.csv", dataFileCastNumbers: true })}
			/>
		);

		expect(screen.getByText("Data: plans.csv (numbers read as numbers)")).toBeTruthy();
	});

	it("is silent for a run recorded before the field", () => {
		render(<ScenarioRunView run={runWithDataFile({})} />);

		expect(screen.queryByText(/Data:/)).toBeNull();
	});

	it("is silent for a run with no snapshot at all", () => {
		render(<ScenarioRunView run={RUN} />);

		expect(screen.queryByText(/Data:/)).toBeNull();
	});

	it("says the file changed when the collection's remembered hash differs", () => {
		bindDataFile("col_1", {
			path: "/data/users.csv",
			fileName: "users.csv",
			hash: HASH_B,
		});
		render(
			<ScenarioRunView
				run={runWithDataFile({ dataFileName: "users.csv", dataFileHash: HASH_A })}
			/>
		);

		expect(screen.getByText("Data: users.csv (file changed since this run)")).toBeTruthy();
	});

	it("adds nothing when the remembered hash matches the run's", () => {
		bindDataFile("col_1", {
			path: "/data/users.csv",
			fileName: "users.csv",
			hash: HASH_A,
		});
		render(
			<ScenarioRunView
				run={runWithDataFile({ dataFileName: "users.csv", dataFileHash: HASH_A })}
			/>
		);

		expect(screen.getByText("Data: users.csv")).toBeTruthy();
	});

	// Mutation check: classify by hash alone again and this fails (#2636).
	it("says the number reading changed when the same file is now bound the other way", () => {
		bindDataFile("col_1", {
			path: "/data/plans.csv",
			fileName: "plans.csv",
			hash: HASH_A,
			castNumbers: true,
		});
		render(
			<ScenarioRunView
				run={runWithDataFile({ dataFileName: "plans.csv", dataFileHash: HASH_A })}
			/>
		);

		expect(
			screen.getByText("Data: plans.csv (number reading changed since this run)")
		).toBeTruthy();
		expect(screen.queryByText(/file changed/)).toBeNull();
	});

	it("says the file is no longer at its path when the main process reports it gone", async () => {
		bindDataFile("col_1", {
			path: "/data/users.csv",
			fileName: "users.csv",
			hash: HASH_A,
		});
		vi.stubGlobal("electronAPI", {
			hashDataFile: vi.fn(async () => ({ status: "missing" })),
		});
		render(
			<ScenarioRunView
				run={runWithDataFile({ dataFileName: "users.csv", dataFileHash: HASH_A })}
			/>
		);

		expect(
			await screen.findByText("Data: users.csv (file no longer at that path)")
		).toBeTruthy();
		expect(screen.queryByText(/file changed/)).toBeNull();
	});

	it("keeps the changed note for a file that is there and differs, and never adds the missing one", async () => {
		bindDataFile("col_1", {
			path: "/data/users.csv",
			fileName: "users.csv",
			hash: HASH_A,
		});
		vi.stubGlobal("electronAPI", {
			hashDataFile: vi.fn(async () => ({ status: "found", hash: HASH_B })),
		});
		render(
			<ScenarioRunView
				run={runWithDataFile({ dataFileName: "users.csv", dataFileHash: HASH_A })}
			/>
		);

		expect(
			await screen.findByText("Data: users.csv (file changed since this run)")
		).toBeTruthy();
		expect(screen.queryByText(/no longer at that path/)).toBeNull();
	});

	it("adds neither note for a file that is there and matches", async () => {
		bindDataFile("col_1", {
			path: "/data/users.csv",
			fileName: "users.csv",
			hash: HASH_A,
		});
		const hashDataFile = vi.fn(async () => ({ status: "found", hash: HASH_A }));
		vi.stubGlobal("electronAPI", { hashDataFile });
		render(
			<ScenarioRunView
				run={runWithDataFile({ dataFileName: "users.csv", dataFileHash: HASH_A })}
			/>
		);

		await waitFor(() => expect(hashDataFile).toHaveBeenCalled());
		await act(async () => {});
		expect(screen.getByText("Data: users.csv")).toBeTruthy();
	});
});

describe("stored-exchange disclosure", () => {
	// Issue #731. The Data tab says a data file's "rows are never saved
	// anywhere", which is true of the file and the contract and false of every
	// cell that reached a request - the step rows below hold those requests.
	it("discloses that the listed steps hold their exchanges", () => {
		reportQuery.data = report({ results: [storedStep(0, 0, "passed", { name: "Log in" })] });

		render(<ScenarioRunView run={RUN} />);

		expect(screen.getByText(/stored step data/i)).toBeTruthy();
	});

	it("names the bound rows when the run had a data file", () => {
		reportQuery.data = report({
			results: [storedStep(0, 0, "passed", { name: "Log in", dataRowIndex: 0 })],
		});

		render(<ScenarioRunView run={RUN} />);

		const notice = screen.getByText(/stored step data/i).closest("div")!;
		expect(notice.textContent).toContain("bound a data file");
	});

	it("says nothing about a data file for a run that bound none", () => {
		reportQuery.data = report({ results: [storedStep(0, 0, "passed", { name: "Log in" })] });

		render(<ScenarioRunView run={RUN} />);

		const notice = screen.getByText(/stored step data/i).closest("div")!;
		expect(notice.textContent).not.toContain("bound a data file");
	});

	it("names the file in the notice when the snapshot recorded one", () => {
		reportQuery.data = report({
			results: [storedStep(0, 0, "passed", { name: "Log in", dataRowIndex: 0 })],
		});

		render(<ScenarioRunView run={runWithDataFile({ dataFileName: "users.csv" })} />);

		const notice = screen.getByText(/stored step data/i).closest("div")!;
		expect(notice.textContent).toContain("bound a data file (users.csv)");
	});

	it("discloses a live run's steps before its rows are written", () => {
		// The engine batches step rows to SQLite when the run ends, so a reader
		// watching a run stream is exactly the reader who has not yet seen what
		// gets kept. Reading the flag off the report instead of the steps would
		// leave this case silent.
		render(<ScenarioRunView run={{ ...RUN, status: "running" }} />);
		act(() => {
			const store = useScenarioRunStore.getState();
			store.startRun("run-1");
			store.addSteps("run-1", [
				{
					iteration: 0,
					stepIndex: 0,
					name: "In flight",
					outcome: "passed",
					statusCode: 200,
					latencyMs: 5,
					dataRowIndex: 0,
				},
			]);
		});

		const notice = screen.getByText(/stored step data/i).closest("div")!;
		expect(notice.textContent).toContain("bound a data file");
	});

	it("stays silent on a run with no steps to disclose", () => {
		reportQuery.data = report({ results: [] });

		render(<ScenarioRunView run={RUN} />);

		expect(screen.queryByText(/stored step data/i)).toBeNull();
	});
});

describe("stopping a live run", () => {
	it("stops the run this tab is streaming", async () => {
		render(<ScenarioRunView run={{ ...RUN, status: "running" }} />);
		act(() => {
			useScenarioRunStore.getState().startRun("run-1");
		});

		await act(async () => {
			fireEvent.click(stopButton()!);
		});

		expect(stopRun).toHaveBeenCalledWith("run-1");
	});

	it("stops a running run this tab never attached a stream to", async () => {
		// The relaunch case: the engine is still executing, the tab was reopened
		// from History, and there is no stream to read "live" from. Gate the
		// control on the stream alone and this run becomes uncancellable -
		// which is the case the issue is actually about.
		render(<ScenarioRunView run={{ ...RUN, status: "running" }} />);

		expect(useScenarioRunStore.getState().isStreaming).toBe(false);
		await act(async () => {
			fireEvent.click(stopButton()!);
		});

		expect(stopRun).toHaveBeenCalledWith("run-1");
	});

	it("offers nothing to stop once the run is terminal", () => {
		reportQuery.data = report({ results: [storedStep(0, 0, "passed", { name: "Done" })] });

		render(<ScenarioRunView run={{ ...RUN, status: "completed" }} />);

		expect(stopButton()).toBeNull();
	});

	it("disables itself and says so while the stop is in flight", async () => {
		let settle: () => void = () => {};
		stopRun.mockImplementation(
			() =>
				new Promise<unknown>((resolve) => {
					settle = () => resolve({});
				})
		);

		render(<ScenarioRunView run={{ ...RUN, status: "running" }} />);
		fireEvent.click(stopButton()!);

		// A second click while the first is unanswered would send a second stop.
		const pending = stopButton()!;
		expect(pending.textContent).toContain("Stopping");
		expect((pending as HTMLButtonElement).disabled).toBe(true);

		await act(async () => {
			settle();
		});
	});

	it("reports a failed stop as a retryable toast rather than silently", async () => {
		stopRun.mockRejectedValue(new Error("Engine unreachable"));
		vi.spyOn(console, "error").mockImplementation(() => {});

		render(<ScenarioRunView run={{ ...RUN, status: "running" }} />);
		await act(async () => {
			fireEvent.click(stopButton()!);
		});

		await waitFor(() => expect(useToastStore.getState().toasts).toHaveLength(1));
		const toast = useToastStore.getState().toasts[0];
		expect(toast.variant).toBe("error");
		expect(toast.message).toContain("Engine unreachable");

		// The run is still sending requests, so the retry is the point of the
		// toast - not the message.
		stopRun.mockResolvedValue({});
		await act(async () => {
			toast.action!.onClick();
		});
		expect(stopRun).toHaveBeenCalledTimes(2);

		// And the button is back, so the failure did not leave the tab stuck on
		// "Stopping…" with nothing to click.
		expect((stopButton() as HTMLButtonElement).disabled).toBe(false);
	});
});

/*
 * The "Live updates stopped" callout (#3605). A dropped stream leaves the run
 * executing on the engine, and the callout says so; an engine that stopped took
 * the run with it, and that promise would be false. Mutation check: drop the
 * `endedByEngineStop` condition and the engine-stop case reddens.
 */
describe("the live-updates callout", () => {
	function calloutText(): string {
		// The title's own line holds the body after it.
		return screen.getByText("Live updates stopped").parentElement?.textContent ?? "";
	}

	it("says the run keeps executing when only the stream dropped", () => {
		render(<ScenarioRunView run={{ ...RUN, status: "running" }} />);
		act(() => {
			useScenarioRunStore.getState().startRun("run-1");
			useScenarioRunStore.getState().streamLost("run-1", "The connection closed.");
		});

		expect(calloutText()).toContain("The connection closed.");
		expect(calloutText()).toContain("The run itself is unaffected");
	});

	it("promises no run left executing once the engine stopped", () => {
		render(<ScenarioRunView run={{ ...RUN, status: "running" }} />);
		act(() => {
			useScenarioRunStore.getState().startRun("run-1");
			useScenarioRunStore.getState().engineStopped("run-1", "Vayu's engine stopped.");
		});

		expect(calloutText()).toContain("Vayu's engine stopped.");
		expect(calloutText()).not.toContain("unaffected");
	});
});

describe("empty and loading", () => {
	it("says the run stored no steps rather than sitting blank", () => {
		reportQuery.data = report({ results: [] });

		render(<ScenarioRunView run={RUN} />);

		expect(screen.getByText(/no steps recorded/i)).toBeTruthy();
	});

	/*
	 * A reopened, completed run and a live one need different sentences, not
	 * the same "waiting for the first step" for both - a run finished long ago
	 * has nothing left to execute, so telling its reader to wait for it to run
	 * is wrong about a fetch that is merely slow. `isLoading` fires for both
	 * cases (the report's own first-fetch state), so status is what tells
	 * them apart, exactly as it already does for the empty-vs-loading split
	 * one level up.
	 */
	it("says it is loading, not waiting to execute, for a completed run's slow report fetch", () => {
		reportQuery.isLoading = true;

		render(<ScenarioRunView run={RUN} />);

		expect(screen.getByText(/loading this run's steps/i)).toBeTruthy();
		expect(screen.queryByText(/waiting for the first step/i)).toBeNull();
		expect(screen.queryByText(/no steps recorded/i)).toBeNull();
	});

	it("still waits for the first step on a live run's slow report fetch", () => {
		reportQuery.isLoading = true;

		render(<ScenarioRunView run={{ ...RUN, status: "running" }} />);

		expect(screen.getByText(/waiting for the first step/i)).toBeTruthy();
		expect(screen.queryByText(/loading this run's steps/i)).toBeNull();
	});
});

describe("the header tally", () => {
	it("groups thousands in the iteration and step counts", () => {
		// Mutation check: put a raw `{scenario.iterationsCompleted}`,
		// `{scenario.iterations}` or `{scenario.stepsExecuted}` back and this reddens.
		reportQuery.data = report({
			scenario: {
				iterations: 23456,
				iterationsCompleted: 12345,
				stepsExecuted: 34567,
				passed: 0,
				failed: 0,
				skipped: 0,
				errored: 0,
				stepsStored: 0,
				stepsDropped: 0,
			},
		});

		render(<ScenarioRunView run={RUN} />);

		expect(screen.getByText("12,345 of 23,456 iterations - 34,567 steps")).toBeTruthy();
	});
});

/** The `plan` frame a 6-step collection run over 40 iterations opens its stream with. */
const PLAN = { stepsPerIteration: 6, iterations: 40, stepsExpected: 240 };

function liveStep(iteration: number, stepIndex: number) {
	return {
		iteration,
		stepIndex,
		name: `Step ${stepIndex + 1}`,
		outcome: "passed" as const,
		statusCode: 200,
		latencyMs: 5,
	};
}

describe("the live run's place in its plan", () => {
	it("reads Iteration 1 before the first step lands, and advances with the steps", () => {
		render(<ScenarioRunView run={{ ...RUN, status: "running" }} />);

		act(() => {
			const store = useScenarioRunStore.getState();
			store.startRun("run-1");
			store.setPlan("run-1", PLAN);
		});
		// Mutation check: derive the iteration as `floor(stepsRun / stepsPerIteration)`
		// without the +1 and this reads "Iteration 0".
		expect(screen.getByText("Iteration 1 of 40 - 0 of 240 steps")).toBeTruthy();

		act(() => {
			useScenarioRunStore.getState().addSteps(
				"run-1",
				[0, 1, 2, 3, 4, 5].map((i) => liveStep(0, i))
			);
		});
		expect(screen.getByText("Iteration 1 of 40 - 6 of 240 steps")).toBeTruthy();

		act(() => {
			useScenarioRunStore.getState().addSteps("run-1", [liveStep(1, 0)]);
		});
		expect(screen.getByText("Iteration 2 of 40 - 7 of 240 steps")).toBeTruthy();
	});

	// Mutation check: drop `plan` from the store (or the `setPlan` call in the
	// service) and the line above never renders; this case is the other side of it.
	it("says nothing beyond Running for a run whose plan frame never arrived", () => {
		render(<ScenarioRunView run={{ ...RUN, status: "running" }} />);

		act(() => {
			const store = useScenarioRunStore.getState();
			store.startRun("run-1");
			store.addSteps("run-1", [liveStep(0, 0)]);
		});

		expect(screen.getByText("Running")).toBeTruthy();
		expect(screen.queryByText(/^Iteration \d/)).toBeNull();
	});

	it("does not draw another run's plan on this run's tab", () => {
		render(<ScenarioRunView run={{ ...RUN, status: "running" }} />);

		act(() => {
			const store = useScenarioRunStore.getState();
			store.startRun("run-2");
			store.setPlan("run-2", PLAN);
		});

		expect(screen.queryByText(/^Iteration \d/)).toBeNull();
	});

	it("stops showing the plan once the run has ended", () => {
		reportQuery.data = report({
			scenario: {
				iterations: 40,
				iterationsCompleted: 40,
				stepsExecuted: 240,
				passed: 240,
				failed: 0,
				skipped: 0,
				errored: 0,
				stepsStored: 0,
				stepsDropped: 0,
			},
		});
		act(() => {
			const store = useScenarioRunStore.getState();
			store.startRun("run-1");
			store.setPlan("run-1", PLAN);
			store.setStreaming("run-1", false);
		});

		render(<ScenarioRunView run={RUN} />);

		expect(screen.queryByText(/^Iteration \d/)).toBeNull();
	});
});

describe("the finished run's figures", () => {
	const SCENARIO = {
		iterations: 1,
		iterationsCompleted: 1,
		stepsExecuted: 83,
		passed: 69,
		failed: 14,
		skipped: 0,
		errored: 0,
		stepsStored: 0,
		stepsDropped: 0,
	};

	function summary(overrides: Partial<RunReport["summary"]>): RunReport["summary"] {
		return { ...report({}).summary, ...overrides };
	}

	// Mutation check: stop reading `summary.errorRate` (or the duration) in
	// `finishedRunFiguresText` and this reddens.
	it("shows duration, requests sent and error rate beside the tally", () => {
		reportQuery.data = report({
			scenario: SCENARIO,
			summary: summary({
				totalDurationSeconds: 4.2,
				totalRequests: 83,
				failedRequests: 14,
				errorRate: 16.867,
			}),
		});

		render(<ScenarioRunView run={RUN} />);

		expect(screen.getByText("4.20s - 83 requests sent - 16.9% error rate")).toBeTruthy();
		expect(screen.getByText("1 of 1 iteration - 83 steps")).toBeTruthy();
	});

	it("leaves the error rate out of a run in which no step sent", () => {
		reportQuery.data = report({
			scenario: { ...SCENARIO, stepsExecuted: 3, passed: 0, skipped: 3 },
			summary: summary({ totalDurationSeconds: 0.4, totalRequests: 0 }),
		});

		render(<ScenarioRunView run={RUN} />);

		expect(screen.getByText("400ms - 0 requests sent")).toBeTruthy();
	});

	it("says the figures were not recorded rather than printing zeros", () => {
		reportQuery.data = report({
			scenario: SCENARIO,
			summary: summary({ summaryMissing: true }),
		});

		render(<ScenarioRunView run={{ ...RUN, status: "failed" }} />);

		expect(
			screen.getByText("Duration, requests sent and error rate: not recorded")
		).toBeTruthy();
		expect(screen.queryByText(/requests sent -/)).toBeNull();
	});

	it("draws none of it while the run is live", () => {
		reportQuery.data = report({
			scenario: SCENARIO,
			summary: summary({ totalDurationSeconds: 4.2, totalRequests: 83 }),
		});

		render(<ScenarioRunView run={{ ...RUN, status: "running" }} />);

		expect(screen.queryByText(/requests sent/)).toBeNull();
	});
});

/**
 * What errors cost the run (issue #2526). The header's number is the report's
 * run-wide sum; the step row's line is the one step that ended its iteration.
 */
describe("steps that did not run", () => {
	const SCENARIO = {
		iterations: 1,
		iterationsCompleted: 1,
		stepsExecuted: 2,
		passed: 0,
		failed: 0,
		skipped: 0,
		errored: 2,
		stepsStored: 2,
		stepsDropped: 0,
	};

	it.each([
		[3, "3 steps did not run"],
		[1, "1 step did not run"],
		[12345, "12,345 steps did not run"],
	])("says so beside the header tally for %i", (stepsNotRun, text) => {
		reportQuery.data = report({ scenario: { ...SCENARIO, stepsNotRun } });

		render(<ScenarioRunView run={RUN} />);

		expect(screen.getByText(text)).toBeTruthy();
		// The tally sentence keeps its own node.
		expect(screen.getByText("1 of 1 iteration - 2 steps")).toBeTruthy();
	});

	it.each([
		["0", 0],
		["undefined", undefined],
	])("says nothing when the report carries %s", (_label, stepsNotRun) => {
		reportQuery.data = report({ scenario: { ...SCENARIO, stepsNotRun } });

		render(<ScenarioRunView run={RUN} />);

		expect(screen.queryByText(/did not run/)).toBeNull();
	});

	it("marks the stored step that ended its iteration", () => {
		reportQuery.data = report({
			results: [storedStep(0, 0, "errored", { name: "Broken", stepsNotRun: 3 })],
		});

		render(<ScenarioRunView run={RUN} />);
		fireEvent.click(screen.getByText("Broken").closest("button")!);

		expect(screen.getByText("Ended this iteration: 3 steps did not run")).toBeTruthy();
	});

	it("marks the live step that ended its iteration, before its row is stored", () => {
		render(<ScenarioRunView run={{ ...RUN, status: "running" }} />);
		act(() => {
			const store = useScenarioRunStore.getState();
			store.startRun("run-1");
			store.addSteps("run-1", [
				{
					iteration: 0,
					stepIndex: 0,
					name: "Live broken",
					outcome: "errored",
					statusCode: 0,
					latencyMs: 5,
					stepsNotRun: 1,
				},
			]);
		});
		fireEvent.click(screen.getByText("Live broken").closest("button")!);

		expect(screen.getByText("Ended this iteration: 1 step did not run")).toBeTruthy();
	});

	it("does not mark a step that ended nothing", () => {
		reportQuery.data = report({
			results: [storedStep(0, 0, "errored", { name: "Carried on" })],
		});

		render(<ScenarioRunView run={RUN} />);
		fireEvent.click(screen.getByText("Carried on").closest("button")!);

		expect(screen.queryByText(/Ended this iteration/)).toBeNull();
	});
});

describe("a run whose setup refused it (#3455)", () => {
	it("shows the setup's reason beside the empty step list", () => {
		reportQuery.data = report({
			results: [],
			lifecycle: {
				setup: [
					{
						id: "el_1",
						kind: "script.setup",
						outcome: "failed",
						message: "setup assertion failed: token missing",
					},
				],
			},
		});

		render(<ScenarioRunView run={{ ...RUN, status: "failed" }} />);

		expect(screen.getByText("setup assertion failed: token missing")).toBeTruthy();
		expect(screen.getByText("No steps recorded")).toBeTruthy();
	});
});

/** The budgets card's per-budget "Copy for agent" button needs the provider the app mounts at its root. */
function renderWithTooltips(ui: ReactElement) {
	return render(<TooltipProvider>{ui}</TooltipProvider>);
}

describe("the run's budgets (#3539)", () => {
	const missed: RunReport["thresholdValidation"] = {
		checks: [{ metric: "latencyP99Ms", limit: 50, actual: 212, passed: false }],
		passed: 0,
		failed: 1,
		verdict: "failed",
	};

	const runMetadata = (status: string): NonNullable<RunReport["metadata"]> => ({
		runId: "run-1",
		runType: "scenario",
		status,
		startTime: 1,
		endTime: 2,
	});

	it("draws the budgets card with the missed budget and its measured value", () => {
		reportQuery.data = report({
			results: [storedStep(0, 0, "passed")],
			thresholdValidation: missed,
		});

		renderWithTooltips(<ScenarioRunView run={RUN} />);

		expect(screen.getByText("Pass/fail budgets")).toBeTruthy();
		expect(screen.getByText("Failed")).toBeTruthy();
		expect(screen.getByText("p99 latency")).toBeTruthy();
		expect(screen.getByText("212ms")).toBeTruthy();
		expect(screen.getByText(/0 of 1 budgets met/)).toBeTruthy();
	});

	it("draws no card for a run that declared no budgets", () => {
		reportQuery.data = report({ results: [storedStep(0, 0, "passed")] });

		renderWithTooltips(<ScenarioRunView run={RUN} />);

		expect(screen.queryByText("Pass/fail budgets")).toBeNull();
	});

	it("draws no card before the report has arrived", () => {
		renderWithTooltips(<ScenarioRunView run={{ ...RUN, status: "running" }} />);

		expect(screen.queryByText("Pass/fail budgets")).toBeNull();
	});

	it("says the verdict covers only what ran for a stopped run", () => {
		reportQuery.data = report({
			results: [storedStep(0, 0, "passed")],
			thresholdValidation: missed,
			metadata: runMetadata("stopped"),
		});

		renderWithTooltips(<ScenarioRunView run={{ ...RUN, status: "stopped" }} />);

		expect(screen.getByText(/Judged on what was measured up to that point/)).toBeTruthy();
	});

	it("leaves the stopped note off a run that ended on its own", () => {
		reportQuery.data = report({
			results: [storedStep(0, 0, "passed")],
			thresholdValidation: missed,
			metadata: runMetadata("completed"),
		});

		renderWithTooltips(<ScenarioRunView run={RUN} />);

		expect(screen.queryByText(/Judged on what was measured/)).toBeNull();
	});
});
