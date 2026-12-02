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
 * What the response pane hands out follows what it draws (#4147): Copy writes the masked text, and
 * Download writes the masked text or the masked bytes of a base64 body, so no file or clipboard
 * holds a value the pane hides. Nothing is rewritten at rest: `ResponseState` keeps the true body,
 * and Save as example, which stores what the server sent, still gets it.
 *
 * The body is masked once per body: the Body tab, its Raw mode, the Raw tab and a re-render share
 * one derivation, counted on a fixed scope getter (a new getter would rebuild the masker). The
 * view cases are `response-body-secrets.test.tsx`.
 *
 * Mutation checks (each run, each failed, each restored): hand `ResponseActions` `shown.rawBytes`
 * and the base64 download cases fail; hand it `receivedBody(shown)` and the copy and text download
 * cases fail; hand `SaveAsExampleDialog` the masked body and the save case fails; mask the body
 * again in `MaskedRawRequestResponse` and the mask-once case fails; drop the memo in
 * `useMaskedResponseBody` and the same case fails.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { TooltipProvider } from "@/components/ui";
import { SECRET_UI_MASK } from "@/services/codegen";
import { useTabSelectionStore } from "@/stores/tab-selection-store";
import type { ResponseState } from "../../types";
import * as secretDisplay from "../../utils/secret-display";
import ResponseViewer from "./index";
import {
	ECHO,
	SECRET,
	SecretScope,
	base64Response,
	jsonResponse,
	textResponse,
} from "./response-body-secrets.testkit";

// Monaco does not run under jsdom; the editor's text is the assertion.
vi.mock("@/components/ui", async (importOriginal) => ({
	...(await importOriginal<typeof import("@/components/ui")>()),
	CodeEditor: ({ value }: { value?: string }) => <div data-testid="editor">{value}</div>,
}));

const createRequestExample = vi.fn();
vi.mock("@/services/api", () => ({
	apiService: {
		createRequestExample: (requestId: string, example: unknown) =>
			createRequestExample(requestId, example),
	},
}));

vi.mock("../../utils/secret-display", async (importOriginal) => {
	const actual = await importOriginal<typeof import("../../utils/secret-display")>();
	return { ...actual, maskResponseBodyFields: vi.fn(actual.maskResponseBodyFields) };
});
const maskCalls = vi.mocked(secretDisplay.maskResponseBodyFields);

const state: { response: ResponseState | null } = { response: null };
vi.mock("../../context", () => ({
	useRequestBuilderContext: () => ({
		...state,
		isExecuting: false,
		request: { id: "req-1" },
		getAllVariables: () => ({}),
	}),
}));

let written: string[];
let blobs: Blob[];

beforeEach(() => {
	written = [];
	blobs = [];
	maskCalls.mockClear();
	createRequestExample.mockReset();
	createRequestExample.mockResolvedValue({ id: "exa_1" });
	useTabSelectionStore.getState().clearAll();
	Object.defineProperty(navigator, "clipboard", {
		configurable: true,
		value: { writeText: vi.fn(async (text: string) => void written.push(text)) },
	});
	vi.spyOn(URL, "createObjectURL").mockImplementation((blob: Blob | MediaSource) => {
		blobs.push(blob as Blob);
		return "blob:test";
	});
	vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});
	vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
});

afterEach(() => {
	cleanup();
	vi.restoreAllMocks();
});

function pane() {
	const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
	return (
		<QueryClientProvider client={client}>
			<TooltipProvider>
				<ResponseViewer />
			</TooltipProvider>
		</QueryClientProvider>
	);
}

function renderPane(shown: ResponseState, scoped = true) {
	state.response = shown;
	return render(scoped ? <SecretScope>{pane()}</SecretScope> : pane());
}

const copy = () => fireEvent.click(screen.getByRole("button", { name: "Copy response" }));
const download = () => fireEvent.click(screen.getByRole("button", { name: "Download response" }));

/** The blob Download wrote: the last one, since a preview may have made its own before it. */
async function downloaded(): Promise<string> {
	await waitFor(() => expect(blobs.length).toBeGreaterThan(0));
	return blobs[blobs.length - 1].text();
}

