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
 * The baseline action records a paged list whole (#3824): the items the engine read across every
 * page, never the one page the response pane shows, and it stays disabled, saying why, when the
 * reply is paged and no whole list arrived. The cases for each reason are
 * `list-snapshot-baseline.test.ts`'s; this file holds the wiring to the button.
 *
 * Mutation checks: drop the `mcp.list` branch of `baselineFromResponse` and the first case records
 * nothing; record a reply's own list whatever it pages and the second records page one.
 */

import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { TooltipProvider } from "@/components/ui";
import type { ElementDef } from "@/types";
import type { ResponseState } from "../../../types";
import SnapshotBaselineAction from "./SnapshotBaselineAction";

afterEach(cleanup);

const ELEMENT = {
	id: "s",
	kind: "assert.snapshot",
	enabled: true,
	config: { method: "tools/list" },
} as ElementDef;
const PAGE_ONE = [{ name: "search" }];
const WHOLE = [{ name: "search" }, { name: "fetch" }];
const BODY = JSON.stringify({ result: { tools: PAGE_ONE, nextCursor: "c2" } });

function shown(extra: Partial<ResponseState> = {}): ResponseState {
	return {
		status: 200,
		statusText: "OK",
		headers: {},
		body: BODY,
		bodyRaw: BODY,
		time: 1,
		size: 1,
		...extra,
	};
}

function renderAction(response: ResponseState) {
	const onRecord = vi.fn();
	render(
		<TooltipProvider>
			<SnapshotBaselineAction element={ELEMENT} response={response} onRecord={onRecord} />
		</TooltipProvider>
	);
	return {
		onRecord,
		button: screen.getByRole("button", { name: "Use the current reply as the baseline" }),
	};
}

describe("SnapshotBaselineAction", () => {
	it("records the whole list the engine read, not the page on screen", () => {
		const { onRecord, button } = renderAction(
			shown({ mcp: { pages: 2, list: { method: "tools/list", items: WHOLE } } })
		);

		fireEvent.click(button);
		expect(onRecord).toHaveBeenCalledWith(WHOLE);
	});

	it("is disabled on a paged reply read no further, and says why", async () => {
		const { onRecord, button } = renderAction(shown());

		expect((button as HTMLButtonElement).disabled).toBe(true);
		fireEvent.click(button);
		expect(onRecord).not.toHaveBeenCalled();
		fireEvent.focus(button.closest('[data-slot="disabled-hint"]') as HTMLElement);
		expect((await screen.findByRole("tooltip")).textContent).toContain(
			"The reply holds one page of the list - Send again to read every page"
		);
	});
});
