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
 * The Params SENDS line and the Body Resolved view hide it the same way (#4059).
 *
 * In a file of its own because it mocks the variable queries the resolver reads, which the rest of
 * `DesignRunView.test.tsx` leaves to fail quietly.
 *
 * Mutation checks (each run, each failed, each restored): pass `collectionId={undefined}` to
 * `SentRequestScope` in `DesignRunView` and every "hides" case fails; drop the
 * `?? run.configSnapshot?.collectionId` fallback and only the deleted-request case does; read the
 * builder's own `getAllVariables` in `useSentRequestVariables` (`sent-request-scope.ts`) and every
 * "hides" case fails. For the Params and Body previews (#4059): have `useVariableSupport` mask
 * against the builder's own `getAllVariables` and the Body case fails; read it in `ParamsPanel`
 * from the context and the SENDS case does. For the replay's `AUTH_FAILED` toast (#4158): drop
 * `maskStoredText` from `authFailedToast` (`execute-mapping.ts`) and the "hides" case fails; resolve
 * `getAllVariables` there from no collection (`collectionId: undefined`) and it fails too. For the
 * response body (#4147): leave `maskedBody` out of the response `MaskedRawRequestResponse` gets in
 * `ResponseViewer/index.tsx` and the "hides a secret the server echoed" case fails.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { TooltipProvider } from "@/components/ui/tooltip";
import { useToastStore } from "@/stores";
import { SECRET_UI_MASK } from "@/services/codegen";
import type { Collection, Request, Run } from "@/types";
import DesignRunView from "./DesignRunView";

const SECRET = "tenant-s3cr3t";

const scope = vi.hoisted(() => ({
	liveRequest: undefined as Request | undefined,
	collections: [] as Collection[],
	executeRequest: vi.fn(),
	composeRequest: vi.fn(),
}));

vi.mock("@/hooks/useEngine", () => ({
	useEngine: () => ({
		executeRequest: scope.executeRequest,
		composeRequest: scope.composeRequest,
	}),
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
vi.mock("@/components/shared/CodeEditor", () => ({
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

function renderView(run: Run) {
	const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
	return render(
		<QueryClientProvider client={client}>
			<TooltipProvider>
				<DesignRunView run={run} />
			</TooltipProvider>
		</QueryClientProvider>
	);
}

/** Every Raw-tab text the view draws, after opening the tab. */
function rawText(run: Run): string {
	renderView(run);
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
	scope.composeRequest.mockReset().mockResolvedValue({});
	scope.executeRequest.mockReset();
	useToastStore.setState({ toasts: [] });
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

/** The run with a server that echoed the collection's secret in its reply (#4147). */
function runEchoing(): Run {
	const run = runWithSecret();
	const trace = run.result?.trace as { response: { body: string } };
	trace.response.body = `{"echo":"${SECRET}"}`;
	return run;
}

describe("a reopened design run's response body (#4147)", () => {
	it("hides a secret the server echoed, in the Raw tab's received half", () => {
		const raw = rawText(runEchoing());

		expect(raw).toContain(`{"echo":"${SECRET_UI_MASK}"}`);
		expect(raw).not.toContain(SECRET);
	});

	it("draws it as received when the collection variable is not secret", () => {
		scope.collections = [collectionWithTenant(false)];

		expect(rawText(runEchoing())).toContain(`{"echo":"${SECRET}"}`);
	});
});

/**
 * The copy's provider has no collection, so it cannot resolve `{{tenant}}` and draws the token as
 * written. What the previews hide is a value the snapshot holds literally, the collection's secret
 * typed into the URL or the body.
 */
const LITERAL = {
	url: `https://api.example.test/users?tenant=${SECRET}`,
	body: { mode: "json", content: `{"tenant":"${SECRET}","note":"{{note}}"}` },
};

/** The Params tab's SENDS line, which is the tab a reopened run opens on. */
function sendsLine(run: Run): string {
	const { container } = renderView(run);
	const label = [...container.querySelectorAll("span")].find((el) => el.textContent === "Sends");
	return label?.nextElementSibling?.textContent ?? "";
}

/** The Body tab's Resolved view, after opening both. */
function resolvedBody(run: Run): string {
	renderView(run);
	fireEvent.mouseDown(screen.getAllByRole("tab", { name: /^body$/i })[0]);
	fireEvent.click(screen.getByRole("button", { name: "Resolved" }));
	return document.querySelector("pre")?.textContent ?? "";
}

describe("a reopened design run's Params and Body previews (#4059)", () => {
	it("hides the collection's secret in the SENDS line", () => {
		const sends = sendsLine(runWithSecret(LITERAL));

		expect(sends).toBe(`https://api.example.test/users?tenant=${SECRET_UI_MASK}`);
	});

	it("hides it in the Body Resolved view", () => {
		const resolved = resolvedBody(runWithSecret(LITERAL));

		expect(resolved).toContain(`"tenant":"${SECRET_UI_MASK}"`);
		expect(resolved).not.toContain(SECRET);
	});

	it("draws a collection variable that is not secret as sent, in both", () => {
		scope.collections = [collectionWithTenant(false)];

		expect(sendsLine(runWithSecret(LITERAL))).toContain(`tenant=${SECRET}`);
		cleanup();
		expect(resolvedBody(runWithSecret(LITERAL))).toContain(`"tenant":"${SECRET}"`);
	});
});

describe("a replay's AUTH_FAILED toast (#4158)", () => {
	const authFailed = {
		status: 0,
		statusText: "",
		headers: {},
		body: "",
		errorCode: "AUTH_FAILED",
		errorMessage: `accessTokenUrl https://idp.example.test/token?tenant=${SECRET} refused the client`,
	};

	/** The toast a replay raises, after pressing Send on the reopened run. */
	async function toastAfterSend(): Promise<string> {
		scope.executeRequest.mockResolvedValue(authFailed);
		renderView(runWithSecret());
		fireEvent.click(screen.getByRole("button", { name: /^send$/i }));
		await waitFor(() => expect(useToastStore.getState().toasts).toHaveLength(1));
		return useToastStore.getState().toasts[0].message;
	}

	it("hides a secret defined on the run's collection, and still relabels the field", async () => {
		expect(await toastAfterSend()).toBe(
			`Access token URL https://idp.example.test/token?tenant=${SECRET_UI_MASK} refused the client`
		);
	});

	it("draws a collection variable that is not secret as the engine said it", async () => {
		scope.collections = [collectionWithTenant(false)];

		expect(await toastAfterSend()).toContain(`tenant=${SECRET} refused`);
	});
});
