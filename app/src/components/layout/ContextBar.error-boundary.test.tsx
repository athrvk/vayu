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
 * A render error in one context bar section is caught at that section: the other sections stay
 * mounted, and focusing another tab clears the crash (a section outlives a tab switch).
 *
 * A crash in a section's `useRelevance` is outside the section boundary (it falls to the root one),
 * so no case here covers it.
 *
 * The registry is stubbed, as in `ContextBar.lazy-section.test.tsx`.
 *
 * Mutation check: remove the `ErrorBoundary` around the section's `Component` and the first case
 * fails with the uncaught render error; drop its `resetKey` and the second keeps the fallback.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ComponentType } from "react";
import { act, render, screen } from "@testing-library/react";
import { ContextBar } from "./ContextBar";
import { TooltipProvider } from "@/components/ui";
import { useLayoutStore, useTabsStore } from "@/stores";

interface StubSection {
	id: string;
	title: string;
	appliesTo: () => boolean;
	Component: ComponentType<{ tab: unknown }>;
}

/** Whether the "Recent sends" section throws; cleared by a case to show the recovery. */
const flaky = { armed: true };

const sections: StubSection[] = [
	{
		id: "flaky",
		title: "Recent sends",
		appliesTo: () => true,
		Component: () => {
			if (flaky.armed) throw new Error("section exploded");
			return <p>flaky body</p>;
		},
	},
	{ id: "steady", title: "Steady", appliesTo: () => true, Component: () => <p>steady body</p> },
	{
		id: "proper",
		title: "GraphQL",
		appliesTo: () => true,
		Component: () => {
			throw new Error("proper exploded");
		},
	},
];

vi.mock("./context-bar/registry", () => ({
	sectionsForTab: (tab: { type: string } | undefined) =>
		tab?.type === "request" ? sections : [],
}));

beforeEach(() => {
	flaky.armed = true;
	// React reports the thrown render to the console; the cases assert on the boundary instead.
	vi.spyOn(console, "error").mockImplementation(() => {});
	useTabsStore.setState({
		openTabs: [
			{ id: "t1", type: "request", entityId: "r1" },
			{ id: "t2", type: "request", entityId: "r2" },
		],
		activeTabId: "t1",
	});
	useLayoutStore.setState({ contextBarOpen: true, contextBarCollapsedSections: [] });
});

afterEach(() => {
	vi.restoreAllMocks();
});

function renderBar() {
	return render(
		<TooltipProvider>
			<ContextBar />
		</TooltipProvider>
	);
}

describe("the context bar's section boundary", () => {
	it("shows the crash in its section and leaves the other section rendered", () => {
		renderBar();

		// The title is lowercased to read mid-sentence; "GraphQL" is a proper name and keeps its case.
		expect(screen.getByText("Couldn't render the recent sends section")).toBeInTheDocument();
		expect(screen.getByText("Couldn't render the GraphQL section")).toBeInTheDocument();
		expect(screen.getByText("section exploded")).toBeInTheDocument();
		expect(screen.getAllByRole("button", { name: "Try again" })).toHaveLength(2);
		expect(screen.getByText("steady body")).toBeInTheDocument();
	});

	it("clears the crash when another tab is focused", () => {
		renderBar();
		flaky.armed = false;

		act(() => useTabsStore.getState().focusTab("t2"));

		expect(screen.getByText("flaky body")).toBeInTheDocument();
		expect(screen.queryByText(/Couldn't render the recent sends/)).not.toBeInTheDocument();
	});
});
