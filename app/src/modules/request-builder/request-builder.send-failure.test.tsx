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
 * Which failure a send that never reached `/execute` reports.
 *
 * Compose runs before the send, so an engine that is down throws there first -
 * a plain `Error` from the fetch. That is Vayu's own failure and the response
 * pane has an `ENGINE_ERROR` message written for it; hard-coding
 * `INTERNAL_ERROR` showed the generic "Couldn't send the request" instead
 * (docs/ux-writing.md, "Errors have three sources"). An `ApiError` from the
 * engine keeps the code the engine gave it.
 *
 * Mutation check for the `AUTH_FAILED` toast (#4158): have `authFailedToast` humanize the
 * message without `maskStoredText` and "hides a secret variable's value" fails; pass
 * `() => ({})` for `getAllVariables` at `handleExecute`'s call and it fails too.
 *
 * Mutation check for a refused stream's toast (#4170): pass `errorMsg` to `showToast` unmasked in
 * `handleExecuteStream` and "toasts the refusal masked" fails.
 */

import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, act, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { useTabsStore, useSessionStore, useToastStore } from "@/stores";
import { queryKeys } from "@/queries/keys";
import { ApiError } from "@/services/http-client";
import { SECRET_UI_MASK } from "@/services/codegen";
import ClientErrorView from "./components/ResponseViewer/ClientErrorView";
import type { LoadTestConfig } from "@/types";
import type { RequestState, ResponseState, StreamStartResult } from "./types";

const composeRequest = vi.fn();
const executeRequest = vi.fn();
const executeStreamRequest = vi.fn();
const startLoadTest = vi.fn();

const requestQuery = {
	data: {
		id: "req_1",
		collectionId: "col_1",
		name: "Get user",
		method: "GET",
		url: "https://api.test/u",
		params: [],
		headers: [],
		body: { mode: "none" },
		auth: { mode: "none" },
		elements: [],
		followRedirects: true,
		maxRedirects: 10,
		httpVersion: "auto",
		verifySSL: true,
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

/** What the builder's resolver answers; a case marks a variable secret, `beforeEach` empties it. */
const scope = vi.hoisted(() => ({
	variables: {} as Record<string, { value: string; secret?: boolean }>,
}));

vi.mock("@/hooks", () => ({
	useEngine: () => ({ composeRequest, executeRequest }),
	useVariableResolver: () => ({
		resolveObject: <T,>(value: T) => value,
		resolveString: (value: string) => value,
		getAllVariables: () => ({ ...scope.variables }),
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

function renderBuilder() {
	const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
	const wrapper = ({ children }: { children: ReactNode }) => (
		<QueryClientProvider client={client}>{children}</QueryClientProvider>
	);
	render(<RequestBuilder />, { wrapper });
	return client;
}

function seededState(): RequestState {
	return { ...(providerProps.initialRequest as RequestState), disabledDefaultHeaders: [] };
}

async function send(): Promise<ResponseState> {
	let result: ResponseState | null = null;
	await act(async () => {
		result = await (
			providerProps.onExecute as (r: RequestState) => Promise<ResponseState | null>
		)(seededState());
	});
	return result as unknown as ResponseState;
}

async function stream(): Promise<StreamStartResult> {
	let result: StreamStartResult | null = null;
	await act(async () => {
		result = await (
			providerProps.onExecuteStream as (r: RequestState) => Promise<StreamStartResult | null>
		)(seededState());
	});
	return result as unknown as StreamStartResult;
}

beforeEach(() => {
	composeRequest.mockReset();
	executeRequest.mockReset();
	executeStreamRequest.mockReset();
	startLoadTest.mockReset();
	providerProps = {};
	dialogProps = {};
	scope.variables = {};
	useToastStore.setState({ toasts: [] });
	useTabsStore.setState({
		openTabs: [{ id: "t1", type: "request", entityId: "req_1", title: "Req" } as never],
		activeTabId: "t1",
	});
	useSessionStore.setState({ activeEnvironmentId: "env_1" });
	vi.spyOn(console, "error").mockImplementation(() => {});
});

describe("a send the engine never answered", () => {
	it("reports the engine, not a generic internal error, on the buffered send", async () => {
		composeRequest.mockRejectedValue(new Error("Couldn't reach the engine (Failed to fetch)."));
		renderBuilder();

		const response = await send();

		expect(response.errorCode).toBe("ENGINE_ERROR");
		expect(executeRequest).not.toHaveBeenCalled();
	});

	it("reports the engine on the stream too", async () => {
		composeRequest.mockRejectedValue(new Error("Couldn't reach the engine (Failed to fetch)."));
		renderBuilder();

		const result = await stream();

		expect(result.ok).toBe(false);
		expect(!result.ok && result.response.errorCode).toBe("ENGINE_ERROR");
	});

	it("keeps the code the engine gave an ApiError", async () => {
		composeRequest.mockRejectedValue(new ApiError(400, "VARIABLE_UNRESOLVED", "Bad variable"));
		renderBuilder();

		expect((await send()).errorCode).toBe("VARIABLE_UNRESOLVED");
		expect((await stream()) as { response: ResponseState }).toMatchObject({
			response: { errorCode: "VARIABLE_UNRESOLVED" },
		});
	});
});

/**
 * A stream refused over a file answers `400` under the rule's own code
 * (`unsendable_file`), and the pane titles the response code, so the pair has to
 * meet (#3693). Mutation check: drop `responseCodeOfFailure` from the stream's
 * failure path and the pane falls back to "Couldn't get a response".
 */
describe("a stream the engine refused over a file", () => {
	const REFUSAL = "Form field 'upload' has no file selected - choose one in the Body tab.";

	it("lands as UNSENDABLE_FILE and the pane names the file", async () => {
		composeRequest.mockResolvedValue({ method: "GET", url: "https://api.test/u" });
		executeStreamRequest.mockRejectedValue(new ApiError(400, "unsendable_file", REFUSAL));
		renderBuilder();

		const result = await stream();

		expect(!result.ok && result.response.errorCode).toBe("UNSENDABLE_FILE");
		const { response } = result as { response: ResponseState };
		render(
			<ClientErrorView errorCode={response.errorCode} errorMessage={response.errorMessage} />
		);
		expect(screen.getByText("Couldn't send a file in this request")).toBeInTheDocument();
		expect(screen.getByText(REFUSAL)).toBeInTheDocument();
		expect(screen.queryByText("Couldn't get a response")).not.toBeInTheDocument();
	});
});

/** A cancelled send is not a failure: the builder's Cancel has to reach the engine call (#3352). */
describe("a send's Cancel", () => {
	it("hands the provider's signal to the engine's execute", async () => {
		composeRequest.mockResolvedValue({ method: "GET", url: "https://api.test/u" });
		executeRequest.mockResolvedValue(null);
		renderBuilder();
		const cancel = new AbortController();

		await act(async () => {
			await (
				providerProps.onExecute as (
					r: RequestState,
					dataRow: undefined,
					signal: AbortSignal
				) => Promise<ResponseState | null>
			)(seededState(), undefined, cancel.signal);
		});

		expect(executeRequest).toHaveBeenCalledTimes(1);
		expect(executeRequest.mock.calls[0][2]).toBe(cancel.signal);
	});

	it("still refreshes Recent sends, because the engine records the run", async () => {
		composeRequest.mockResolvedValue({ method: "GET", url: "https://api.test/u" });
		executeRequest.mockResolvedValue(null);
		const client = renderBuilder();
		const invalidate = vi.spyOn(client, "invalidateQueries");

		await send();

		// Mutation check: put the `if (!result) return null` exit back above
		// the invalidations and a cancelled send leaves the list stale.
		expect(invalidate).toHaveBeenCalledWith({
			queryKey: queryKeys.runs.recentDesign("req_1"),
		});
	});
});

describe("a load test that doesn't start", () => {
	it("says what failed before the engine's own words", async () => {
		composeRequest.mockResolvedValue({ method: "GET", url: "https://api.test/u" });
		startLoadTest.mockRejectedValue(new Error("port in use"));
		renderBuilder();

		await act(async () => {
			(providerProps.onStartLoadTest as (r: RequestState) => void)(seededState());
		});
		await act(async () => {
			await (dialogProps.onStart as (c: LoadTestConfig) => Promise<void>)({
				mode: "constant_rps",
				duration_seconds: 10,
				rps: 5,
			});
		});

		expect(useToastStore.getState().toasts.map((t) => t.message)).toEqual([
			"Couldn't start the load test - port in use",
		]);
	});
});

/** The engine's `AUTH_FAILED` message quotes the token URL, which can carry a secret variable. */
describe("the AUTH_FAILED toast (#4158)", () => {
	const TOKEN = "s3cr3t-token-9f2";
	const answer = {
		status: 0,
		statusText: "",
		headers: {},
		body: "",
		bodyRaw: "",
		bodySize: 0,
		timing: { totalMs: 0 },
		errorCode: "AUTH_FAILED",
		errorMessage: `accessTokenUrl https://idp.example.test/token?k=${TOKEN} refused the client`,
	};
	const toasts = () => useToastStore.getState().toasts.map((t) => t.message);

	beforeEach(() => {
		composeRequest.mockResolvedValue({ method: "GET", url: "https://api.test/u" });
		executeRequest.mockResolvedValue(answer);
	});

	it("hides a secret variable's value, and still relabels the field", async () => {
		scope.variables = { tokenKey: { value: TOKEN, secret: true } };
		renderBuilder();

		await send();

		expect(toasts()).toEqual([
			`Access token URL https://idp.example.test/token?k=${SECRET_UI_MASK} refused the client`,
		]);
	});

	it("draws a variable that is not marked secret as the engine said it", async () => {
		scope.variables = { tokenKey: { value: TOKEN } };
		renderBuilder();

		await send();

		expect(toasts()[0]).toContain(`k=${TOKEN}`);
	});
});

/** A stream the engine refuses before it opens answers with its reason, which can quote a secret. */
describe("a refused stream's toast (#4170)", () => {
	const TOKEN = "s3cr3t-token-9f2";
	const REFUSAL = `token request to https://idp.example.test/token?k=${TOKEN} failed`;
	const toasts = () => useToastStore.getState().toasts.map((t) => t.message);

	beforeEach(() => {
		composeRequest.mockResolvedValue({ method: "GET", url: "https://api.test/u" });
		executeStreamRequest.mockRejectedValue(new ApiError(400, "AUTH_FAILED", REFUSAL));
	});

	it("toasts the refusal masked and hands the pane the true text", async () => {
		scope.variables = { tokenKey: { value: TOKEN, secret: true } };
		renderBuilder();

		const result = await stream();

		expect(toasts()).toEqual([REFUSAL.replace(TOKEN, SECRET_UI_MASK)]);
		expect(!result.ok && result.response.errorMessage).toBe(REFUSAL);
	});

	it("toasts a variable that is not marked secret as the engine said it", async () => {
		scope.variables = { tokenKey: { value: TOKEN } };
		renderBuilder();

		await stream();

		expect(toasts()).toEqual([REFUSAL]);
	});
});
