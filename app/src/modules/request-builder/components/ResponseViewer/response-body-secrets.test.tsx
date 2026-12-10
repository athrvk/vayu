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
 * The response pane draws the body with a secret variable's value hidden (#4147): the Body tab in
 * Pretty and Raw, the HTML preview, an image drawn from bytes, the MCP result view above it, and the
 * Raw tab's `<` half. A server that echoes a token in its reply has disclosed it, so the value is
 * hidden whichever of the three shapes the engine delivered the body in (text, base64 of a text
 * type, base64 of other bytes). A body a cap went through (`bodyCapped`, `bodyTruncated`) is masked
 * at its tail too, a prefix of the secret included; an uncut body is not. The cut at
 * `LARGE_BODY_BYTES` happens after the mask, so a value straddling it leaves nothing behind.
 * `ResponseState` keeps the true text, and a variable not marked secret, or a pane under no scope,
 * draws the body as stored. Copy, Download, save as example and the mask-once rule are
 * `response-body-secrets.take-out.test.tsx`.
 *
 * Mutation checks (each run, each failed, each restored): hand the Body tab `shown.body` and
 * `shown.bodyRaw` (not the masked fields) and the Pretty, Raw-mode, preview and MCP cases fail; hand
 * it `shown.rawBytes` and the image case fails; hand `McpResultView` the unmasked fields and its
 * case fails; hand it `mcp.response` unmasked (`ShownMcpResult`) and the final-response case fails; hand `MaskedRawRequestResponse` `response={shown}` and every Raw-tab case fails; pass
 * `cut` as always false and the cut cases fail, as always true and the uncut case fails; slice the
 * fields the pane masks to `LARGE_BODY_BYTES` before the mask and the straddling cases fail; collect
 * every variable's value in `collectSecrets` and the not-marked case fails.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { TooltipProvider } from "@/components/ui";
import { LARGE_BODY_BYTES } from "@/components/shared/response-viewer";
import { SECRET_UI_MASK } from "@/services/codegen";
import { useTabSelectionStore } from "@/stores/tab-selection-store";
import type { ResponseState } from "../../types";
import ResponseViewer from "./index";
import {
	ECHO,
	NOT_SECRET,
	SECRET,
	SecretScope,
	base64Response,
	jsonResponse,
	scopeOf,
	textResponse,
} from "./response-body-secrets.testkit";

// Monaco does not run under jsdom; the editor's text is the assertion.
vi.mock("@/components/shared/CodeEditor", () => ({
	CodeEditor: ({ value }: { value?: string }) => <div data-testid="editor">{value}</div>,
}));

const state: { response: ResponseState | null; request: { id: string | null; bodyMode?: string } } =
	{ response: null, request: { id: "req-1" } };
vi.mock("../../context", () => ({
	// The tabs read the builder's variables (none), the body reads the scope above.
	useRequestBuilderContext: () => ({ ...state, isExecuting: false, getAllVariables: () => ({}) }),
}));

// A tab chosen in one case is remembered per request: start each from the default.
beforeEach(() => useTabSelectionStore.getState().clearAll());
afterEach(cleanup);

function renderPane(shown: ResponseState, scoped = true) {
	state.response = shown;
	const pane = (
		<TooltipProvider>
			<ResponseViewer />
		</TooltipProvider>
	);
	return render(scoped ? <SecretScope>{pane}</SecretScope> : pane);
}

function selectTab(name: RegExp) {
	const trigger = screen.getByRole("tab", { name });
	trigger.focus();
	fireEvent.mouseDown(trigger);
}

const editorText = () => screen.getAllByTestId("editor").map((el) => el.textContent ?? "");

/** The Body tab's editor text, Pretty or after a switch to the Raw mode. */
function bodyTab(shown: ResponseState, mode: "pretty" | "raw" = "pretty", scoped = true): string {
	renderPane(shown, scoped);
	if (mode === "raw") fireEvent.click(screen.getByRole("radio", { name: /raw/i }));
	return editorText().join("\n");
}

/** The Raw tab's exchange, `<` half included. */
function rawTab(shown: ResponseState, scoped = true): string {
	renderPane(shown, scoped);
	selectTab(/^raw$/i);
	return editorText().join("\n");
}

