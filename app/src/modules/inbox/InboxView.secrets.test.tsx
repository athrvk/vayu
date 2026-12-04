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
 * The inbox tab hides a secret variable's value in its list rows (the path, the query and the
 * tooltip's full path) and in the detail pane beside them (#4016). The tab mounts the scope both
 * mask against: a capture names no collection, so the variables are the globals and the active
 * environment.
 *
 * Mutation checks (each run, each failed, each restored): drop the `SentRequestScope` around the
 * list and the detail pane in `index.tsx` and every case draws the value; in `CaptureRow`, draw
 * `capture.path` and "the path" fails, draw `capture.query` and "the query" fails, show the
 * tooltip's `capture.path` and "the tooltip" fails, and compare `shownPath` with `capture.path` and
 * "a path that fits once masked" fails.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { TooltipProvider } from "@/components/ui";
import { useEngineStore } from "@/stores";
import { SECRET_UI_MASK } from "@/services/codegen";
import {
	NOT_SECRET,
	SECRET,
	type TestVariables,
} from "@/components/shared/response-viewer/script-request-secrets.testkit";
import type { Inbox, InboxCapture } from "@/types";
import { INBOX_URL, secretCapture } from "./capture-secrets.testkit";

const inbox: Inbox = {
	inboxId: "inbox_a",
	url: INBOX_URL,
	bind: "127.0.0.1",
	port: 4100,
	running: true,
	loopback: true,
	captureCount: 1,
	allowedOrigins: [],
	response: { status: 200, body: "", delayMs: 0, headers: {} },
};

const state = vi.hoisted(() => ({
	captures: [] as InboxCapture[],
	variables: {} as TestVariables,
	resolvedFor: [] as (string | undefined)[],
}));

const noop = { mutate: vi.fn(), isPending: false };
vi.mock("@/queries", () => ({
	useInboxesQuery: () => ({ data: [inbox], isError: false, error: null, refetch: vi.fn() }),
	useInboxCapturesQuery: () => ({
		data: {
			data: state.captures,
			pagination: {
				total: state.captures.length,
				limit: 50,
				offset: 0,
				returned: state.captures.length,
				hasMore: false,
			},
		},
	}),
	useLoadMoreInboxCapturesMutation: () => noop,
	useStartInboxMutation: () => noop,
	useStopInboxMutation: () => noop,
	useDeleteInboxMutation: () => noop,
	useUpdateInboxResponseMutation: () => noop,
	useClearInboxCapturesMutation: () => noop,
}));
vi.mock("@/hooks/useVariableResolver", () => ({
	useVariableResolver: (options?: { collectionId?: string }) => {
		state.resolvedFor.push(options?.collectionId);
		return { getAllVariables: () => ({ ...state.variables }) };
	},
}));
vi.mock("./useInboxLive", () => ({
	useInboxLive: () => ({ watching: true, stopped: false, resume: vi.fn() }),
}));
vi.mock("@/components/shared/response-viewer/ResponseBody", () => ({
	default: ({ body }: { body: string }) => <div data-testid="response-body">{body}</div>,
}));

const { default: InboxView } = await import("./index");

const SECRET_VARIABLES: TestVariables = {
	apiKey: { value: SECRET, secret: true },
	region: { value: NOT_SECRET },
};

beforeEach(() => {
	state.resolvedFor = [];
	state.variables = SECRET_VARIABLES;
	useEngineStore.setState({
		engineStatus: "connected",
		engineCrash: null,
		engineCrashAheadOfPoll: false,
	});
});

afterEach(cleanup);

function renderTab(captures: InboxCapture[]) {
	state.captures = captures;
	render(
		<TooltipProvider>
			<InboxView />
		</TooltipProvider>
	);
	const row = screen.getAllByRole("button").find((b) => b.hasAttribute("aria-current"))!;
	return { row, list: row.closest("aside")!.textContent ?? "" };
}

describe("a list row's query", () => {
	it("hides a secret variable's value and keeps the others", () => {
		const { list } = renderTab([secretCapture()]);

		expect(list).not.toContain(SECRET);
		expect(list).toContain(`?key=${SECRET_UI_MASK}&region=${NOT_SECRET}`);
	});

	it("draws a variable that is not marked secret as stored", () => {
		state.variables = { apiKey: { value: SECRET } };
		const { list } = renderTab([secretCapture()]);

		expect(list).toContain(`?key=${SECRET}`);
	});
});

describe("a list row's path", () => {
	const short = `/${SECRET}`;

	it("hides a secret variable's value", () => {
		const { list } = renderTab([secretCapture({ path: short, query: "" })]);

		expect(list).not.toContain(SECRET);
		expect(list).toContain(`/${SECRET_UI_MASK}`);
	});

	it("draws a variable that is not marked secret as stored", () => {
		state.variables = { apiKey: { value: SECRET } };
		const { list } = renderTab([secretCapture({ path: short, query: "" })]);

		// The row cuts the path to its tail, which is all of the value that fits.
		expect(list).toContain(SECRET.slice(-8));
	});

	it("is masked before it is cut to the row's width", () => {
		// 11 characters shown: a cut applied first would keep a stored tail the masker misses.
		const { list } = renderTab([secretCapture({ path: `/v1/${SECRET}`, query: "" })]);

		expect(list).not.toContain(SECRET.slice(-8));
		expect(list).toContain(`/v1/${SECRET_UI_MASK}`);
	});
});

describe("a list row's tooltip", () => {
	// Long enough that masked it is still cut, so the row carries the full-path tooltip.
	const long = `/api/v1/webhooks/${SECRET}/orders/incoming`;

	it("shows the masked full path", async () => {
		const { row } = renderTab([secretCapture({ path: long, query: "" })]);

		fireEvent.focus(row);

		const tooltip = await screen.findByRole("tooltip");
		expect(tooltip.textContent).toBe(`/api/v1/webhooks/${SECRET_UI_MASK}/orders/incoming`);
	});

	it("shows the stored full path when the variable is not marked secret", async () => {
		state.variables = { apiKey: { value: SECRET } };
		const { row } = renderTab([secretCapture({ path: long, query: "" })]);

		fireEvent.focus(row);

		expect((await screen.findByRole("tooltip")).textContent).toBe(long);
	});

	it("is absent for a path that fits once masked", () => {
		const { row } = renderTab([secretCapture({ path: `/${SECRET}`, query: "" })]);

		fireEvent.focus(row);

		expect(screen.queryByRole("tooltip")).toBeNull();
	});
});

describe("the detail pane", () => {
	it("hides a secret variable's value everywhere it draws the capture", () => {
		renderTab([secretCapture()]);

		expect(document.body.textContent).not.toContain(SECRET);
	});

	it("is scoped to no collection: the globals and the active environment", () => {
		renderTab([secretCapture()]);

		expect(state.resolvedFor.length).toBeGreaterThan(0);
		expect(new Set(state.resolvedFor)).toEqual(new Set([undefined]));
	});
});
