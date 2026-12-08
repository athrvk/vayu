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
 * The whole-run figures of a finished sequential collection run (#4229). The engine records custom
 * metrics and a stream section for a run of any kind and judges both, and no step card carries
 * either, so the tab shows them above the step list or they are shown nowhere.
 *
 * Mutation checks (each run, each failed, each restored): remove the `CustomMetricsSummary` mount
 * from `ScenarioRunView` and the custom-metrics case fails; remove the `StreamEventsCard` mount and
 * the stream case fails; draw either card without its own gate and the "neither" case fails.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import { TooltipProvider } from "@/components/ui";
import type { Run, RunReport } from "@/types";
import ScenarioRunView from "./ScenarioRunView";

const reportQuery = { data: undefined as RunReport | undefined, isLoading: false };
vi.mock("@/queries", () => ({
	useRunReportQuery: () => reportQuery,
	useGlobalsQuery: () => ({ data: undefined }),
	useCollectionsQuery: () => ({ data: undefined }),
	useEnvironmentsQuery: () => ({ data: undefined }),
}));
vi.mock("@/services/api", () => ({ apiService: { stopRun: vi.fn() } }));

// Monaco under the response body costs a jsdom mount per expanded row.
vi.mock("@/components/shared/response-viewer/ResponseBody", () => ({
	default: ({ body }: { body: string }) => <div data-testid="response-body">{body}</div>,
}));

const RUN: Run = { id: "run-1", type: "scenario", status: "completed", startTime: 1, endTime: 2 };

const STREAM: NonNullable<RunReport["stream"]> = {
	completions: 4,
	totalEvents: 1200,
	capped: 0,
	eventsPerSecond: 300,
	erroredStreams: 1,
	events: { min: 250, max: 350, p50: 300, p90: 330, p95: 340, p99: 350, count: 4 },
};

const CUSTOM_METRICS: NonNullable<RunReport["customMetrics"]> = {
	output_tokens: { type: "counter", count: 3, value: 4200 },
	reply_ms: { type: "trend", count: 3, p50: 800, p95: 1200, p99: 1300, max: 1300 },
};

/** One stored step: enough for the stored-rows path, and the fixture stays small. */
function storedRunReport(partial: Partial<RunReport>): RunReport {
	return {
		summary: {
			totalRequests: 1,
			successfulRequests: 1,
			failedRequests: 0,
			errorRate: 0,
			totalDurationSeconds: 1,
			avgRps: 1,
		},
		latency: { min: 0, max: 0, avg: 0, p50: 0, p90: 0, p95: 0, p99: 0 },
		statusCodes: {},
		errors: { total: 0, withDetails: 0, types: {} },
		results: [
			{
				timestamp: 1_700_000_000_000,
				statusCode: 200,
				statusText: "OK",
				latencyMs: 12.5,
				trace: {
					iteration: 0,
					stepIndex: 0,
					stepName: "Ask the model",
					requestId: "req_0",
					outcome: "passed",
					request: { method: "POST", url: "https://example.test/chat", headers: {} },
					response: { headers: {}, body: "{}" },
				},
			},
		],
		...partial,
	} as unknown as RunReport;
}

function renderRun() {
	return render(
		<TooltipProvider>
			<ScenarioRunView run={RUN} />
		</TooltipProvider>
	);
}

beforeEach(() => {
	reportQuery.data = undefined;
	reportQuery.isLoading = false;
});

describe("whole-run cards on a sequential run", () => {
	it("draws the custom metrics the run recorded", () => {
		reportQuery.data = storedRunReport({ customMetrics: CUSTOM_METRICS });
		renderRun();

		expect(screen.getByText("Custom metrics")).toBeInTheDocument();
		expect(screen.getByText("output_tokens")).toBeInTheDocument();
		expect(screen.getByText("4200")).toBeInTheDocument();
		expect(screen.getByText("reply_ms")).toBeInTheDocument();
		expect(screen.getByText(/p50 800 \/ p95 1200 \/ p99 1300/)).toBeInTheDocument();
	});

	it("draws the stream card, naming the streams that reported an error", () => {
		reportQuery.data = storedRunReport({ stream: STREAM });
		renderRun();

		expect(screen.getByText(/^Stream events/)).toBeInTheDocument();
		expect(screen.getByText("1 of 4 streams reported an error")).toBeInTheDocument();
	});

	it("draws neither card for a run that recorded neither", () => {
		reportQuery.data = storedRunReport({});
		renderRun();

		expect(screen.getByText("Ask the model")).toBeInTheDocument();
		expect(screen.queryByText("Custom metrics")).not.toBeInTheDocument();
		expect(screen.queryByText(/^Stream events/)).not.toBeInTheDocument();
	});
});
