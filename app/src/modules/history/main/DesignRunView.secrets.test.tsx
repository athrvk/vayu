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
 * A reopened design run hides a secret variable defined on a collection in the Raw tab (#4016),
 * as the live pane does. The copy's provider is mounted with no collection, which is part of what
 * detaches it, so the collection reaches the masker through `SentRequestScope`: the live request's,
 * or for a deleted request the collection the run composed against (`configSnapshot.collectionId`).
 *
 * In a file of its own because it mocks the variable queries the resolver reads, which the rest of
 * `DesignRunView.test.tsx` leaves to fail quietly.
 *
 * Mutation checks (each run, each failed, each restored): pass `collectionId={undefined}` to
 * `SentRequestScope` in `DesignRunView` and both "hides" cases fail; drop the
 * `?? run.configSnapshot?.collectionId` fallback and only the deleted-request case does; read
 * the builder's own `getAllVariables` in `useSentRequestVariables` (`MaskedSentRequest.tsx`) and
 * both "hides" cases fail.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { TooltipProvider } from "@/components/ui/tooltip";
import { SECRET_UI_MASK } from "@/services/codegen";
import type { Collection, Request, Run } from "@/types";
import DesignRunView from "./DesignRunView";

const SECRET = "tenant-s3cr3t";

const scope = vi.hoisted(() => ({
	liveRequest: undefined as Request | undefined,
	collections: [] as Collection[],
}));

vi.mock("@/hooks/useEngine", () => ({
	useEngine: () => ({ executeRequest: vi.fn(), composeRequest: vi.fn() }),
}));

vi.mock("@/queries", async () => {
	const actual = await vi.importActual<typeof import("@/queries")>("@/queries");
	return {
		...actual,
		// Settled either way: a live request, or a deletion (the orphan seed).
		useRequestQuery: () => ({
			data: scope.liveRequest,
			isLoading: false,
			isError: false,
			error: null,
			refetch: vi.fn(),
		}),
		useCollectionAncestors: () => [],
		useGlobalsQuery: () => ({ data: { variables: {} } }),
		useEnvironmentsQuery: () => ({ data: [] }),
		useCollectionsQuery: () => ({ data: scope.collections }),
	};
});

// Monaco does not run under jsdom; the Raw tab's text is the assertion.
vi.mock("@/components/ui/code-editor", () => ({
	CodeEditor: ({ value }: { value: string }) => <pre data-testid="code">{value}</pre>,
}));

function collectionWithTenant(secret: boolean): Collection {
	return {
		id: "col_1",
		name: "API",
		variables: { tenant: { value: SECRET, secret } },
	} as unknown as Collection;
}

function runWithSecret(snapshot: Record<string, unknown> = {}): Run {
	return {
		id: "run_1",
		type: "design",
		status: "completed",
		startTime: 1_750_000_000_000,
		endTime: 1_750_000_000_300,
		requestId: "req_1",
		environmentId: null,
		configSnapshot: {
			method: "POST",
			url: "https://api.example.test/users?tenant={{tenant}}",
			requestId: "req_1",
			...snapshot,
		},
		result: {
			timestamp: 1_750_000_000_000,
			statusCode: 200,
			statusText: "OK",
			latencyMs: 12,
			trace: {
				request: {
					method: "POST",
					url: `https://api.example.test/users?tenant=${SECRET}`,
					headers: { "X-Tenant": SECRET },
					body: `{"tenant":"${SECRET}"}`,
				},
				response: { headers: { "content-type": "application/json" }, body: "{}" },
			},
		},
	} as Run;
}

/** Every Raw-tab text the view draws, after opening the tab. */
function rawText(run: Run): string {
	const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
	render(
		<QueryClientProvider client={client}>
			<TooltipProvider>
				<DesignRunView run={run} />
			</TooltipProvider>
		</QueryClientProvider>
	);
	fireEvent.mouseDown(screen.getByRole("tab", { name: /^raw$/i }));
	return screen
		.getAllByTestId("code")
		.map((el) => el.textContent ?? "")
		.join("\n");
}

beforeEach(() => {
	scope.liveRequest = {
		id: "req_1",
		collectionId: "col_1",
		name: "Create user",
		auth: { mode: "none" },
	} as unknown as Request;
	scope.collections = [collectionWithTenant(true)];
});

afterEach(cleanup);

describe("a reopened design run's Raw tab (#4016)", () => {
	it("hides a secret defined on the live request's collection", () => {
		const raw = rawText(runWithSecret());

		expect(raw).toContain(`POST /users?tenant=${SECRET_UI_MASK} HTTP/1.1`);
		expect(raw).toContain(`{"tenant":"${SECRET_UI_MASK}"}`);
		expect(raw).not.toContain(SECRET);
	});

	it("hides it for a deleted request, by the collection the run composed against", () => {
		scope.liveRequest = undefined;

		const raw = rawText(runWithSecret({ collectionId: "col_1" }));

		expect(raw).toContain(SECRET_UI_MASK);
		expect(raw).not.toContain(SECRET);
	});

	it("draws a collection variable that is not secret as sent", () => {
		scope.collections = [collectionWithTenant(false)];

		const raw = rawText(runWithSecret());

		expect(raw).toContain(`POST /users?tenant=${SECRET} HTTP/1.1`);
		expect(raw).toContain(`{"tenant":"${SECRET}"}`);
	});
});
