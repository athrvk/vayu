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
 * The Examples tab never draws a secret variable's value (#4167). A saved example keeps the body
 * and headers a server sent, a mock serves them back, and Save as example stores them as received;
 * the tab masks them at draw time only, as the Body and Raw tabs do. A variable not marked secret,
 * and a render under no scope, draw the example as stored. A cut body masks a prefix of a value at
 * its tail too, and an uncut one does not. A collapsed row builds no masker: a request can list
 * many.
 *
 * Mutation checks (each run, each failed, each restored): hand `ResponseBody` `example.body` and
 * the body cases fail; draw `header.value` and the header case fails; pass `false` for the cut flag
 * and the cut case fails, `true` always and the uncut case fails; build the masker with `needed`
 * true and the collapsed case fails.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { ReactNode } from "react";
import { TooltipProvider } from "@/components/ui/tooltip";
import { SECRET_UI_MASK } from "@/services/codegen";
import * as secretDisplay from "@/modules/request-builder/utils/secret-display";
import {
	NOT_SECRET,
	SECRET,
	SECRET_VARIABLES,
	scopeOf,
} from "@/components/shared/response-viewer/script-request-secrets.testkit";
import type { RequestExample } from "@/types";
import ExamplesPanel from "./ExamplesPanel";

const examples: { value: RequestExample[] } = { value: [] };

vi.mock("@/queries", () => ({
	useRequestExamplesQuery: () => ({ data: examples.value, isLoading: false, isError: false }),
	useDeleteRequestExampleMutation: () => ({
		mutate: vi.fn(),
		reset: vi.fn(),
		isPending: false,
		error: null,
	}),
	useRestoreTrashMutation: () => ({ mutateAsync: vi.fn(), isPending: false }),
	useRequestQuery: () => ({ data: undefined }),
	useCollectionsQuery: () => ({ data: undefined }),
	useUpdateRequestMutation: () => ({ mutate: vi.fn() }),
}));

vi.mock("../../../context", () => ({
	useRequestBuilderContext: () => ({ request: { id: "req_1" } }),
}));

// Monaco does not run under jsdom; the body's text is the assertion.
vi.mock("@/components/shared/CodeEditor", () => ({
	CodeEditor: ({ value }: { value: string }) => <div data-testid="code-editor">{value}</div>,
}));

vi.mock("@/modules/request-builder/utils/secret-display", async (importOriginal) => {
	const actual =
		await importOriginal<typeof import("@/modules/request-builder/utils/secret-display")>();
	return { ...actual, uiSecretMasker: vi.fn(actual.uiSecretMasker) };
});
const buildMasker = vi.mocked(secretDisplay.uiSecretMasker);

function example(overrides: Partial<RequestExample> = {}): RequestExample {
	return {
		id: "exa_1",
		name: "200 OK",
		status: 200,
		headers: [
			{ key: "Content-Type", value: "application/json", enabled: true },
			{ key: "X-Echo", value: SECRET, enabled: true },
		],
		body: `{"token":"${SECRET}","region":"${NOT_SECRET}"}`,
		contentType: "application/json",
		origin: "user",
		...overrides,
	};
}

/** The scope a host declares, or none for a bare render, inside the tooltip provider. */
function wrapperOf(Scope: ReturnType<typeof scopeOf> | null) {
	return function Wrapper({ children }: { children: ReactNode }) {
		return <TooltipProvider>{Scope ? <Scope>{children}</Scope> : children}</TooltipProvider>;
	};
}

/** The row's expander: the name sits inside the button, beside the delete and copy ones. */
const expandRow = () => fireEvent.click(screen.getByText("200 OK"));

/** Renders the panel, under a scope over @p variables or none, and expands the row. */
function renderExpanded(variables: Parameters<typeof scopeOf>[0] | null = SECRET_VARIABLES) {
	const view = render(<ExamplesPanel />, {
		wrapper: wrapperOf(variables ? scopeOf(variables) : null),
	});
	expandRow();
	return view;
}

const drawn = () => document.body.textContent ?? "";

beforeEach(() => {
	cleanup();
	buildMasker.mockClear();
	examples.value = [example()];
});

describe("the Examples tab under a secret variable", () => {
	it("masks the value in the body and never draws it", () => {
		renderExpanded();

		expect(screen.getByTestId("code-editor").textContent).toContain(
			`"token": "${SECRET_UI_MASK}"`
		);
		expect(drawn()).not.toContain(SECRET);
	});

	it("masks the value in a header row", () => {
		renderExpanded();

		expect(screen.getByText(SECRET_UI_MASK)).toBeTruthy();
		expect(drawn()).not.toContain(SECRET);
	});

	it("draws a variable that is not secret as stored", () => {
		examples.value = [
			example({
				headers: [{ key: "X-Region", value: NOT_SECRET, enabled: true }],
				body: `{"region":"${NOT_SECRET}"}`,
			}),
		];
		renderExpanded();

		expect(screen.getByText(NOT_SECRET)).toBeTruthy();
		expect(screen.getByTestId("code-editor").textContent).toContain(NOT_SECRET);
		expect(drawn()).not.toContain(SECRET_UI_MASK);
	});

	it("draws the example as stored under no scope", () => {
		renderExpanded(null);

		expect(screen.getByTestId("code-editor").textContent).toContain(SECRET);
		expect(screen.getByText(SECRET)).toBeTruthy();
	});

	it("masks a prefix of the value at the tail of a cut body", () => {
		examples.value = [
			example({ headers: [], body: `{"token":"${SECRET.slice(0, 7)}`, bodyTruncated: true }),
		];
		renderExpanded();

		expect(drawn()).not.toContain(SECRET.slice(0, 7));
	});

	it("keeps a tail that merely starts like the value in an uncut body", () => {
		// The other half of the cut flag: an uncut body ends where the server's did.
		examples.value = [example({ headers: [], body: `{"token":"${SECRET.slice(0, 7)}` })];
		renderExpanded();

		expect(drawn()).toContain(SECRET.slice(0, 7));
	});

	it("builds no masker for a collapsed row", () => {
		render(<ExamplesPanel />, { wrapper: wrapperOf(scopeOf()) });
		expect(buildMasker).not.toHaveBeenCalled();

		expandRow();
		expect(buildMasker).toHaveBeenCalled();
	});
});
