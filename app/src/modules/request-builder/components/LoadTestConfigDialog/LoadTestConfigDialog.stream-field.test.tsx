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
 * A stream field the engine would refuse blocks Start (#4021): the request's Stream text path or
 * First content marker is fixed in its Settings tab, so the dialog names the field and holds the
 * run. Mutation check: drop `streamFieldError` from `firstBlockingError` and Start stays enabled;
 * drop the `startDisabledReason` branch and the hint reads "Fix the highlighted setting above."
 */

import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, cleanup, fireEvent } from "@testing-library/react";
import { TooltipProvider } from "@/components/ui";
import LoadTestConfigDialog from "./index";

vi.mock("../OAuth2LoadTestGuard", () => ({ default: () => null }));
vi.mock("@/queries", () => ({
	useConfigQuery: () => ({ data: { entries: [] } }),
	useCollectionsQuery: () => ({ data: [] }),
	useFullCollectionRequests: () => ({ requestsByCollection: new Map(), isLoading: false }),
	useRequestDefaultsQuery: () => ({ data: { headers: [] } }),
}));
vi.mock("@/queries/collections", () => ({
	useUpdateCollectionMutation: () => ({
		mutate: vi.fn(),
		isPending: false,
		isError: false,
		error: null,
	}),
	useDataFileReadingMutation: () => ({
		mutate: vi.fn(),
		isPending: false,
		isError: false,
		error: null,
	}),
}));
vi.mock("@/services/data-files/read-declared", () => ({
	canReadDeclaredDataFile: () => false,
	readDeclaredDataFile: vi.fn(),
}));

const SENTENCE =
	"Fix Stream text path in the Settings tab. Start with $, then use .name, ['name'], [n] or [*].";

function open(streamFieldError: string | null) {
	const onStart = vi.fn();
	render(
		<LoadTestConfigDialog
			onClose={vi.fn()}
			onStart={onStart}
			isStarting={false}
			hasPreRequestScript={false}
			hasInlinePreScript={false}
			hasPostRequestScript={false}
			isStreamingRequest
			isMcpRequest={false}
			streamFieldError={streamFieldError}
		/>,
		{ wrapper: TooltipProvider }
	);
	return { onStart };
}

beforeEach(() => {
	cleanup();
	localStorage.clear();
});

describe("a stream field the engine would refuse", () => {
	it("shows the sentence naming the field and disables Start", () => {
		const { onStart } = open(SENTENCE);

		expect(screen.getByText(/Fix Stream text path in the Settings tab/)).toHaveTextContent(
			SENTENCE
		);
		const start = screen.getByRole("button", { name: "Start" });
		expect(start).toBeDisabled();
		fireEvent.click(start);
		expect(onStart).not.toHaveBeenCalled();
	});

	it("tells the user the fix is outside this dialog", async () => {
		open(SENTENCE);

		const hint = document.querySelector<HTMLElement>('[data-slot="disabled-hint"]');
		expect(hint, "a gated Start renders its hint wrapper").not.toBeNull();
		fireEvent.focus(hint as HTMLElement);

		expect(
			await screen.findAllByText(/^Close this dialog and fix the stream setting/)
		).not.toHaveLength(0);
	});

	it("starts normally when the fields are fine", () => {
		const { onStart } = open(null);

		expect(screen.queryByText(/Fix Stream text path/)).toBeNull();
		fireEvent.click(screen.getByRole("button", { name: "Start" }));
		expect(onStart).toHaveBeenCalledTimes(1);
	});
});
