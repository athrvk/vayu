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
 * A render error in one bottom-panel tab's body is caught at that body: the tab list stays
 * mounted, and the other tab is still selectable.
 *
 * Mutation check: remove the `ErrorBoundary` around `<Body />` and the case fails with the
 * uncaught render error.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { useLayoutStore } from "@/stores";
import { BottomPanel } from "./BottomPanel";

vi.mock("@/modules/console", () => ({
	ConsoleTab: () => {
		throw new Error("console row exploded");
	},
}));
vi.mock("@/modules/logs", () => ({ LogsTab: () => <div data-testid="logs-tab" /> }));

beforeEach(() => {
	// React reports the thrown render to the console; the case asserts on the boundary instead.
	vi.spyOn(console, "error").mockImplementation(() => {});
	useLayoutStore.setState({ bottomPanelOpen: true, bottomPanelTab: "console" });
});

afterEach(() => {
	vi.restoreAllMocks();
});

describe("the bottom panel's body boundary", () => {
	it("shows the crash in the Console body and leaves the tab list with Logs selectable", () => {
		render(<BottomPanel />);

		expect(screen.getByText("Couldn't render the console")).toBeInTheDocument();
		expect(screen.getByText("console row exploded")).toBeInTheDocument();
		expect(screen.getAllByRole("tab").map((tab) => tab.textContent)).toEqual([
			"Console",
			"Logs",
		]);

		fireEvent.mouseDown(screen.getByRole("tab", { name: "Logs" }));

		expect(screen.getByTestId("logs-tab")).toBeInTheDocument();
		expect(screen.queryByText("Couldn't render the console")).not.toBeInTheDocument();
	});
});
