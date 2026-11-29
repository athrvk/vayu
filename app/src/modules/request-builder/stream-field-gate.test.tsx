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
 * Send and Load test do not reach the engine with a stream field it would refuse (#4021), and say
 * which field to fix by its label. This is the mount site: the rule lives in `execute-mapping.ts`
 * and the dialog's own suite, but nothing there fails if `index.tsx` stops calling the rule or
 * stops handing the dialog its result.
 *
 * Mutation checks: drop the `streamSendRefusal` guard in `handleExecuteStream` and the Send cases
 * reach compose and `/execute`; drop `streamFieldError={...}` at the dialog's mount and the
 * dialog's prop is undefined; drop the `streamLoadRefusal` guard in `handleConfirmLoadTest` and
 * `startLoadTest` is called.
 */

import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, act } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { useTabsStore, useSessionStore, useToastStore, useDashboardStore } from "@/stores";
import type { LoadTestConfig } from "@/types";
import type { RequestState, ResponseState, StreamStartResult } from "./types";

const composeRequest = vi.fn();
const executeStreamRequest = vi.fn();
const startLoadTest = vi.fn();

const requestQuery = {
	data: {
		id: "req_1",
		collectionId: "col_1",
		name: "Chat",
		method: "POST",
		url: "https://api.test/chat",
		params: [],
		headers: [],
		body: { mode: "none" },
		auth: { mode: "none" },
		elements: [],
		followRedirects: true,
		maxRedirects: 10,
		httpVersion: "auto",
		verifySSL: true,
		stream: true,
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
	useEngine: () => ({ composeRequest, executeRequest: vi.fn() }),
	useVariableResolver: () => ({
		resolveObject: <T,>(value: T) => value,
		resolveString: (value: string) => value,
	}),
	useCopy: () => vi.fn(),
}));

vi.mock("@/services", () => ({
	apiService: { startLoadTest, executeStreamRequest },
	loadTestService: { startMonitoring: vi.fn() },
}));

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

const PATH_SENTENCE =
	"Fix Stream text path in the Settings tab. Start with $, then use .name, ['name'], [n] or [*].";
const MARKER_SENTENCE =
	"Fix First content marker in the Settings tab. Use at most 256 bytes (this is 257).";

function renderBuilder() {
	const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
	const wrapper = ({ children }: { children: ReactNode }) => (
		<QueryClientProvider client={client}>{children}</QueryClientProvider>
	);
	render(<RequestBuilder />, { wrapper });
}

/** The builder's own seeded request, with the stream fields under test set over it. */
function requestWith(fields: Partial<RequestState>): RequestState {
	return {
		...(providerProps.initialRequest as RequestState),
		disabledDefaultHeaders: [],
		stream: true,
		streamTextPath: "",
		streamFirstContentMarker: "",
		...fields,
	};
}

async function sendStream(request: RequestState): Promise<StreamStartResult | null> {
	let result: StreamStartResult | null = null;
	await act(async () => {
		result = await (
			providerProps.onExecuteStream as (r: RequestState) => Promise<StreamStartResult | null>
		)(request);
	});
	return result;
}

async function openLoadDialog(request: RequestState) {
	await act(async () => {
		(providerProps.onStartLoadTest as (r: RequestState) => void)(request);
	});
}

const toastMessages = () => useToastStore.getState().toasts.map((t) => t.message);

const LOAD_CONFIG: LoadTestConfig = { mode: "constant_rps", duration_seconds: 10, rps: 5 };

beforeEach(() => {
	composeRequest.mockReset().mockResolvedValue({ method: "POST", url: "https://api.test/chat" });
	executeStreamRequest.mockReset().mockResolvedValue({ runId: "run_1", eventsUrl: "/events" });
	startLoadTest.mockReset().mockResolvedValue({ runId: "run_2" });
	providerProps = {};
	dialogProps = {};
	useToastStore.setState({ toasts: [] });
	useTabsStore.setState({
		openTabs: [{ id: "t1", type: "request", entityId: "req_1", title: "Req" } as never],
		activeTabId: "t1",
	});
	useSessionStore.setState({ activeEnvironmentId: "env_1" });
	useDashboardStore.setState({ phase: { phase: "idle" } });
	vi.spyOn(console, "error").mockImplementation(() => {});
});

