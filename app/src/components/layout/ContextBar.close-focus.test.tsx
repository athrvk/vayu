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
 * The bar's own Close button sits inside the bar it closes. Closing unmounts the button that holds
 * focus, so without a hand-off focus falls to `<body>` and the next F6 restarts at the title bar
 * (#4222). It goes to the context rail, the control that reopens the bar.
 *
 * The registry is stubbed as in `ContextBar.relevance.test.tsx`: which real section renders is that
 * section's own test.
 */

import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";
import { ContextBar } from "./ContextBar";
import { RailButton } from "./RailButton";
import { TooltipProvider } from "@/components/ui";
import { useLayoutStore, useTabsStore } from "@/stores";

vi.mock("./context-bar/registry", () => ({
	sectionsForTab: (tab: { type: string } | undefined) =>
		tab?.type === "request"
			? [{ id: "plain", title: "Plain", appliesTo: () => true, Component: () => <p>body</p> }]
			: [],
}));

function renderBarBesideRail() {
	return render(
		<TooltipProvider>
			<ContextBar />
			<RailButton
				side="right"
				variant="tile"
				label="Plain section"
				active
				tabIndex={0}
				onClick={() => {}}
			>
				<span />
			</RailButton>
		</TooltipProvider>
	);
}

beforeEach(() => {
	useLayoutStore.setState({ contextBarOpen: true, contextBarWidth: 280 });
	useTabsStore.setState({
		openTabs: [{ id: "t1", type: "request", entityId: "req_1" }],
		activeTabId: "t1",
	});
});

describe("ContextBar's Close button", () => {
	it("leaves focus on the context rail when it closes the bar", () => {
		renderBarBesideRail();
		const close = screen.getByRole("button", { name: "Close context bar" });
		close.focus();

		// Enter on a native button is a click.
		fireEvent.click(close);

		expect(useLayoutStore.getState().contextBarOpen).toBe(false);
		expect(screen.queryByRole("complementary", { name: "Context sidebar" })).toBeNull();
		expect(document.activeElement).toBe(screen.getByRole("button", { name: "Plain section" }));
	});

	it("still closes the bar when focus is not inside it", () => {
		renderBarBesideRail();
		const rail = screen.getByRole("button", { name: "Plain section" });
		rail.focus();

		fireEvent.click(screen.getByRole("button", { name: "Close context bar" }));

		expect(useLayoutStore.getState().contextBarOpen).toBe(false);
		expect(document.activeElement).toBe(rail);
	});
});
