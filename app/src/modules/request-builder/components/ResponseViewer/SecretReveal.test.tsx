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
 * The Response pane's eye: hidden first, the true text on a press, across the pane's tabs and its
 * Copy, for one exchange only.
 *
 * Mutation checks (each run, failed, restored): hand the scope `hiddenScope` whatever `revealed`
 * says and every "shows" case fails; compare exchanges by request id alone and the next-Send,
 * new-response cases fail; compare by response alone and the stored-record case fails; draw the
 * dialog outside `StillHidden` and the example case fails; drop the `hasSecrets` gate and the
 * no-secret case fails.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { TooltipProvider } from "@/components/ui";
import { SECRET_UI_MASK } from "@/services/codegen";
import { useExecutionEventsStore } from "@/stores";
import { useTabSelectionStore } from "@/stores/tab-selection-store";
import type { ResponseState } from "../../types";
import ResponseViewer from "./index";
import { NOT_SECRET, SECRET, jsonResponse, scopeOf } from "./response-body-secrets.testkit";

// Monaco does not run under jsdom; the editor's text is the assertion.
vi.mock("@/components/shared/CodeEditor", () => ({
	CodeEditor: ({ value }: { value?: string }) => <div data-testid="editor">{value}</div>,
}));
vi.mock("@/queries", async (original) => ({
	...(await original<typeof import("@/queries")>()),
	useCreateRequestExampleMutation: () => ({ mutate: vi.fn(), isPending: false, error: null }),
}));

const state: { response: ResponseState | null; request: { id: string | null } } = {
	response: null,
	request: { id: "req-1" },
};
vi.mock("../../context", () => ({
	useRequestBuilderContext: () => ({ ...state, isExecuting: false, getAllVariables: () => ({}) }),
}));

beforeEach(() => {
	useTabSelectionStore.getState().clearAll();
	useExecutionEventsStore.getState().clear();
	state.request = { id: "req-1" };
});
afterEach(() => {
	cleanup();
	vi.useRealTimers();
});

const withHeader = () => jsonResponse(undefined, { headers: { "x-token": SECRET } });

function renderPane(response: ResponseState, variables?: Parameters<typeof scopeOf>[0]) {
	const Scope = scopeOf(variables);
	const pane = () => (
		<TooltipProvider>
			<Scope>
				<ResponseViewer />
			</Scope>
		</TooltipProvider>
	);
	state.response = response;
	const view = render(pane());
	return (next: ResponseState) => {
		state.response = next;
		view.rerender(pane());
	};
}

const editorText = () => screen.getAllByTestId("editor").map((el) => el.textContent);
const show = () => fireEvent.click(screen.getByRole("button", { name: "Show secret values" }));

function selectTab(name: RegExp) {
	const trigger = screen.getByRole("tab", { name });
	trigger.focus();
	fireEvent.mouseDown(trigger);
}

function expectHidden() {
	expect(editorText().join()).toContain(SECRET_UI_MASK);
	expect(editorText().join()).not.toContain(SECRET);
}

describe("the Response pane's secret values", () => {
	it("start hidden, show on a press and hide on the next", () => {
		renderPane(jsonResponse());
		expectHidden();

		show();
		expect(editorText().join()).toContain(SECRET);

		fireEvent.click(screen.getByRole("button", { name: "Hide secret values" }));
		expectHidden();
	});

	it("show in the Headers and Raw tabs from the one press", () => {
		renderPane(withHeader());
		show();

		selectTab(/^headers/i);
		expect(screen.getByRole("tabpanel").textContent).toContain(SECRET);
		selectTab(/^raw$/i);
		expect(editorText().join()).toContain(`x-token: ${SECRET}`);
	});

	it("are what Copy takes while they show", async () => {
		const writeText = vi.fn(() => Promise.resolve());
		vi.stubGlobal("navigator", { ...navigator, clipboard: { writeText } });
		renderPane(jsonResponse());
		show();
		fireEvent.click(screen.getByRole("button", { name: /^copy/i }));

		await waitFor(() => expect(writeText).toHaveBeenCalledTimes(1));
		expect(writeText).toHaveBeenCalledWith(expect.stringContaining(SECRET));
		vi.unstubAllGlobals();
	});

	it("hide again at the next Send, before its response lands", () => {
		renderPane(jsonResponse());
		show();

		act(() => useExecutionEventsStore.getState().beginSend("req-1"));
		expectHidden();
	});

	it("stay shown when a stream's stored record replaces its feed under the same press", () => {
		useExecutionEventsStore.getState().beginSend("req-1");
		const showNext = renderPane(jsonResponse());
		show();

		showNext(jsonResponse());
		expect(editorText().join()).toContain(SECRET);
	});

	it("hide for a new response of a copy with no request id, which records no press", () => {
		state.request = { id: null };
		const showNext = renderPane(jsonResponse());
		show();

		showNext(jsonResponse());
		expectHidden();
	});

	it("hide for another request", () => {
		const showNext = renderPane(jsonResponse());
		show();

		state.request = { id: "req-2" };
		showNext(jsonResponse());
		expectHidden();
	});

	it("still warn in Save as example while they show", () => {
		renderPane(jsonResponse());
		show();
		fireEvent.click(screen.getByRole("button", { name: /save as example/i }));

		expect(screen.getByText(/contains a secret variable's value/i)).toBeTruthy();
	});

	it("have no button when no secret variable in scope holds a value", () => {
		renderPane(jsonResponse(), {
			region: { value: NOT_SECRET },
			unset: { value: " ", secret: true },
		});

		expect(screen.queryByRole("button", { name: /secret values/i })).toBeNull();
	});
});
