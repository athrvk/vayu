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
 * A design run opens as an editable copy of what was sent.
 *
 * The two things that matter here are what the copy shows and what it does
 * *not* do. It shows the stored exchange - the response pane is seeded from the
 * run rather than from the response store, which is keyed by request id and so
 * has nothing for a copy whose id is null.
 *
 * And it never saves. Note that **two independent gates** stop the write, and
 * either alone is sufficient: `useSaveManager` early-returns on `!entityId`
 * (the seed sets `id: null`), and the provider passes `enabled: !!onSave` (the
 * view passes no `onSave`). So the mutation check for "does not save" has to
 * remove *both* - adding an `onSave` on its own leaves the test green, because
 * the null id still blocks it. That is not a weak test; it is two guards doing
 * the same job on purpose. `design-run-seed.test.ts` pins `id: null` separately.
 */

import { describe, it, expect, vi, beforeEach } from "vitest";
import { act, render, screen, fireEvent, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { TooltipProvider } from "@/components/ui/tooltip";
import DesignRunView from "./DesignRunView";
import { RequestNotFoundError } from "@/queries";
import type { Run, Request } from "@/types";

const updateRequest = vi.fn();
const executeRequest = vi.fn();
const setBaseline = vi.fn().mockResolvedValue({});

/**
 * Identity composition, as the engine's `POST /compose` behaves for an inline
 * request with nothing to resolve: the request echoed back, an empty auth
 * (`none`/`noauth`/unresolvable `inherit`) dropped, the environmentId
 * attached. Composition semantics are engine-owned since #226 and asserted by
 * request_composer_test.cpp; what this file asserts is that the view hands
 * compose the replay state and executes the composed payload unchanged.
 */
const composeRequest = vi.fn(
	(body: { request?: Record<string, unknown>; environmentId?: string }) => {
		const composed: Record<string, unknown> = { ...(body.request ?? {}) };
		const auth = composed.auth as { mode?: string } | undefined;
		if (!auth?.mode || ["none", "noauth", "inherit"].includes(auth.mode)) {
			delete composed.auth;
		}
		if (body.environmentId !== undefined) composed.environmentId = body.environmentId;
		return Promise.resolve(composed);
	}
);

vi.mock("@/hooks/useEngine", () => ({
	useEngine: () => ({ executeRequest, composeRequest }),
}));

// The live request behind the run. `null` is the "request was deleted" case.
let liveRequest: Request | null = null;
/*
 * Whether the lookup is still in flight. This is the distinction the view has
 * to make: `undefined` data means "deleted" only once the query has settled,
 * and there is no `GET /requests/:id` - the lookup fetches every collection's
 * list and scans, so on a cold cache it is genuinely slow.
 */
let isLoadingRequest = false;
/*
 * The lookup's settled error, if any. `RequestNotFoundError` (the real one, via
 * importActual) is a genuine deletion and must still seed the orphan copy;
 * anything else is a transport failure and must not seed at all.
 */
let requestError: Error | null = null;
const refetchRequest = vi.fn();

vi.mock("@/queries", async () => {
	const actual = await vi.importActual<typeof import("@/queries")>("@/queries");
	return {
		...actual,
		useRequestQuery: () => ({
			data: liveRequest ?? undefined,
			isLoading: isLoadingRequest,
			isError: requestError !== null,
			error: requestError,
			refetch: refetchRequest,
		}),
		useCollectionAncestors: () => [],
		useUpdateRequestMutation: () => ({ mutateAsync: updateRequest, isPending: false }),
		useSetRunBaselineMutation: () => ({ mutateAsync: setBaseline, isPending: false }),
	};
});

// Monaco does not run under jsdom. Rendered as text so the Raw tab's contents
// can be read - a textarea would hide them from `getByText`.
vi.mock("@/components/shared/CodeEditor", () => ({
	CodeEditor: ({ value }: { value: string }) => <pre data-testid="code">{value}</pre>,
}));

/**
 * What a send stores as `configSnapshot.elements`: the composed list, each
 * entry stamped with its origin, a disabled element left out.
 */
const storedElements = [
	{
		id: "el_col_pre",
		kind: "script.pre",
		enabled: true,
		name: "API",
		config: { script: "const t = 1;" },
		origin: { kind: "collection", scope: "collection", id: "col_1", name: "API" },
	},
	{
		id: "el_own_pre",
		kind: "script.pre",
		enabled: true,
		name: "Own setup",
		config: { script: "console.log(t);" },
		origin: { kind: "request", scope: "request", id: "req_1" },
	},
	{
		id: "el_own_post",
		kind: "script.post",
		enabled: true,
		name: "Own check",
		config: { script: "pm.test('ok', () => {});" },
		origin: { kind: "request", scope: "request", id: "req_1" },
	},
];

/** The retired shape, from a run recorded before #1514. */
const retiredScripts = {
	preRequestScripts: [
		{ origin: "collection", id: "col_1", name: "API", script: "const t = 1;" },
		{ origin: "request", id: "req_1", script: "console.log(t);" },
	],
	postRequestScripts: [
		{ origin: "collection", id: "col_1", name: "API", script: "chainAssert();" },
		{ origin: "request", id: "req_1", script: "pm.test('ok', () => {});" },
	],
};

function retiredRunSnapshot() {
	return {
		method: "POST",
		url: "https://api.example.test/users?page=2",
		...retiredScripts,
		requestId: "req_1",
	};
}

function designRun(overrides: Partial<Run> = {}): Run {
	return {
		id: "run_1",
		type: "design",
		status: "completed",
		startTime: 1_750_000_000_000,
		endTime: 1_750_000_000_300,
		requestId: "req_1",
		environmentId: null,
		configSnapshot: {
			method: "POST",
			url: "https://api.example.test/users?page=2",
			headers: { "X-Plain": "visible" },
			body: { mode: "json", content: '{"a":1}' },
			auth: { mode: "bearer" },
			elements: storedElements,
			followRedirects: false,
			maxRedirects: 3,
			verifySSL: true,
			httpVersion: "http2",
			requestId: "req_1",
		},
		result: {
			timestamp: 1_750_000_000_000,
			statusCode: 200,
			statusText: "OK",
			latencyMs: 12,
			trace: {
				dnsMs: 1,
				connectMs: 2,
				request: {
					method: "POST",
					url: "https://api.example.test/users?page=2",
					headers: { "X-Plain": "visible", Authorization: "Bearer SECRET" },
					body: '{"a":1}',
				},
				response: { headers: { "content-type": "application/json" }, body: '{"ok":true}' },
			},
		},
		...overrides,
	} as Run;
}

function renderView(run: Run) {
	const client = new QueryClient({
		defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
	});
	return render(
		<QueryClientProvider client={client}>
			<TooltipProvider>
				<DesignRunView run={run} />
			</TooltipProvider>
		</QueryClientProvider>
	);
}

/**
 * Radix activates a tab on `mousedown`, not on `click` - a plain click leaves
 * the panel where it was and every assertion after it reads the old tab.
 */
function selectTab(name: RegExp) {
	fireEvent.mouseDown(screen.getByRole("tab", { name }));
}

/**
 * The request pane's tablist is the first of the two. Needed for Headers, Body
 * and Tests, which name a tab in both panes.
 */
function selectRequestTab(name: RegExp) {
	const requestTabs = screen.getAllByRole("tablist")[0];
	fireEvent.mouseDown(within(requestTabs).getByRole("tab", { name }));
}

beforeEach(() => {
	vi.clearAllMocks();
	isLoadingRequest = false;
	requestError = null;
	liveRequest = {
		id: "req_1",
		collectionId: "col_1",
		name: "Create user",
		auth: { mode: "bearer", token: "FRESH-TOKEN" },
	} as unknown as Request;
});

describe("DesignRunView - the copy shows the stored exchange", () => {
	it("renders the builder's response tabs", () => {
		renderView(designRun());

		// The full response pane, not the old read-only viewer's two panels.
		// Cookies, Timing and Raw exist only there; Body and Headers name a tab
		// in each pane, so both panes are proved present by the pair.
		expect(screen.getByRole("tab", { name: /^cookies$/i })).toBeTruthy();
		expect(screen.getByRole("tab", { name: /^timing$/i })).toBeTruthy();
		expect(screen.getByRole("tab", { name: /^raw$/i })).toBeTruthy();
		expect(screen.getAllByRole("tab", { name: /^body/i })).toHaveLength(2);
		expect(screen.getAllByRole("tab", { name: /^headers/i })).toHaveLength(2);
	});

	it("marks the response as restored, with its age", () => {
		renderView(designRun());

		// `restoredFrom` drives the chip - without it the pane would present a
		// response from days ago as if it had just arrived.
		expect(screen.getByText(/from run -/i)).toBeTruthy();
	});

	it("shows the body that was sent on the Raw tab", () => {
		renderView(designRun());

		selectTab(/^raw$/i);

		// The old viewer built this from the trace and then rendered a mode that
		// reads only headers, so the sent body appeared nowhere at all.
		const raw = screen.getAllByTestId("code").map((el) => el.textContent ?? "");
		expect(raw.some((text) => text.includes('{"a":1}'))).toBe(true);
		expect(raw.some((text) => text.includes("POST /users?page=2 HTTP/1.1"))).toBe(true);
	});

	it("seeds the editor from the snapshot, not from the live request", () => {
		renderView(designRun());

		const url = screen.getByRole("combobox", { name: /request url/i });
		expect((url as HTMLInputElement).value).toBe("https://api.example.test/users?page=2");
	});

	it("lists the collection's recorded element as inherited and the request's own on the tab", () => {
		renderView(designRun());

		selectRequestTab(/^elements/i);

		// From the run's own elements. The live chain is mocked empty, so anything
		// listed here can only have come from what was stored.
		expect(screen.getByText(/runs before your own/i)).toBeTruthy();
		expect(screen.getByText("1 element is inherited from a collection.")).toBeTruthy();
		expect(screen.getByText("API")).toBeTruthy();
		// The request's own two are the copy's editable list, not the notice's.
		expect(screen.getByText("Own setup")).toBeTruthy();
		expect(screen.getByText("Own check")).toBeTruthy();
	});

	it("lists a run recorded with the retired script parts the same way", () => {
		renderView(designRun({ configSnapshot: retiredRunSnapshot() } as Partial<Run>));

		selectRequestTab(/^elements/i);

		expect(screen.getByText(/runs before your own/i)).toBeTruthy();
		// The collection's pre and post parts both came from "API".
		expect(screen.getAllByText("API").length).toBe(2);
	});
});

describe("DesignRunView - values the engine withheld from the snapshot (#1803)", () => {
	const withheldRun = (snapshot: Record<string, unknown>) => {
		const base = designRun();
		return designRun({
			configSnapshot: { ...base.configSnapshot, ...snapshot },
		} as Partial<Run>);
	};
	const notice = () => screen.queryByText("Withheld values");

	it.each([
		["url", { url: "https://api.example.test/users?key=<redacted>" }, /URL/],
		[
			"params",
			{
				url: "https://api.example.test/users/:id",
				params: [{ key: "id", value: "<redacted>", enabled: true, in: "path" }],
			},
			/params/,
		],
		["body", { body: { mode: "json", content: '{"k":"<redacted>"}' } }, /body/],
	])(
		"warns that sending the copy sends the marker when the %s holds it",
		(_name, snapshot, part) => {
			renderView(withheldRun(snapshot));

			expect(notice()).toBeTruthy();
			const text = notice()!.parentElement!.textContent ?? "";
			expect(text).toMatch(part);
			expect(text).toContain("<redacted>");
			expect(text).toMatch(/literally/);
		}
	);

	it("says nothing for a run that withheld nothing from its url, params or body", () => {
		renderView(designRun());

		expect(notice()).toBeNull();
	});

	it("says nothing when only a header was withheld, which is never seeded", () => {
		renderView(withheldRun({ headers: { Authorization: "<redacted>" } }));

		expect(notice()).toBeNull();
	});
});

describe("DesignRunView - a run that failed", () => {
	it("shows the error view and its hint rather than an empty pane", () => {
		const failed = designRun({
			status: "failed",
			result: {
				timestamp: 1_750_000_000_000,
				statusCode: 0,
				statusText: "Error",
				latencyMs: 0,
				trace: {
					error_type: "DNS_ERROR",
					error_message: "Could not resolve host",
					request: { method: "GET", url: "https://nope.test/", headers: {} },
				},
			},
		});

		renderView(failed);

		expect(screen.getByText(/couldn.t resolve the host name/i)).toBeTruthy();
		// The engine's own words, not a generic "request failed".
		expect(screen.getAllByText(/could not resolve host/i).length).toBeGreaterThan(0);
		// ClientErrorView's per-code tip - the hint the brief asks for.
		expect(screen.getByText(/check the domain for typos/i)).toBeTruthy();
		expect(screen.getByText(/DNS_ERROR/)).toBeTruthy();
	});
});

describe("DesignRunView - the copy is detached", () => {
	it("does not save when the URL is edited", () => {
		vi.useFakeTimers();
		try {
			renderView(designRun());

			const url = screen.getByRole("combobox", { name: /request url/i });
			fireEvent.change(url, { target: { value: "https://api.example.test/edited" } });

			// The builder autosaves on a debounce. Run well past it: the point is
			// that no timer was ever armed, because the provider gets no `onSave`.
			vi.advanceTimersByTime(60_000);

			expect(updateRequest).not.toHaveBeenCalled();
		} finally {
			vi.useRealTimers();
		}
	});

	it("can still send, so the copy is editable and runnable", () => {
		renderView(designRun());

		const send = screen.getByRole("button", { name: /^send$/i });
		expect(send).toBeTruthy();
		expect((send as HTMLButtonElement).disabled).toBe(false);
	});
});

describe("DesignRunView - sending it again", () => {
	it("replays every stored element with its origin, the request's own from the copy", async () => {
		executeRequest.mockResolvedValue({
			status: 200,
			statusText: "OK",
			headers: {},
			body: "{}",
		});

		renderView(designRun());

		fireEvent.click(screen.getByRole("button", { name: /^send$/i }));
		await vi.waitFor(() => expect(executeRequest).toHaveBeenCalled());

		const payload = executeRequest.mock.calls[0][0];

		/*
		 * The collection's element goes out as recorded, scope and all - what the
		 * collection ran then, not what it reads now. The request's two come from
		 * the copy's own Elements list, which the seed filled from the stored ones
		 * (ids and names intact), so a resend of an untouched run runs what the run
		 * ran. They were dropped while the seed read the retired keys. The editor
		 * stamps its own as `{ kind: "request" }`, as every Send does.
		 */
		expect(payload.elements).toEqual([
			storedElements[0],
			{ ...storedElements[1], origin: { kind: "request" } },
			{ ...storedElements[2], origin: { kind: "request" } },
		]);
		// Filed under the same request, so the new run lands beside the old one.
		expect(payload.requestId).toBe("req_1");
	});

	it("replays a stored list without the script elements that have no text", async () => {
		executeRequest.mockResolvedValue({
			status: 200,
			statusText: "OK",
			headers: {},
			body: "{}",
		});
		const blank = { ...storedElements[0], id: "el_blank", config: { script: " \n " } };
		renderView(
			designRun({
				configSnapshot: {
					method: "GET",
					url: "https://api.example.test/users",
					elements: [blank, storedElements[1]],
					requestId: "req_1",
				},
			} as unknown as Partial<Run>)
		);

		fireEvent.click(screen.getByRole("button", { name: /^send$/i }));
		await vi.waitFor(() => expect(executeRequest).toHaveBeenCalled());

		expect(executeRequest.mock.calls[0][0].elements).toEqual([
			{ ...storedElements[1], origin: { kind: "request" } },
		]);
	});

	// The replay's Elements tab holds the same baseline action as the builder's,
	// so its Send asks for a paged list whole too (#3824). Mutation check: drop
	// `...snapshotListOf(request)` from the replay payload and this fails.
	it("asks a replayed mcp list for every page when it holds a snapshot row", async () => {
		executeRequest.mockResolvedValue({
			status: 200,
			statusText: "OK",
			headers: {},
			body: "{}",
		});
		const snapshot = {
			id: "el_snap",
			kind: "assert.snapshot",
			enabled: true,
			config: { method: "tools/list", baseline: [] },
		};
		renderView(
			designRun({
				configSnapshot: {
					method: "POST",
					url: "https://mcp.example.test/mcp",
					body: { mode: "mcp", content: '{"method":"tools/list"}' },
					elements: [snapshot],
					requestId: "req_1",
				},
			} as unknown as Partial<Run>)
		);

		fireEvent.click(screen.getByRole("button", { name: /^send$/i }));
		await vi.waitFor(() => expect(executeRequest).toHaveBeenCalled());

		expect(executeRequest.mock.calls[0][0].snapshotList).toBe("tools/list");
	});

	it("replays a run recorded with the retired script parts from them", async () => {
		executeRequest.mockResolvedValue({
			status: 200,
			statusText: "OK",
			headers: {},
			body: "{}",
		});

		renderView(designRun({ configSnapshot: retiredRunSnapshot() } as Partial<Run>));

		fireEvent.click(screen.getByRole("button", { name: /^send$/i }));
		await vi.waitFor(() => expect(executeRequest).toHaveBeenCalled());

		const payload = executeRequest.mock.calls[0][0];

		/*
		 * As they were recorded, not as the collection reads now: the two
		 * collection-origin elements first (pre, then post - `handleExecute`'s
		 * own order), then the request's own `script.pre` / `script.post`,
		 * which `seedFromRun` reconstructed from the run's own parts. Dropping
		 * the post half silently discards the assertions the run was recorded
		 * with, which is exactly the failure a replay is supposed to reproduce.
		 */
		expect(payload.elements).toEqual([
			{
				id: "col_1-script.pre",
				kind: "script.pre",
				enabled: true,
				name: "API",
				config: { script: "const t = 1;" },
				origin: { kind: "collection", id: "col_1", name: "API" },
			},
			{
				id: "col_1-script.post",
				kind: "script.post",
				enabled: true,
				name: "API",
				config: { script: "chainAssert();" },
				origin: { kind: "collection", id: "col_1", name: "API" },
			},
			{
				id: "seed-script-pre",
				kind: "script.pre",
				enabled: true,
				config: { script: "console.log(t);" },
				origin: { kind: "request" },
			},
			{
				id: "seed-script-post",
				kind: "script.post",
				enabled: true,
				config: { script: "pm.test('ok', () => {});" },
				origin: { kind: "request" },
			},
		]);
		// Filed under the same request, so the new run lands beside the old one.
		expect(payload.requestId).toBe("req_1");
	});

	// The engine refuses a script element with no script (#3052). A stored part
	// that lost its text must be left out of the resend, not turn it into a 400.
	it("replays without a recorded script part that has no script", async () => {
		executeRequest.mockResolvedValue({
			status: 200,
			statusText: "OK",
			headers: {},
			body: "{}",
		});
		renderView(
			designRun({
				configSnapshot: {
					method: "GET",
					url: "https://api.example.test/users",
					preRequestScripts: [
						{ origin: "collection", id: "col_1", name: "API" },
						{ origin: "collection", id: "col_2", name: "Billing", script: " \n " },
						{ origin: "collection", id: "col_3", name: "Auth", script: "setup();" },
						{ origin: "request", id: "req_1" },
					],
					postRequestScripts: [{ origin: "collection", id: "col_1", name: "API" }],
					requestId: "req_1",
				},
			} as unknown as Partial<Run>)
		);

		fireEvent.click(screen.getByRole("button", { name: /^send$/i }));
		await vi.waitFor(() => expect(executeRequest).toHaveBeenCalled());

		expect(executeRequest.mock.calls[0][0].elements).toEqual([
			{
				id: "col_3-script.pre",
				kind: "script.pre",
				enabled: true,
				name: "Auth",
				config: { script: "setup();" },
				origin: { kind: "collection", id: "col_3", name: "Auth" },
			},
		]);
	});

	it("replays a run whose only recorded scripts are blank without any elements", async () => {
		executeRequest.mockResolvedValue({
			status: 200,
			statusText: "OK",
			headers: {},
			body: "{}",
		});
		renderView(
			designRun({
				configSnapshot: {
					method: "GET",
					url: "https://api.example.test/users",
					preRequestScript: "   ",
					requestId: "req_1",
				},
			} as unknown as Partial<Run>)
		);

		fireEvent.click(screen.getByRole("button", { name: /^send$/i }));
		await vi.waitFor(() => expect(executeRequest).toHaveBeenCalled());

		expect(executeRequest.mock.calls[0][0].elements).toBeUndefined();
	});

	it("resends on the protocol the run actually used, not the default", async () => {
		// design-run-seed.ts seeds httpVersion from the snapshot; this is the
		// fourth send site, alongside the request builder's execute/save/load
		// test - dropping it here has the same silent-downgrade shape as the
		// confirmed initialRequest bug.
		executeRequest.mockResolvedValue({
			status: 200,
			statusText: "OK",
			headers: {},
			body: "{}",
		});

		renderView(designRun());

		fireEvent.click(screen.getByRole("button", { name: /^send$/i }));
		await vi.waitFor(() => expect(executeRequest).toHaveBeenCalled());

		const payload = executeRequest.mock.calls[0][0];
		expect(payload.httpVersion).toBe("http2");
	});

	it("composes with the replay's own path rows, an empty list included (#1764)", async () => {
		// Absent, the engine would fill `:name` segments from the live request's
		// stored rows - not the state this replay is showing.
		executeRequest.mockResolvedValue({
			status: 200,
			statusText: "OK",
			headers: {},
			body: "{}",
		});

		renderView(designRun());

		fireEvent.click(screen.getByRole("button", { name: /^send$/i }));
		await vi.waitFor(() => expect(composeRequest).toHaveBeenCalled());

		expect(composeRequest.mock.calls[0][0].request?.params).toEqual([]);
	});

	it("replays a repeated header as the lines the run recorded (#2466)", async () => {
		// Mutation check: flatten the seeded rows to a record at the compose call
		// and the three lines are one.
		executeRequest.mockResolvedValue({
			status: 200,
			statusText: "OK",
			headers: {},
			body: "{}",
		});
		const recorded = designRun();
		const lines = [
			{ name: "X-Dup", value: "one" },
			{ name: "x-dup", value: "two" },
			{ name: "X-Dup", value: "three" },
		];
		Object.assign(recorded.configSnapshot as Record<string, unknown>, { headers: lines });

		renderView(recorded);

		fireEvent.click(screen.getByRole("button", { name: /^send$/i }));
		await vi.waitFor(() => expect(composeRequest).toHaveBeenCalled());

		expect(composeRequest.mock.calls[0][0].request?.headers).toEqual(lines);
	});

	it("replays with the protocol switches the run recorded (#1765)", async () => {
		// Composed inline, so an omitted switch would let the live request's
		// stored value win - a replay that used the jar the run skipped.
		executeRequest.mockResolvedValue({
			status: 200,
			statusText: "OK",
			headers: {},
			body: "{}",
		});
		const recorded = designRun();
		Object.assign(recorded.configSnapshot as Record<string, unknown>, {
			disableCookies: true,
			disabledSystemHeaders: ["user-agent"],
			disableUrlEncoding: true,
		});

		renderView(recorded);

		fireEvent.click(screen.getByRole("button", { name: /^send$/i }));
		await vi.waitFor(() => expect(composeRequest).toHaveBeenCalled());

		expect(composeRequest.mock.calls[0][0].request).toMatchObject({
			disableCookies: true,
			disabledSystemHeaders: ["user-agent"],
			disableUrlEncoding: true,
		});
	});

	it("replays the body mode's headers as the run recorded them (#1765)", async () => {
		// The row the body mode wrote comes back marked, so a replay under a
		// `content-type` opt-out drops it as the recorded Send did. Mutation
		// check: seed the rows without the recorded `bodyModeHeaders` and the
		// field goes missing.
		executeRequest.mockResolvedValue({
			status: 200,
			statusText: "OK",
			headers: {},
			body: "{}",
		});
		const recorded = designRun();
		Object.assign(recorded.configSnapshot as Record<string, unknown>, {
			headers: { "X-Plain": "visible", "Content-Type": "application/json" },
			bodyModeHeaders: ["Content-Type"],
			disabledSystemHeaders: ["content-type"],
		});

		renderView(recorded);

		fireEvent.click(screen.getByRole("button", { name: /^send$/i }));
		await vi.waitFor(() => expect(composeRequest).toHaveBeenCalled());

		expect(composeRequest.mock.calls[0][0].request).toMatchObject({
			bodyModeHeaders: ["Content-Type"],
			disabledSystemHeaders: ["content-type"],
		});
	});

	it("replays a path value composition left pending, not the literal `:name` (#1764)", async () => {
		// Recorded when `:id` held a token only the pre-request script answers:
		// the URL kept `:id` and the value rode the payload's own `params`.
		executeRequest.mockResolvedValue({
			status: 200,
			statusText: "OK",
			headers: {},
			body: "{}",
		});
		const run = designRun();
		renderView(
			designRun({
				configSnapshot: {
					...run.configSnapshot,
					url: "https://api.example.test/users/:id?page=2",
					params: [{ key: "id", value: "{{fromScript}}", enabled: true, in: "path" }],
				},
			} as Partial<Run>)
		);

		fireEvent.click(screen.getByRole("button", { name: /^send$/i }));
		await vi.waitFor(() => expect(composeRequest).toHaveBeenCalled());

		expect(composeRequest.mock.calls[0][0].request?.params).toEqual([
			{ key: "id", value: "{{fromScript}}", enabled: true, in: "path" },
		]);
	});
});

describe("DesignRunView - pinning a design run (#1509)", () => {
	it("offers Pin and calls the baseline mutation with this run's id", async () => {
		renderView(designRun({ baseline: false }));

		fireEvent.click(screen.getByRole("button", { name: "Pin" }));

		await vi.waitFor(() =>
			expect(setBaseline).toHaveBeenCalledWith({ runId: "run_1", baseline: true })
		);
	});

	it("shows Unpin, pressed, once the run is pinned", () => {
		renderView(designRun({ baseline: true }));

		const button = screen.getByRole("button", { name: "Unpin" });
		expect(button).toHaveAttribute("aria-pressed", "true");
	});

	it("says what pinning does on keyboard focus, not only to a pointer (#3498)", async () => {
		renderView(designRun({ baseline: false }));

		await act(async () => {
			fireEvent.focus(screen.getByRole("button", { name: "Pin" }));
		});

		expect(await screen.findByRole("tooltip")).toHaveTextContent(/keep it past retention/);
	});
});

describe("DesignRunView - saving back to the request", () => {
	it("offers Save while the request still exists", () => {
		renderView(designRun());

		expect(screen.getByRole("button", { name: /save to request/i })).toBeTruthy();
	});

	it("shows the auth mode the run recorded, read-only", () => {
		// So a user can see the run sent bearer even when the request's current
		// auth (in the Auth tab) has since changed. The design asked for this and
		// nothing read `snapshot.auth` before.
		renderView(designRun());

		expect(screen.getByText(/run sent auth:\s*bearer/i)).toBeTruthy();
	});

	it("omits the recorded-auth chip when the run sent no auth", () => {
		renderView(
			designRun({
				configSnapshot: {
					method: "GET",
					url: "https://api.example.test/x",
					auth: { mode: "none" },
					requestId: "req_1",
				},
			} as Partial<Run>)
		);

		expect(screen.queryByText(/run sent auth:/i)).toBeNull();
	});

	it("names the file a binary body sent, from the trace's request node", () => {
		const base = designRun();
		const sha = "0123456789abcdef".repeat(4);
		renderView(
			designRun({
				configSnapshot: {
					...base.configSnapshot,
					body: { mode: "binary", file: { src: "/data/a.bin" } },
				},
				result: {
					...base.result!,
					trace: {
						...base.result!.trace,
						request: {
							...base.result!.trace!.request,
							bodyFile: { fileName: "a.bin", size: 2048, sha256: sha },
						},
					},
				},
			} as Partial<Run>)
		);

		expect(screen.getByText(/Sent file a\.bin · 2\.0 KB · sha256/)).toBeTruthy();
		const hash = screen.getByText("0123456789ab");
		// The full hash is the hover, for comparing two runs exactly.
		expect(hash.getAttribute("title")).toBe(sha);
	});

	it("says nothing about a file for a run with another body", () => {
		renderView(designRun());
		expect(screen.queryByText(/Sent file/)).toBeNull();
	});

	it("hides Save when the request has been deleted", () => {
		// A genuine deletion settles as the sentinel, not as bare null data -
		// that is what production produces, and what seeds the orphan copy.
		liveRequest = null;
		requestError = new RequestNotFoundError("req_1");

		renderView(designRun());

		expect(screen.queryByRole("button", { name: /save to request/i })).toBeNull();
	});

	it("replays the recorded Authorization when the request is gone", async () => {
		liveRequest = null;
		requestError = new RequestNotFoundError("req_1");
		executeRequest.mockResolvedValue({
			status: 200,
			statusText: "OK",
			headers: {},
			body: "{}",
		});

		renderView(designRun());

		// The sentinel is the orphan case, so it seeds normally: the seed put the
		// wire headers in the editor, the old token goes out as-is, and the run is
		// replayed exactly as it ran. A 401 is then a true answer about replaying
		// it, and the header is editable to fix that.
		fireEvent.click(screen.getByRole("button", { name: /^send$/i }));
		await vi.waitFor(() => expect(executeRequest).toHaveBeenCalled());

		expect(executeRequest.mock.calls[0][0].headers).toContainEqual({
			name: "Authorization",
			value: "Bearer SECRET",
		});
		expect(executeRequest.mock.calls[0][0].auth).toBeUndefined();
	});
});

describe("DesignRunView - a lookup failure is not a deletion", () => {
	/*
	 * `.catch(() => [])` on each per-collection list fetch (collections.ts) means
	 * a single swallowed transient failure can throw "not found" on a healthy
	 * engine. Only the `RequestNotFoundError` sentinel is a real deletion; any
	 * other settled error is a transport failure. Seeding a copy from a run whose
	 * request could not be fetched would silently replay the stale token as
	 * though the request were an orphan - so a non-sentinel error must offer a
	 * retry and seed nothing.
	 */
	it("shows a retry, and does not seed the editor, when the lookup fails", () => {
		liveRequest = null;
		requestError = new Error("Failed to fetch");

		renderView(designRun());

		expect(screen.getByText(/couldn't load this run's request/i)).toBeTruthy();
		// The raw reason earns its place in a developer tool.
		expect(screen.getByText(/failed to fetch/i)).toBeTruthy();
		expect(screen.getByRole("button", { name: /try again/i })).toBeTruthy();
		// Nothing was seeded - no URL bar, no builder.
		expect(screen.queryByRole("combobox", { name: /request url/i })).toBeNull();
	});

	it("retries the lookup rather than walking the user away", () => {
		liveRequest = null;
		requestError = new Error("Failed to fetch");

		renderView(designRun());

		fireEvent.click(screen.getByRole("button", { name: /try again/i }));
		expect(refetchRequest).toHaveBeenCalledTimes(1);
	});
});

describe("DesignRunView - the request lookup has to settle first", () => {
	/*
	 * The regression this pins: `seedFromRun` reads a falsy `liveRequest` as
	 * "the request was deleted", and a query in flight is also falsy. Seeding
	 * before it settles therefore produced the deleted-request seed - trace
	 * headers carrying the recorded `Authorization`, and `authType: "none"` -
	 * and the provider never corrected it, because its reset effect keys on
	 * `initialRequest?.id`, which is null for every detached copy both before
	 * and after. There is no `GET /requests/:id`, so a cold cache means the
	 * lookup scans every collection's list: this window is real, not theoretical.
	 */
	it("seeds from the snapshot and the request's auth once the lookup resolves", async () => {
		executeRequest.mockResolvedValue({
			status: 200,
			statusText: "OK",
			headers: {},
			body: "{}",
		});

		/*
		 * One run object and one client across both renders, so the *only*
		 * thing that changes is the query's state.
		 *
		 * This is load-bearing. Handing `rerender` a fresh `designRun()` gives
		 * the provider a new `initialResponse` identity, which re-fires its
		 * reset effect and re-seeds the builder - so the pane recovers by a
		 * route that does not exist in production, where `run` comes from
		 * `useRunQuery` and TanStack keeps the reference stable. With a fresh
		 * object this test passed even with the settled-state gate removed:
		 * four of its five assertions were inert, including the two that read
		 * most directly on the bug.
		 */
		const theRun = designRun();
		const client = new QueryClient({
			defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
		});
		// A new element each time (React can bail out on an identical one), but
		// the same `run` and `client` references inside it.
		const tree = () => (
			<QueryClientProvider client={client}>
				<TooltipProvider>
					<DesignRunView run={theRun} />
				</TooltipProvider>
			</QueryClientProvider>
		);

		// First render: cold cache, still looking.
		isLoadingRequest = true;
		liveRequest = null;
		const { rerender } = render(tree());

		// Nothing is seeded yet - the builder must not mount on a guess.
		expect(screen.queryByRole("combobox", { name: /request url/i })).toBeNull();

		// The lookup lands.
		isLoadingRequest = false;
		liveRequest = {
			id: "req_1",
			collectionId: "col_1",
			name: "Create user",
			auth: { mode: "bearer", token: "FRESH-TOKEN" },
		} as unknown as Request;
		rerender(tree());

		// The editor shows the *snapshot* headers, which carry no credential -
		// not the wire headers, which carry the recorded bearer token.
		selectRequestTab(/^headers/i);
		expect(screen.getByDisplayValue("X-Plain")).toBeTruthy();
		expect(screen.queryByDisplayValue("Authorization")).toBeNull();
		expect(screen.queryByDisplayValue("Bearer SECRET")).toBeNull();

		// And auth resolves fresh from the saved request rather than riding along
		// inside a header, which is what the spec promises.
		fireEvent.click(screen.getByRole("button", { name: /^send$/i }));
		await vi.waitFor(() => expect(executeRequest).toHaveBeenCalled());

		const payload = executeRequest.mock.calls[0][0];
		expect(payload.auth).toEqual({ mode: "bearer", token: "FRESH-TOKEN" });
		expect(payload.headers.Authorization).toBeUndefined();
	});
});

describe("DesignRunView - a run recorded before script parts existed", () => {
	/*
	 * Every design run in a user's history on upgrade day. `seedFromRun` cannot
	 * fill the editor for one, because there is no part list to take the
	 * request's own half from - so the script text exists only on
	 * `seed.legacyPreScript`. While nothing read that field the pane showed an
	 * empty editor with no notice, and the replay sent no script at all.
	 */
	const GLUED_PRE = "collectionSetup();\n\nrequestOwnPart();";
	const GLUED_POST = "chainAssert();\n\nownAssert();";

	function legacyRun() {
		return designRun({
			configSnapshot: {
				method: "POST",
				url: "https://api.example.test/users?page=2",
				headers: { "X-Plain": "visible" },
				preRequestScript: GLUED_PRE,
				postRequestScript: GLUED_POST,
				requestId: "req_1",
			},
		} as Partial<Run>);
	}

	it("shows the whole recorded script with a note that its parts cannot be split", () => {
		renderView(legacyRun());

		selectRequestTab(/^elements/i);

		// Both the pre and post `LegacyScriptNotice` render on the one Elements
		// tab now, so the note appears twice - once per variant.
		expect(screen.getAllByText(/cannot be separated/i).length).toBe(2);
		// The text itself, not merely an acknowledgement that some exists.
		expect(screen.getByText(/collectionSetup/)).toBeTruthy();
		expect(screen.getByText(/requestOwnPart/)).toBeTruthy();
	});

	it("shows the recorded test script on the same Elements tab too", () => {
		renderView(legacyRun());

		selectRequestTab(/^elements/i);

		expect(screen.getByText(/ownAssert/)).toBeTruthy();
	});

	it("replays the recorded script rather than nothing", async () => {
		executeRequest.mockResolvedValue({
			status: 200,
			statusText: "OK",
			headers: {},
			body: "{}",
		});

		renderView(legacyRun());

		fireEvent.click(screen.getByRole("button", { name: /^send$/i }));
		await vi.waitFor(() => expect(executeRequest).toHaveBeenCalled());

		const payload = executeRequest.mock.calls[0][0];
		// The whole glued string, replayed as a single request-origin element of
		// each kind - `seedFromRun` cannot split it, so this is the only record
		// of what ran. Dropping it (nothing read `legacyPreScript`/`legacyPostScript`)
		// would silently replay no script at all for a run stored before parts.
		expect(payload.elements).toEqual([
			{
				id: "legacy-script.pre",
				kind: "script.pre",
				enabled: true,
				config: { script: GLUED_PRE },
				origin: { kind: "request" },
			},
			{
				id: "legacy-script.post",
				kind: "script.post",
				enabled: true,
				config: { script: GLUED_POST },
				origin: { kind: "request" },
			},
		]);
	});

	it("leaves the notice out for a run that has proper script parts", () => {
		renderView(designRun());

		selectRequestTab(/^elements/i);

		expect(screen.queryByText(/cannot be separated/i)).toBeNull();
	});
});
