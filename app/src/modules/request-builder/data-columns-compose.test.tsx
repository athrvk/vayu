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
 * `dataColumns` on `POST /compose` (issue #1007) - sent by the two builder
 * flows that will actually bind a row, and by neither of them otherwise.
 *
 * Postman binds a dataset's columns to *bare* names, so an imported collection
 * writes `{{username}}` where Vayu's reserved namespace writes
 * `{{data.username}}`. The renderer composes before it executes and before it
 * starts a load run, so composition is the one place that can resolve such a
 * name from a same-named environment variable and send the value the row
 * existed to replace - which is why the names travel with the compose call
 * rather than only with the row.
 *
 * Behavioural, not a scan: the field is conditional, and the condition ("a row
 * will be bound") is the whole of what can regress. `compose-plumbing.test.ts`
 * keeps guarding that these are still the only two compose sites.
 */

import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, act } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { useTabsStore, useSessionStore, useDashboardStore } from "@/stores";
import type { LoadTestConfig } from "@/types";
import type { RequestState } from "./types";

const composeRequest = vi.fn();
const executeRequest = vi.fn();
const startLoadTest = vi.fn();

const requestQuery = {
	data: {
		id: "req_1",
		collectionId: "col_1",
		name: "Get user",
		method: "GET",
		url: "https://api.test/u/{{username}}",
		params: [],
		headers: [],
		body: { mode: "none" },
		auth: { mode: "none" },
		elements: [],
		followRedirects: true,
		maxRedirects: 10,
		httpVersion: "auto",
		verifySSL: true,
		disableCookies: false,
		disabledSystemHeaders: [],
		disableUrlEncoding: false,
		stream: false,
	} as unknown,
	isLoading: false,
	isError: false,
	error: null as unknown,
	refetch: vi.fn(),
};

vi.mock("@/queries", async (importOriginal) => {
	const actual = await importOriginal<typeof import("@/queries")>();
	return {
		...actual,
		useRequestQuery: () => requestQuery,
		useUpdateRequestMutation: () => ({ mutateAsync: vi.fn(), mutate: vi.fn() }),
		useCollectionAncestors: () => [],
	};
});

vi.mock("@/hooks", () => ({
	useEngine: () => ({ composeRequest, executeRequest }),
	useVariableResolver: () => ({
		resolveObject: <T,>(value: T) => value,
		resolveString: (value: string) => value,
		getAllVariables: () => ({}),
	}),
}));

vi.mock("@/services", () => ({
	apiService: { startLoadTest, executeStreamRequest: vi.fn() },
	loadTestService: { startMonitoring: vi.fn() },
}));

/** The builder's own children render Monaco and the response tree; the props
    they are handed are the whole question here. */
let providerProps: Record<string, unknown> = {};
let dialogProps: Record<string, unknown> = {};

vi.mock("./context", () => ({
	RequestBuilderProvider: (props: Record<string, unknown>) => {
		providerProps = props;
		return null;
	},
}));
vi.mock("./components/RequestBuilderLayout", () => ({ default: () => null }));
vi.mock("./components/LoadTestCommandSurface", () => ({ default: () => null }));
vi.mock("./components/SendRequestCommandSurface", () => ({ default: () => null }));
vi.mock("./components/LoadTestConfigDialog", () => ({
	default: (props: Record<string, unknown>) => {
		dialogProps = props;
		return null;
	},
}));

const { default: RequestBuilder } = await import("./index");

const REQUEST: RequestState = {
	id: "req_1",
	collectionId: "col_1",
	name: "Get user",
	method: "GET",
	url: "https://api.test/u/{{username}}",
	params: [],
	headers: [],
	disabledDefaultHeaders: [],
	bodyMode: "none",
	body: "",
	formData: [],
	urlEncoded: [],
	binaryFile: { src: "", unresolved: true },
	auth: { mode: "none" },
	elements: [],
	followRedirects: true,
	maxRedirects: 10,
	timeout: null,
	httpVersion: "auto",
	verifySSL: true,
	disableCookies: false,
	disabledSystemHeaders: [],
	disableUrlEncoding: false,
	stream: false,
	streamTextPath: "",
	streamFirstContentMarker: "",
};

const LOAD_CONFIG: LoadTestConfig = { mode: "constant_rps", duration_seconds: 10, rps: 5 };

function renderBuilder() {
	const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
	const wrapper = ({ children }: { children: ReactNode }) => (
		<QueryClientProvider client={client}>{children}</QueryClientProvider>
	);
	return render(<RequestBuilder />, { wrapper });
}

/** The body of the one compose call this test made. */
function composedBody(): Record<string, unknown> {
	expect(composeRequest).toHaveBeenCalledTimes(1);
	return composeRequest.mock.calls[0][0] as Record<string, unknown>;
}

beforeEach(() => {
	composeRequest.mockReset().mockResolvedValue({ method: "GET", url: "https://api.test/u/ada" });
	executeRequest.mockReset().mockResolvedValue({ status: 200, body: "", bodyRaw: "" });
	startLoadTest.mockReset().mockResolvedValue({ runId: "run_1" });
	providerProps = {};
	dialogProps = {};
	useTabsStore.setState({
		openTabs: [{ id: "t1", type: "request", entityId: "req_1", title: "Req" } as never],
		activeTabId: "t1",
	});
	useSessionStore.setState({ activeEnvironmentId: "env_1" });
	// A started run leaves the dashboard streaming, and the builder refuses to
	// open the dialog while one is - so a load-run case would otherwise pass or
	// fail depending on which case ran before it.
	useDashboardStore.setState({ phase: { phase: "idle" } });
});

describe("a Send that binds one row", () => {
	it("tells compose the row's column names", async () => {
		renderBuilder();
		const onExecute = providerProps.onExecute as (
			request: RequestState,
			row?: Record<string, unknown>
		) => Promise<unknown>;

		await act(async () => {
			await onExecute(REQUEST, { username: "ada", region: "eu" });
		});

		expect(composedBody().dataColumns).toEqual(["username", "region"]);
	});

	it("sends no column names for an ordinary Send", async () => {
		renderBuilder();
		const onExecute = providerProps.onExecute as (
			request: RequestState,
			row?: Record<string, unknown>
		) => Promise<unknown>;

		await act(async () => {
			await onExecute(REQUEST);
		});

		// Absent, not `[]`: the engine reads an absent field as "no dataset" and
		// composes exactly as it always has.
		expect(composedBody()).not.toHaveProperty("dataColumns");
	});

	it("does not defer dynamic variables - a Send composes once and sends once", async () => {
		renderBuilder();
		const onExecute = providerProps.onExecute as (
			request: RequestState,
			row?: Record<string, unknown>
		) => Promise<unknown>;

		await act(async () => {
			await onExecute(REQUEST);
		});

		// Absent, not `false`: an ordinary Send must keep resolving the
		// `{{$guid}}` family at composition (issue #995).
		expect(composedBody()).not.toHaveProperty("deferDynamicVariables");
	});
});

describe("a load run started with a data file", () => {
	async function startLoadRun(config: LoadTestConfig) {
		renderBuilder();
		await act(async () => {
			(providerProps.onStartLoadTest as (request: RequestState) => void)(REQUEST);
		});
		await act(async () => {
			await (dialogProps.onStart as (config: LoadTestConfig) => Promise<void>)(config);
		});
	}

	it("tells compose the picked file's column names", async () => {
		await startLoadRun({
			...LOAD_CONFIG,
			data: [{ username: "ada" }, { username: "grace" }],
			dataColumns: ["username"],
		});

		expect(composedBody().dataColumns).toEqual(["username"]);
	});

	it("sends no column names when no file was picked", async () => {
		await startLoadRun(LOAD_CONFIG);

		expect(composedBody()).not.toHaveProperty("dataColumns");
	});

	it("hands the dashboard the row count, never the rows (#1940)", async () => {
		await startLoadRun({
			...LOAD_CONFIG,
			data: [{ username: "ada" }, { username: "grace" }],
			dataColumns: ["username"],
		});

		const launched = useDashboardStore.getState().loadTestConfig;
		expect(launched?.dataRowCount).toBe(2);
		expect(launched).not.toHaveProperty("data");
	});

	// And how it was read (#2540), through the hand-written payload too.
	// Mutation check: drop `dataFileCastNumbers` from the `apiRequest` literal
	// in `index.tsx` and this fails.
	it("forwards the file's name, hash and reading to the run and the dashboard (#2051)", async () => {
		const hash = "a".repeat(64);
		await startLoadRun({
			...LOAD_CONFIG,
			data: [{ username: "ada" }],
			dataColumns: ["username"],
			dataFileName: "users.csv",
			dataFileHash: hash,
			dataFileCastNumbers: true,
		});

		expect(startLoadTest).toHaveBeenCalledTimes(1);
		expect(startLoadTest.mock.calls[0][0]).toMatchObject({
			dataFileName: "users.csv",
			dataFileHash: hash,
			dataFileCastNumbers: true,
		});
		expect(useDashboardStore.getState().loadTestConfig).toMatchObject({
			dataFileName: "users.csv",
			dataFileHash: hash,
			dataFileCastNumbers: true,
		});
	});

	it("sends no file name or hash for a run without a file (#2051)", async () => {
		await startLoadRun(LOAD_CONFIG);

		// Undefined, which JSON drops: the engine refuses either key without `data`.
		const sent = startLoadTest.mock.calls[0][0] as Record<string, unknown>;
		expect(sent.dataFileName).toBeUndefined();
		expect(sent.dataFileHash).toBeUndefined();
		expect(sent.dataFileCastNumbers).toBeUndefined();
	});

	// Retry-After back-off (#3782) reaches `POST /runs` through the same
	// hand-written payload. Mutation check: drop `retryAfterBackoff` or
	// `retryAfterMaxMs` from the `apiRequest` literal in `index.tsx` and this fails.
	it("forwards Retry-After back-off and its cap to the run (#3782)", async () => {
		await startLoadRun({
			...LOAD_CONFIG,
			mode: "constant_concurrency",
			concurrency: 4,
			retryAfterBackoff: true,
			retryAfterMaxMs: 2500,
		});

		expect(startLoadTest.mock.calls[0][0]).toMatchObject({
			retryAfterBackoff: true,
			retryAfterMaxMs: 2500,
		});
	});

	it("sends no Retry-After keys when the option is off (#3782)", async () => {
		await startLoadRun(LOAD_CONFIG);

		const sent = startLoadTest.mock.calls[0][0] as Record<string, unknown>;
		expect(sent.retryAfterBackoff).toBeUndefined();
		expect(sent.retryAfterMaxMs).toBeUndefined();
	});

	// The dashboard judges a capacity run's breakpoint against the SLO the run was
	// started with (#2816). Mutation check: drop `sloMs` from the `startRun`
	// config in `index.tsx` and this fails.
	it("hands the dashboard a capacity run's own SLO", async () => {
		await startLoadRun({ mode: "capacity", concurrency: 100, slo_ms: 50 });

		expect(useDashboardStore.getState().loadTestConfig).toMatchObject({
			mode: "capacity",
			sloMs: 50,
		});
		expect(useDashboardStore.getState().breakpoint.sloMs).toBe(50);
	});

	// The live charts draw the run's own p99 budget (#2939). Mutation check: drop
	// `latencyP99Ms` from the `startRun` config in `index.tsx` and the first case fails.
	it("hands the dashboard the run's p99 budget", async () => {
		await startLoadRun({ ...LOAD_CONFIG, thresholds: { latencyP99Ms: 150 } });

		expect(useDashboardStore.getState().loadTestConfig?.latencyP99Ms).toBe(150);
	});

	it("hands the dashboard no p99 line for a run with no budget on it", async () => {
		await startLoadRun({ ...LOAD_CONFIG, thresholds: { maxErrorRatePct: 5 } });

		expect(useDashboardStore.getState().loadTestConfig?.latencyP99Ms).toBeUndefined();
	});

	it("leaves the row count off a run with no file (#1940)", async () => {
		await startLoadRun(LOAD_CONFIG);

		expect(useDashboardStore.getState().loadTestConfig?.dataRowCount).toBeUndefined();
	});

	it("defers the {{$guid}} family to per-iteration generation (issue #995)", async () => {
		await startLoadRun(LOAD_CONFIG);

		// A load run repeats this composed payload once per iteration, per
		// virtual user, so the generator family must not be resolved here -
		// every case in this describe block starts a run, so this holds
		// regardless of whether a data file was picked.
		expect(composedBody().deferDynamicVariables).toBe(true);
	});
});

/*
 * Not `dataColumns` either: which of the run's budgets the user did not set
 * for it (issue #2195) rides on the same `onStart` hand-off to `POST /runs`.
 */
describe("a load run started with carried budgets", () => {
	async function startLoadRun(config: LoadTestConfig) {
		renderBuilder();
		await act(async () => {
			(providerProps.onStartLoadTest as (request: RequestState) => void)(REQUEST);
		});
		await act(async () => {
			await (dialogProps.onStart as (config: LoadTestConfig) => Promise<void>)(config);
		});
	}

	it("forwards the carried keys to the run", async () => {
		await startLoadRun({
			...LOAD_CONFIG,
			thresholds: { latencyP99Ms: 200 },
			carriedBudgets: ["latencyP99Ms"],
		});

		expect(startLoadTest.mock.calls[0][0]).toMatchObject({ carriedBudgets: ["latencyP99Ms"] });
	});

	it("sends none for a run that carried nothing", async () => {
		await startLoadRun({ ...LOAD_CONFIG, thresholds: { latencyP99Ms: 200 } });

		// Undefined, which JSON drops: the report then has no such key.
		expect(
			(startLoadTest.mock.calls[0][0] as Record<string, unknown>).carriedBudgets
		).toBeUndefined();
	});
});

/*
 * A zero a field holds is a value, not an absent field (#3542): the falsy
 * mapping this guards sent `duration: undefined` for 0, and the engine ran its
 * 60 s default while the dashboard showed no duration.
 */
describe("a load run's second-valued fields", () => {
	async function startLoadRun(config: LoadTestConfig) {
		renderBuilder();
		await act(async () => {
			(providerProps.onStartLoadTest as (request: RequestState) => void)(REQUEST);
		});
		await act(async () => {
			await (dialogProps.onStart as (config: LoadTestConfig) => Promise<void>)(config);
		});
		return startLoadTest.mock.calls[0][0] as Record<string, unknown>;
	}

	it("never turns a duration of 0 into an omitted duration", async () => {
		const sent = await startLoadRun({ ...LOAD_CONFIG, duration_seconds: 0 });
		expect(sent.duration).toBe("0s");
	});

	it("sends the ramp, step and stream cap at 0 as values", async () => {
		const sent = await startLoadRun({
			mode: "ramp_up",
			duration_seconds: 20,
			ramp_duration_seconds: 0,
			step_duration_seconds: 0,
			stream_duration_seconds: 0,
		});
		expect(sent).toMatchObject({
			duration: "20s",
			rampUpDuration: "0s",
			stepDuration: "0s",
			maxStreamDurationMs: 0,
		});
	});

	it("leaves a field the mode does not send absent", async () => {
		const sent = await startLoadRun({ mode: "iterations", iterations: 5 });
		expect(sent.duration).toBeUndefined();
	});
});

/*
 * Not `dataColumns`, but the same two compose sites and the same harness: an
 * inline compose carries the editor's path rows (#1764), because the engine
 * fills `:name` segments from them and the editor may be ahead of the saved
 * row. Only the path rows - the query is already in the URL.
 */
describe("path rows reach both compose sites", () => {
	const WITH_PATH: RequestState = {
		...REQUEST,
		url: "https://api.test/u/:id?page=1",
		params: [
			{ id: "q", key: "page", value: "1", enabled: true },
			{ id: "p", key: "id", value: "42", enabled: true, in: "path" },
		],
	};
	const PATH_ENTRIES = [{ key: "id", value: "42", enabled: true, in: "path" }];

	const composedRequest = () => composedBody().request as Record<string, unknown>;

	it("a Send carries them", async () => {
		renderBuilder();
		await act(async () => {
			await (providerProps.onExecute as (request: RequestState) => Promise<unknown>)(
				WITH_PATH
			);
		});
		expect(composedRequest().params).toEqual(PATH_ENTRIES);
	});

	it("a Send without any carries an empty list, so no stored row answers", async () => {
		renderBuilder();
		await act(async () => {
			await (providerProps.onExecute as (request: RequestState) => Promise<unknown>)(REQUEST);
		});
		expect(composedRequest().params).toEqual([]);
	});

	it("a load run carries them", async () => {
		renderBuilder();
		await act(async () => {
			(providerProps.onStartLoadTest as (request: RequestState) => void)(WITH_PATH);
		});
		await act(async () => {
			await (dialogProps.onStart as (config: LoadTestConfig) => Promise<void>)(LOAD_CONFIG);
		});
		expect(composedRequest().params).toEqual(PATH_ENTRIES);
	});
});

/**
 * The body mode's Content-Type row (`source: "body-mode"`) is a system header
 * the engine drops under a `content-type` opt-out (issue #1765), and the flat
 * header record loses the marker - so both compose sites name the marked rows
 * in `bodyModeHeaders`. Mutation check: drop the `...bodyModeHeaders(...)`
 * spread from either site and its case reds.
 */
describe("the body mode's headers reach both compose sites", () => {
	const WITH_BODY_MODE: RequestState = {
		...REQUEST,
		method: "POST",
		bodyMode: "graphql",
		body: '{"query":"{ me }"}',
		disabledSystemHeaders: ["content-type"],
		headers: [
			{
				id: "h1",
				key: "Content-Type",
				value: "application/json",
				enabled: true,
				source: "body-mode",
			},
			{ id: "h2", key: "X-Typed", value: "1", enabled: true },
		],
	};
	const composedRequest = () => composedBody().request as Record<string, unknown>;

	it("a Send names them", async () => {
		renderBuilder();
		await act(async () => {
			await (providerProps.onExecute as (request: RequestState) => Promise<unknown>)(
				WITH_BODY_MODE
			);
		});
		expect(composedRequest().bodyModeHeaders).toEqual(["Content-Type"]);
		expect(composedRequest().headers).toEqual([
			{ name: "Content-Type", value: "application/json" },
			{ name: "X-Typed", value: "1" },
		]);
	});

	it("a Send with none leaves the field out", async () => {
		renderBuilder();
		await act(async () => {
			await (providerProps.onExecute as (request: RequestState) => Promise<unknown>)(REQUEST);
		});
		expect("bodyModeHeaders" in composedRequest()).toBe(false);
	});

	it("a load run names them", async () => {
		renderBuilder();
		await act(async () => {
			(providerProps.onStartLoadTest as (request: RequestState) => void)(WITH_BODY_MODE);
		});
		await act(async () => {
			await (dialogProps.onStart as (config: LoadTestConfig) => Promise<void>)(LOAD_CONFIG);
		});
		expect(composedRequest().bodyModeHeaders).toEqual(["Content-Type"]);
	});
});