describe("a streaming Send with a text path the engine would refuse", () => {
	it("makes no engine call, and answers with the field to fix as the pane's response", async () => {
		renderBuilder();

		const result = await sendStream(requestWith({ streamTextPath: "choices[0].delta" }));

		expect(composeRequest).not.toHaveBeenCalled();
		expect(executeStreamRequest).not.toHaveBeenCalled();
		expect(result?.ok).toBe(false);
		const { response } = result as { ok: false; response: ResponseState };
		expect(response.status).toBe(0);
		expect(response.errorMessage).toBe(PATH_SENTENCE);
		expect(response.errorCode).toBeUndefined();
		expect(JSON.stringify(response)).not.toContain("streamTextPath");
	});

	it("toasts only the fix sentence, one sentence", async () => {
		renderBuilder();

		await sendStream(requestWith({ streamTextPath: "$.choices[0" }));

		expect(toastMessages()).toEqual(["Fix Stream text path in the Settings tab."]);
	});

	it("sends a path in the subset, and a blank one", async () => {
		renderBuilder();

		await sendStream(requestWith({ streamTextPath: "$.choices[0].delta.content" }));
		await sendStream(requestWith({ streamTextPath: "   " }));

		expect(executeStreamRequest).toHaveBeenCalledTimes(2);
		expect(toastMessages()).toEqual([]);
	});

	it("sends with a first content marker the engine would refuse, since a Send never carries it", async () => {
		renderBuilder();

		await sendStream(requestWith({ streamFirstContentMarker: "a".repeat(257) }));

		expect(executeStreamRequest).toHaveBeenCalledTimes(1);
		expect(executeStreamRequest.mock.calls[0][0]).not.toHaveProperty(
			"streamFirstContentMarker"
		);
	});
});

describe("the load test dialog's streamFieldError", () => {
	it("carries the sentence for a text path the engine would refuse", async () => {
		renderBuilder();

		await openLoadDialog(requestWith({ streamTextPath: "choices[0]" }));

		expect(dialogProps.streamFieldError).toBe(PATH_SENTENCE);
	});

	it("carries the sentence for a first content marker the engine would refuse", async () => {
		renderBuilder();

		await openLoadDialog(requestWith({ streamFirstContentMarker: "a".repeat(257) }));

		expect(dialogProps.streamFieldError).toBe(MARKER_SENTENCE);
	});

	it("is null for a request whose stream fields are fine", async () => {
		renderBuilder();

		await openLoadDialog(requestWith({ streamTextPath: "$.choices[0].delta.content" }));

		expect(dialogProps).toHaveProperty("streamFieldError", null);
	});
});

describe("starting a load run past the dialog's gate", () => {
	it("makes no engine call and says which field to fix", async () => {
		renderBuilder();
		await openLoadDialog(requestWith({ streamTextPath: "choices[0]" }));

		await act(async () => {
			await (dialogProps.onStart as (config: LoadTestConfig) => Promise<void>)(LOAD_CONFIG);
		});

		expect(composeRequest).not.toHaveBeenCalled();
		expect(startLoadTest).not.toHaveBeenCalled();
		expect(toastMessages()).toEqual(["Fix Stream text path in the Settings tab."]);
	});

	it("starts when the fields are fine", async () => {
		renderBuilder();
		await openLoadDialog(requestWith({ streamTextPath: "$.choices[0].delta.content" }));

		await act(async () => {
			await (dialogProps.onStart as (config: LoadTestConfig) => Promise<void>)(LOAD_CONFIG);
		});

		expect(startLoadTest).toHaveBeenCalledTimes(1);
	});
});