describe("Copy and Download with a secret variable in scope", () => {
	it("copy the masked text", async () => {
		renderPane(textResponse());
		copy();

		await waitFor(() => expect(written).toEqual([`token=${SECRET_UI_MASK};end`]));
	});

	it("copy the received copy, masked, not the indented one", async () => {
		renderPane(jsonResponse());
		copy();

		await waitFor(() => expect(written).toHaveLength(1));
		expect(written[0]).toBe(`{"echo":"${SECRET_UI_MASK}","keep":"yes"}`);
	});

	it("copy a secret's prefix at the end of a body a cap went through, masked", async () => {
		renderPane(textResponse({ body: "a=s3cr", bodyRaw: "a=s3cr", bodyCapped: true }));
		copy();

		await waitFor(() => expect(written).toEqual([`a=${SECRET_UI_MASK}`]));
	});

	it("download the masked text", async () => {
		renderPane(textResponse());
		download();

		expect(await downloaded()).toBe(`token=${SECRET_UI_MASK};end`);
	});

	it("download the masked bytes of a base64 body of a text type", async () => {
		renderPane(base64Response(ECHO, "text/plain; charset=utf-8"));
		download();

		expect(await downloaded()).toBe(`token=${SECRET_UI_MASK};end`);
	});

	it("download the masked bytes of a base64 body with no text view", async () => {
		renderPane(base64Response(`\u0001bin ${SECRET} bin\u0002`, "application/octet-stream"));
		download();

		expect(await downloaded()).toBe(`\u0001bin ${SECRET_UI_MASK} bin\u0002`);
	});

	it("download a secret's prefix at the end of a cut base64 body, masked", async () => {
		renderPane(base64Response("a=s3cr", "application/octet-stream", { bodyTruncated: true }));
		download();

		expect(await downloaded()).toBe(`a=${SECRET_UI_MASK}`);
	});
});

describe("Copy and Download drawn as stored", () => {
	it("copy and download the text of a pane under no scope", async () => {
		renderPane(textResponse(), false);
		copy();
		download();

		await waitFor(() => expect(written).toEqual([ECHO]));
		expect(await downloaded()).toBe(ECHO);
	});
});

describe("the true body", () => {
	it("stays in ResponseState: the pane masks a copy and rewrites nothing", () => {
		const shown = base64Response(ECHO, "text/plain");
		const before = { body: shown.body, bodyRaw: shown.bodyRaw, bytes: shown.rawBytes?.data };
		const bytesBefore = Array.from(before.bytes ?? []);
		renderPane(shown);

		expect(screen.getByTestId("editor").textContent).toContain(SECRET_UI_MASK);
		expect(shown.body).toBe(ECHO);
		expect(shown.bodyRaw).toBe(ECHO);
		expect(shown.rawBytes?.data).toBe(before.bytes);
		expect(Array.from(shown.rawBytes?.data ?? [])).toEqual(bytesBefore);
	});

	it("is what Save as example stores, while the pane draws it masked", async () => {
		renderPane(jsonResponse());
		expect(screen.getByTestId("editor").textContent).not.toContain(SECRET);

		fireEvent.click(screen.getByRole("button", { name: /save as example/i }));
		fireEvent.click(screen.getByRole("button", { name: /save example/i }));

		await waitFor(() => expect(createRequestExample).toHaveBeenCalledTimes(1));
		expect(createRequestExample.mock.calls[0][1].body).toBe(
			`{"echo":"${SECRET}","keep":"yes"}`
		);
	});
});

describe("the body masked once", () => {
	it("is searched once across the Body tab, its Raw mode, the Raw tab and a re-render", () => {
		const { rerender } = renderPane(textResponse());
		expect(maskCalls).toHaveBeenCalledTimes(1);

		fireEvent.click(screen.getByRole("radio", { name: /raw/i }));
		const trigger = screen.getByRole("tab", { name: /^raw$/i });
		trigger.focus();
		fireEvent.mouseDown(trigger);
		expect(screen.getByTestId("editor").textContent).toContain(`token=${SECRET_UI_MASK}`);
		rerender(<SecretScope>{pane()}</SecretScope>);

		expect(maskCalls).toHaveBeenCalledTimes(1);
	});

	it("is searched again for the next response", () => {
		const { rerender } = renderPane(textResponse());
		state.response = textResponse({ body: "next", bodyRaw: "next" });
		rerender(<SecretScope>{pane()}</SecretScope>);

		expect(maskCalls).toHaveBeenCalledTimes(2);
	});
});