describe("the Body tab's body, with a secret variable in scope", () => {
	it("hides the value in Pretty and keeps the rest of it", () => {
		const text = bodyTab(jsonResponse());

		expect(text).not.toContain(SECRET);
		expect(text).toContain(SECRET_UI_MASK);
		expect(text).toContain('"keep": "yes"');
	});

	it("hides the value in the Raw mode", () => {
		const text = bodyTab(jsonResponse(), "raw");

		expect(text).toBe(`{"echo":"${SECRET_UI_MASK}","keep":"yes"}`);
	});

	it("hides the value of a body that is only in `body`, as a failed send restores one", () => {
		const text = bodyTab(textResponse({ bodyRaw: undefined }));

		expect(text).toBe(`token=${SECRET_UI_MASK};end`);
	});

	it("hides the value in the HTML preview's document", () => {
		const html = `<p>${SECRET}</p>`;
		renderPane(
			textResponse({ headers: { "content-type": "text/html" }, body: html, bodyRaw: html })
		);
		fireEvent.click(screen.getByRole("radio", { name: /preview/i }));

		const frame = screen.getByTitle("HTML preview");
		expect(frame.getAttribute("srcdoc")).toContain(SECRET_UI_MASK);
		expect(frame.getAttribute("srcdoc")).not.toContain(SECRET);
	});

	it("hides the value in a base64 body of a text type, whose text is a decoding of its bytes", () => {
		const text = bodyTab(base64Response(ECHO, "text/plain; charset=utf-8"));

		expect(text).toBe(`token=${SECRET_UI_MASK};end`);
	});

	it("hides the value in the bytes of an image, which is drawn from them", () => {
		const blobs: Blob[] = [];
		vi.spyOn(URL, "createObjectURL").mockImplementation((blob: Blob | MediaSource) => {
			blobs.push(blob as Blob);
			return "blob:test";
		});
		vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});
		renderPane(base64Response(`GIF89a ${SECRET} tail`, "image/gif"));

		return vi.waitFor(async () => {
			expect(blobs).toHaveLength(1);
			expect(await blobs[0].text()).toBe(`GIF89a ${SECRET_UI_MASK} tail`);
		});
	});

	it("hides the value in the MCP result view above the raw reply", () => {
		const reply = JSON.stringify({
			jsonrpc: "2.0",
			id: 1,
			result: { content: [{ type: "text", text: `key is ${SECRET}` }] },
		});
		state.request = { id: "req-1", bodyMode: "mcp" };
		renderPane(jsonResponse(reply, { mcp: {} }));

		const view = screen.getByLabelText("MCP result");
		expect(view).toHaveTextContent(`key is ${SECRET_UI_MASK}`);
		expect(view.textContent).not.toContain(SECRET);
		expect(editorText().join("\n")).not.toContain(SECRET);
	});

	it("hides the value in an event stream's final response, drawn from mcp.response", () => {
		const reply = JSON.stringify({
			jsonrpc: "2.0",
			id: 1,
			result: { content: [{ type: "text", text: `key is ${SECRET}` }] },
		});
		const stream = `event: message\ndata: ${reply}\n\n`;
		state.request = { id: "req-1", bodyMode: "mcp" };
		renderPane(
			textResponse({
				headers: { "content-type": "text/event-stream" },
				body: stream,
				bodyRaw: stream,
				mcp: { response: reply },
			})
		);

		const view = screen.getByLabelText("MCP result");
		expect(view).toHaveTextContent(`key is ${SECRET_UI_MASK}`);
		expect(view.textContent).not.toContain(SECRET);
	});
});

describe("the Raw tab's received half, with a secret variable in scope", () => {
	it("hides the value in the printed body and keeps the status line and the rest", () => {
		const text = rawTab(textResponse());

		expect(text).toContain("< HTTP/1.1 200");
		expect(text).toContain(`token=${SECRET_UI_MASK};end`);
		expect(text).not.toContain(SECRET);
	});

	it("hides the value in a base64 body of a text type", () => {
		const text = rawTab(base64Response(ECHO, "text/plain"));

		expect(text).toContain(`token=${SECRET_UI_MASK};end`);
		expect(text).not.toContain(SECRET);
	});

	it("hides the value in the Pretty copy and the received copy alike", () => {
		const text = rawTab(jsonResponse());

		expect(text).toContain(`{"echo":"${SECRET_UI_MASK}","keep":"yes"}`);
		expect(text).not.toContain(SECRET);
	});
});

