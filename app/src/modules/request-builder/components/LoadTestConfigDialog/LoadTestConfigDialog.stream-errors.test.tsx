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
 * The "Stream errors at most" budget (#4077) is offered to a streaming request only, and a typed 0
 * is a budget: "no stream may error". Mutation check: make the field `minInclusive: false` or read
 * the typed value through a truthiness test and the 0 case reds; drop `streamOnly` and the
 * non-streaming case reds.
 */

import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, cleanup, fireEvent } from "@testing-library/react";
import { TooltipProvider } from "@/components/ui";
import type { LoadTestConfig } from "@/types";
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

function open(isStreamingRequest: boolean) {
	const onStart = vi.fn();
	render(
		<LoadTestConfigDialog
			onClose={vi.fn()}
			onStart={onStart}
			isStarting={false}
			hasPreRequestScript={false}
			hasInlinePreScript={false}
			hasPostRequestScript={false}
			isStreamingRequest={isStreamingRequest}
			isMcpRequest={false}
			streamFieldError={null}
		/>,
		{ wrapper: TooltipProvider }
	);
	fireEvent.click(screen.getByRole("button", { name: /pass\/fail budgets/i }));
	return { onStart };
}

const streamErrors = () => screen.queryByLabelText(/^stream errors at most/i);

beforeEach(() => {
	cleanup();
	localStorage.clear();
});

describe("the stream errors budget", () => {
	it("is offered for a streaming request", () => {
		open(true);
		expect(streamErrors()).toBeInTheDocument();
	});

	it("is not offered for a request that does not stream", () => {
		open(false);
		expect(streamErrors()).not.toBeInTheDocument();
	});

	it("sends a typed 0 under the engine's key", () => {
		const { onStart } = open(true);
		fireEvent.change(streamErrors()!, { target: { value: "0" } });
		fireEvent.click(screen.getByRole("button", { name: "Start" }));

		const config = onStart.mock.calls[0][0] as LoadTestConfig;
		expect(config.thresholds).toMatchObject({ streamErroredStreamsMax: 0 });
	});
});
