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
 * Where focus goes when Send and Stop trade places (#4226).
 *
 * While a stream is open Send is replaced by Stop, two different elements, so the focused one is
 * removed and focus would fall to `<body>`. A removal is something jsdom models, so these cases
 * read `document.activeElement`, which is `<body>` without the hand-off
 * (`useSendStopFocusHandOff`): the URL field when Send held focus, never Stop (destructive, so
 * click-only); Send when Stop held it.
 *
 * Mutation-check: drop the `ref` from the Send button (or from Stop, or the hook's layout effect)
 * and the matching cases fail with focus on `<body>`.
 *
 * The real `UrlInput` is mounted: the target is the field the user types in, found by the id the
 * shell's own focus commands use.
 */

import { afterEach, describe, it, expect, vi } from "vitest";
import { render, screen, cleanup, fireEvent } from "@testing-library/react";
import { TooltipProvider } from "@/components/ui";
import { RequestBuilderContext } from "../../context";
import type { RequestBuilderContextValue } from "../../types";
import { createDefaultRequestState } from "../../utils/request-state";
import { emptyDrafts } from "../../utils/body-drafts";
import UrlBar from "./index";

vi.mock("./MethodSelector", () => ({ default: () => null }));

function contextFor(url: string, isStreaming: boolean): RequestBuilderContextValue {
	return {
		request: { ...createDefaultRequestState(), id: "r1", url },
		setRequest: vi.fn(),
		updateField: vi.fn(),
		getBodyDrafts: () => emptyDrafts(null),
		setBodyDrafts: vi.fn(),
		resolveString: (s: string) => s,
		getAllVariables: () => ({}),
		getVariableOrigins: () => [],
		updateVariable: vi.fn(),
		writableScopes: [],
		isExecuting: false,
		canCancelSend: false,
		cancelSend: vi.fn(),
		isStreaming,
		stopStream: vi.fn(async () => {}),
		executeRequest: vi.fn(async () => {}),
		startLoadTest: vi.fn(),
		canStartLoadTest: false,
		sendWithRow: { available: false },
		lastRowIndex: null,
		rememberRowIndex: vi.fn(),
	} as unknown as RequestBuilderContextValue;
}

function bar(context: RequestBuilderContextValue) {
	return (
		<TooltipProvider>
			<RequestBuilderContext.Provider value={context}>
				<UrlBar />
			</RequestBuilderContext.Provider>
		</TooltipProvider>
	);
}

const URL = "https://example.test";

afterEach(cleanup);

describe("Send and Stop trading places", () => {
	it("hands Send's focus to the URL field when the stream opens, not to Stop", () => {
		const view = render(bar(contextFor(URL, false)));
		screen.getByRole("button", { name: "Send" }).focus();

		view.rerender(bar(contextFor(URL, true)));

		expect(document.activeElement).toBe(screen.getByLabelText("Request URL"));
		expect(document.activeElement).not.toBe(screen.getByRole("button", { name: "Stop" }));
	});

	it("hands Stop's focus to Send when the stream ends", () => {
		const view = render(bar(contextFor(URL, true)));
		screen.getByRole("button", { name: "Stop" }).focus();

		view.rerender(bar(contextFor(URL, false)));

		expect(document.activeElement).toBe(screen.getByRole("button", { name: "Send" }));
	});

	it("hands Stop's focus to the URL field when the URL was cleared and Send is disabled", () => {
		const view = render(bar(contextFor(URL, true)));
		screen.getByRole("button", { name: "Stop" }).focus();

		view.rerender(bar(contextFor("", false)));

		expect(document.activeElement).toBe(screen.getByLabelText("Request URL"));
	});

	it("moves nothing when another control held focus across the swap", () => {
		const view = render(bar(contextFor(URL, false)));
		const field = screen.getByLabelText("Request URL");
		field.focus();

		view.rerender(bar(contextFor(URL, true)));
		expect(document.activeElement).toBe(field);

		screen.getByRole("button", { name: "Stop" }).focus();
		field.focus();
		view.rerender(bar(contextFor(URL, false)));
		expect(document.activeElement).toBe(field);
	});

	it("does not send on Enter in the URL field the focus was handed to", () => {
		const view = render(bar(contextFor(URL, false)));
		screen.getByRole("button", { name: "Send" }).focus();
		const streaming = contextFor(URL, true);
		view.rerender(bar(streaming));

		fireEvent.keyDown(document.activeElement ?? document.body, { key: "Enter" });

		expect(streaming.executeRequest).not.toHaveBeenCalled();
		expect(streaming.stopStream).not.toHaveBeenCalled();
	});
});