describe("a body a cap went through", () => {
	// The first characters of SECRET: what a cut inside the value leaves at the end of the body.
	const PREFIX = SECRET.slice(0, 4);
	const flags: Array<[string, Partial<ResponseState>]> = [
		["capped while reading", { bodyCapped: true }],
		["truncated for storage", { bodyTruncated: true }],
	];

	it.each(flags)(
		"hides a secret's prefix at the end of a body %s, in the Body tab",
		(_l, cut) => {
			const text = bodyTab(
				textResponse({ body: `a=${PREFIX}`, bodyRaw: `a=${PREFIX}`, ...cut })
			);

			expect(text).toBe(`a=${SECRET_UI_MASK}`);
		}
	);

	it.each(flags)("hides a secret's prefix at the end of a body %s, in the Raw tab", (_l, cut) => {
		const text = rawTab(textResponse({ body: `a=${PREFIX}`, bodyRaw: `a=${PREFIX}`, ...cut }));

		expect(text).toContain(`a=${SECRET_UI_MASK}`);
		expect(text).not.toContain(`a=${PREFIX}`);
	});

	it.each(flags)("hides it in the bytes of a base64 body %s", (_l, cut) => {
		const text = bodyTab(base64Response(`a=${PREFIX}`, "text/plain", cut));

		expect(text).toBe(`a=${SECRET_UI_MASK}`);
	});

	it("leaves the same ending alone when no cap went through the body", () => {
		const text = bodyTab(textResponse({ body: `a=${PREFIX}`, bodyRaw: `a=${PREFIX}` }));

		expect(text).toBe(`a=${PREFIX}`);
	});
});

describe("a body past the large-body limit", () => {
	/** A body whose secret starts three characters before the limit, so a slice made first leaves a prefix. */
	const straddling = `${"x".repeat(LARGE_BODY_BYTES - 3)}${SECRET}${"y".repeat(64)}`;

	it("is masked before the Body tab cuts it, so the value leaves no prefix at the cut", () => {
		const text = bodyTab(textResponse({ body: straddling, bodyRaw: straddling }));

		expect(screen.getByText(/Large response/)).toBeInTheDocument();
		expect(text).not.toContain(SECRET.slice(0, 3));
		expect(text.endsWith(SECRET_UI_MASK.slice(0, 1))).toBe(true);
		expect(text.length).toBe(LARGE_BODY_BYTES);
	});

	it("is masked before the Raw tab cuts it", () => {
		const text = rawTab(textResponse({ body: straddling, bodyRaw: straddling }));

		expect(screen.getByText(/Large response/)).toBeInTheDocument();
		expect(text).not.toContain(SECRET.slice(0, 3));
		expect(text).toContain(SECRET_UI_MASK.slice(0, 1));
	});

	it("reads its length from the masked body, so the notice and the limit agree", () => {
		const justUnder = `${"x".repeat(LARGE_BODY_BYTES - SECRET.length)}${SECRET}`;
		// The placeholder is shorter than the value, so a body at the limit as stored is under it as
		// drawn: no notice, and the whole of it shown.
		const text = bodyTab(
			textResponse({ body: `${justUnder}zzzz`, bodyRaw: `${justUnder}zzzz` })
		);

		expect(screen.queryByText(/Large response/)).toBeNull();
		expect(text.endsWith(`${SECRET_UI_MASK}zzzz`)).toBe(true);
	});
});

describe("a body drawn as stored", () => {
	it("keeps a value whose variable is not marked secret", () => {
		const Plain = scopeOf({ apiKey: { value: SECRET }, region: { value: NOT_SECRET } });
		state.response = textResponse();
		render(
			<Plain>
				<TooltipProvider>
					<ResponseViewer />
				</TooltipProvider>
			</Plain>
		);

		expect(editorText().join("\n")).toBe(ECHO);
	});

	it("keeps it in a pane under no scope", () => {
		expect(bodyTab(textResponse(), "pretty", false)).toBe(ECHO);
	});

	it("keeps it in the Raw tab of a pane under no scope", () => {
		expect(rawTab(textResponse(), false)).toContain(ECHO);
	});
});
