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
 * The MCP error-class budgets are the dialog's for an `mcp` request only (#4034). The budget table
 * and the carried-set rule are tested in `budgets.test.ts` / `carried-budgets.test.ts`; these cases
 * hold the wiring: the request's kind reaches the field list, the validation, the payload and the
 * remembered set. Mutation check: drop `mcpOnly` from `mcpErrorClassFields`, or stop passing
 * `isMcpRequest` on from `index.tsx`, and the non-mcp cases red.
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

function open(isMcpRequest: boolean) {
	const onStart = vi.fn();
	render(
		<LoadTestConfigDialog
			onClose={vi.fn()}
			onStart={onStart}
			isStarting={false}
			hasPreRequestScript={false}
			hasInlinePreScript={false}
			hasPostRequestScript={false}
			isStreamingRequest={false}
			isMcpRequest={isMcpRequest}
			streamFieldError={null}
		/>,
		{ wrapper: TooltipProvider }
	);
	return { onStart };
}

const openBudgets = () =>
	fireEvent.click(screen.getByRole("button", { name: /pass\/fail budgets/i }));

const toolErrors = () => screen.getByLabelText(/^MCP tool errors at most/i) as HTMLInputElement;

const started = (onStart: ReturnType<typeof vi.fn>): LoadTestConfig => {
	fireEvent.click(screen.getByRole("button", { name: "Start" }));
	expect(onStart).toHaveBeenCalledTimes(1);
	return onStart.mock.calls[0][0] as LoadTestConfig;
};

beforeEach(() => {
	cleanup();
	localStorage.clear();
});

describe("the MCP error-class budgets in the load-test dialog", () => {
	it("offers them, labelled as MCP, for an mcp request", () => {
		open(true);
		openBudgets();

		expect(toolErrors()).toBeInTheDocument();
		expect(screen.getByLabelText(/^MCP transport error rate at most/i)).toBeInTheDocument();
	});

	it("offers none of them for any other request", () => {
		open(false);
		openBudgets();

		expect(screen.queryByLabelText(/MCP/)).not.toBeInTheDocument();
		expect(screen.queryByLabelText(/tool errors/i)).not.toBeInTheDocument();
		expect(screen.getByLabelText(/^Error rate at most/i)).toBeInTheDocument();
	});

	it("sends a typed one with an mcp request", () => {
		const { onStart } = open(true);
		openBudgets();
		fireEvent.change(toolErrors(), { target: { value: "0" } });

		expect(started(onStart).thresholds).toMatchObject({ maxToolErrors: 0 });
	});

	it("does not send, check or announce one remembered from an mcp request on another", () => {
		const first = open(true);
		openBudgets();
		fireEvent.change(toolErrors(), { target: { value: "-1" } });
		expect(screen.getByRole("button", { name: "Start" })).toBeDisabled();
		fireEvent.change(toolErrors(), { target: { value: "2" } });
		expect(started(first.onStart).thresholds).toMatchObject({ maxToolErrors: 2 });

		cleanup();
		const second = open(false);

		// The seeded p99 travels with the memo and is the only thing left to carry.
		expect(screen.getByText(/Budgets carried over/)).not.toHaveTextContent(/MCP|tool errors/i);
		const config = started(second.onStart);
		expect(config.thresholds).not.toHaveProperty("maxToolErrors");
		expect(config.carriedBudgets).not.toContain("maxToolErrors");
	});
});
