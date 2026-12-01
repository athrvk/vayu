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
 * The Response pane hides a secret variable's value where it draws the request as sent (#4016):
 * the Raw tab's `>` half (request line, headers, body) and the Headers tab's request list, in each
 * of the three shapes that list reads. The Params SENDS line and the Body Resolved view hide the
 * same value; the pane that shows the request after the send must agree with them.
 *
 * Each case renders the whole pane, so it fails on a tab left unmasked whatever the component
 * below it does. `ResponseState` keeps the true text (save as example, a baseline and a replay
 * read it), the server's own text is not masked, and a variable not marked secret is drawn as sent.
 *
 * Mutation checks (each run, each failed, each restored): hand `RawRequestResponse` the unmasked
 * `rawRequest` in `MaskedSentRequest` and the two Raw cases that hide a value fail; stop
 * spreading the masked headers into the panel and every Headers case that hides a value fails; drop one of the
 * three shapes in `maskSentHeaders` and that shape's case fails; mask by header name there
 * (`applyHeader`) and the typed-credential cases fail; collect every variable's value in
 * `uiSecretMasker`, not only the secret ones, and the unmarked cases fail. Pass no masker to
 * `ResponseCookies` in `MaskedResponseCookies` and every Cookies case that hides a value fails; make
 * `maskRedirectHops` leave the header lines alone and the hop cookie case fails.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { TooltipProvider } from "@/components/ui";
import { SECRET_UI_MASK } from "@/services/codegen";
import type { RedirectHop } from "@/types/domain";
import type { ResponseState } from "../../types";
import ResponseViewer from "./index";

// Monaco does not run under jsdom; the Raw tab's text is the assertion.
vi.mock("@/components/ui", async (importOriginal) => ({
	...(await importOriginal<typeof import("@/components/ui")>()),
	CodeEditor: ({ value }: { value?: string }) => <div data-testid="editor">{value}</div>,
}));

const SECRET = "tok en&1";
const ENCODED = "tok%20en%261";

type Variables = Record<string, { value: string; secret?: boolean }>;

const state: {
	response: ResponseState | null;
	isExecuting: boolean;
	request: { id: string | null };
	variables: Variables;
} = { response: null, isExecuting: false, request: { id: "req-1" }, variables: {} };
vi.mock("../../context", () => ({
	useRequestBuilderContext: () => ({ ...state, getAllVariables: () => state.variables }),
}));

beforeEach(() => {
	state.variables = {
		token: { value: SECRET, secret: true },
		region: { value: "eu-1" },
	};
});

afterEach(cleanup);

const RAW_REQUEST = [
	`POST /v1/${ENCODED}/items?key=${ENCODED}&r=eu-1 HTTP/1.1`,
	"Host: api.example.com",
	`X-Tenant-Key: ${SECRET}`,
	"X-Region: eu-1",
	"",
	`{"token":"${SECRET}","region":"eu-1"}`,
].join("\n");

function response(overrides: Partial<ResponseState> = {}): ResponseState {
	return {
		status: 200,
		statusText: "OK",
		headers: { server: "nginx" },
		body: "ok",
		bodyRaw: "ok",
		rawRequest: RAW_REQUEST,
		size: 0,
		time: 1,
		...overrides,
	};
}

function renderViewer(shown: ResponseState) {
	state.response = shown;
	return render(
		<TooltipProvider>
			<ResponseViewer />
		</TooltipProvider>
	);
}

function selectTab(name: RegExp) {
	const trigger = screen.getByRole("tab", { name });
	trigger.focus();
	fireEvent.mouseDown(trigger);
}

function openRawTab(shown: ResponseState): string {
	renderViewer(shown);
	selectTab(/raw/i);
	return screen.getByTestId("editor").textContent ?? "";
}

function requestHeaderRows(shown: ResponseState): string[][] {
	const { container } = renderViewer(shown);
	selectTab(/headers/i);
	fireEvent.click(screen.getByRole("button", { name: /request headers/i }));
	// The request table is the first; the response's is its own section below.
	const table = container.querySelector("table");
	return Array.from(table?.querySelectorAll("tbody tr") ?? []).map((tr) =>
		Array.from(tr.querySelectorAll("td")).map((td) => td.textContent ?? "")
	);
}

describe("the Raw tab's sent request", () => {
	it("hides a secret variable in the URL, a header and the body, encoded or not", () => {
		const text = openRawTab(response());

		expect(text).not.toContain(SECRET);
		expect(text).not.toContain(ENCODED);
		expect(text).toContain(`/v1/${SECRET_UI_MASK}/items?key=${SECRET_UI_MASK}&r=eu-1`);
		expect(text).toContain(`X-Tenant-Key: ${SECRET_UI_MASK}`);
		expect(text).toContain(`{"token":"${SECRET_UI_MASK}","region":"eu-1"}`);
	});

	it("leaves a variable that is not marked secret as sent", () => {
		state.variables = { token: { value: SECRET }, region: { value: "eu-1" } };
		const text = openRawTab(response());

		expect(text).toContain(`X-Tenant-Key: ${SECRET}`);
		expect(text).toContain(`/v1/${ENCODED}/items`);
		expect(text).not.toContain(SECRET_UI_MASK);
	});

	it("leaves the server's text alone and keeps the true text in ResponseState", () => {
		const shown = response({ body: `echoed ${SECRET}`, bodyRaw: `echoed ${SECRET}` });
		const text = openRawTab(shown);

		expect(text).toContain("< HTTP/1.1 200");
		expect(text).toContain(`echoed ${SECRET}`);
		expect(shown.rawRequest).toBe(RAW_REQUEST);
	});

	it("masks the request of a send that got no response, too", () => {
		const text = openRawTab(response({ status: 0, statusText: "" }));

		expect(text).not.toContain(SECRET);
		expect(text).toContain(`X-Tenant-Key: ${SECRET_UI_MASK}`);
	});
});

describe("the Headers tab's request list", () => {
	const shapes: Array<[string, Partial<ResponseState>]> = [
		["the wire lines", { wireRequestHeaders: [["X-Tenant-Key", SECRET]] }],
		[
			"the request's own lines",
			{ requestHeaderLines: [{ name: "X-Tenant-Key", value: SECRET }] },
		],
		["the folded sent record", { requestHeaders: { "X-Tenant-Key": SECRET } }],
	];

	it.each(shapes)("hides a secret variable in %s", (_name, shape) => {
		expect(requestHeaderRows(response(shape))).toEqual([["X-Tenant-Key", SECRET_UI_MASK]]);
	});

	it.each(shapes)("lists a variable that is not marked secret as sent in %s", (_name, shape) => {
		state.variables = { token: { value: SECRET } };
		expect(requestHeaderRows(response(shape))).toEqual([["X-Tenant-Key", SECRET]]);
	});

	const typedLines: Array<[string, string]> = [
		["Authorization", "Bearer abc"],
		["X-Tenant-Key", SECRET],
	];
	const typedShapes: Array<[string, Partial<ResponseState>]> = [
		["the wire lines", { wireRequestHeaders: typedLines }],
		[
			"the request's own lines",
			{ requestHeaderLines: typedLines.map(([name, value]) => ({ name, value })) },
		],
		["the folded sent record", { requestHeaders: Object.fromEntries(typedLines) }],
	];

	it.each(typedShapes)(
		"draws a typed credential header as sent, beside a masked secret value, in %s",
		(_name, shape) => {
			expect(requestHeaderRows(response(shape))).toEqual([
				["Authorization", "Bearer abc"],
				["X-Tenant-Key", SECRET_UI_MASK],
			]);
		}
	);

	it("hides the value inside a longer header value and keeps ResponseState whole", () => {
		const shown = response({
			wireRequestHeaders: [
				["X-Auth", `Bearer ${SECRET}.x`],
				["X-Region", "eu-1"],
			],
		});

		expect(requestHeaderRows(shown)).toEqual([
			["X-Auth", `Bearer ${SECRET_UI_MASK}.x`],
			["X-Region", "eu-1"],
		]);
		expect(shown.wireRequestHeaders?.[0]).toEqual(["X-Auth", `Bearer ${SECRET}.x`]);
	});
});

describe("the Cookies tab's redirect hops", () => {
	const hopUrl = `https://api.example.com/${SECRET}/start?tenant=${ENCODED}&page=1`;
	const hop = (): RedirectHop => ({
		status: 302,
		statusText: "Found",
		url: hopUrl,
		headerLines: [
			{ name: "Location", value: `https://api.example.com/next?tenant=${ENCODED}` },
			{ name: "Set-Cookie", value: `sid=${SECRET}; Path=/` },
		],
	});
	const labelOf = (shown: ResponseState) => {
		const { container } = renderViewer(shown);
		selectTab(/cookies/i);
		return {
			text: container.textContent ?? "",
			heading: container.querySelector("section p.font-mono")?.textContent,
		};
	};

	it("hides a secret variable in a hop's URL, its Location and its cookie", () => {
		const { text, heading } = labelOf(response({ redirects: [hop()] }));

		expect(heading).toBe(
			`302 Found from https://api.example.com/${SECRET_UI_MASK}/start?tenant=${SECRET_UI_MASK}&page=1, to https://api.example.com/next?tenant=${SECRET_UI_MASK}`
		);
		expect(text).not.toContain(SECRET);
		expect(text).not.toContain(ENCODED);
	});

	it("draws a variable that is not marked secret as received", () => {
		state.variables = { token: { value: SECRET } };
		const { text, heading } = labelOf(response({ redirects: [hop()] }));

		expect(heading).toContain(`from ${hopUrl}`);
		expect(heading).toContain(`to https://api.example.com/next?tenant=${ENCODED}`);
		expect(text).not.toContain(SECRET_UI_MASK);
	});

	it("keeps the true hop in ResponseState", () => {
		const shown = response({ redirects: [hop()] });
		labelOf(shown);

		expect(shown.redirects?.[0].url).toBe(hopUrl);
	});
});
