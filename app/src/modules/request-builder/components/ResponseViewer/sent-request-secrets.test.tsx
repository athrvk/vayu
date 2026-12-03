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
 * The final response's own header values are masked the same way, by value alone: a `Location`, a
 * `Set-Cookie` and a custom header that hold the value verbatim read `••••` in the Headers tab, the
 * Raw tab's `<` half and the Cookies tab, whichever shape (the lines or the folded map) the pane
 * reads. The response body is masked by the pane too (#4147); `response-body-secrets.test.tsx`
 * holds every case of it, and this file keeps the one that pins the Raw tab's half.
 *
 * A send that never got a response draws its `errorMessage` in `ClientErrorView` (#4154), which a
 * transport error fills with the URL it failed on: the same value is hidden there, as the Console
 * hides it. `ClientErrorView` draws no URL of its own, so none is masked.
 *
 * Each case renders the whole pane, so it fails on a tab left unmasked whatever the component
 * below it does. `ResponseState` keeps the true text (save as example, a baseline and a replay
 * read it), and a variable not marked secret is drawn as sent.
 *
 * Mutation checks (each run, each failed, each restored): hand `RawRequestResponse` the unmasked
 * `rawRequest` in `MaskedSentRequest` and the two Raw cases that hide a value fail; stop
 * spreading the masked headers into the panel and every Headers case that hides a value fails; drop one of the
 * three shapes in `maskSentHeaders` and that shape's case fails; mask by header name there
 * (`applyHeader`) and the typed-credential cases fail; collect every variable's value in
 * `uiSecretMasker`, not only the secret ones, and the unmarked cases fail. Pass no masker to
 * `ResponseCookies` in `MaskedResponseCookies` and every Cookies case that hides a value fails; make
 * `maskRedirectHops` leave the header lines alone and the hop cookie case fails. A stored frame
 * the engine cut (#4060): pass `rawRequestTruncated` on as absent and every cut case fails; make
 * `applyCut` stop at a prefix of two characters and the one-character case fails; compare only the
 * raw spelling and the encoded cases fail; skip the flag test (mask every body's tail) and the
 * uncut cases fail. A failed send's error text (#4154): hand `ClientErrorView` the stored
 * `errorMessage` in `MaskedClientErrorView` and the hiding case fails.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { TooltipProvider } from "@/components/ui";
import { SECRET_UI_MASK } from "@/services/codegen";
import type { HeaderLine, RedirectHop } from "@/types/domain";
import type { RequestBuilderContextValue, ResponseState } from "../../types";
import { RequestBuilderContext } from "../../context/RequestBuilderContext";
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
	// The body's masker reads the real context, the tabs below the mocked hook; both see `state`.
	const builder = {
		getAllVariables: () => state.variables,
	} as unknown as RequestBuilderContextValue;
	return render(
		<RequestBuilderContext.Provider value={builder}>
			<TooltipProvider>
				<ResponseViewer />
			</TooltipProvider>
		</RequestBuilderContext.Provider>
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

	it("hides a value the response body echoes and keeps the true text in ResponseState", () => {
		const shown = response({ body: `echoed ${SECRET}`, bodyRaw: `echoed ${SECRET}` });
		const text = openRawTab(shown);

		expect(text).toContain("< HTTP/1.1 200");
		expect(text).toContain(`echoed ${SECRET_UI_MASK}`);
		expect(text).not.toContain(`echoed ${SECRET}`);
		expect(shown.bodyRaw).toBe(`echoed ${SECRET}`);
		expect(shown.body).toBe(`echoed ${SECRET}`);
	});

	it("masks the request of a send that got no response, too", () => {
		const text = openRawTab(response({ status: 0, statusText: "" }));

		expect(text).not.toContain(SECRET);
		expect(text).toContain(`X-Tenant-Key: ${SECRET_UI_MASK}`);
	});
});

/**
 * A stored frame whose body half ends where the engine's cap cut it (#4060): the request line and
 * headers are whole, `bodyText` is what survived. A secret the cut went through leaves only a
 * prefix of itself, which no whole-value match finds.
 */
function storedFrame(bodyText: string, overrides: Partial<ResponseState> = {}): ResponseState {
	const head = ["POST /v1/items HTTP/1.1", "Host: api.example.com", "", ""].join("\n");
	return response({ rawRequest: head + bodyText, ...overrides });
}

/** The last line of the Raw tab's request half, the one the cut ends. */
const lastRequestLine = (shown: ResponseState) =>
	openRawTab(shown)
		.split("\n")
		.filter((line) => line.startsWith("> "))
		.pop();

describe("the Raw tab's stored frame the engine cut", () => {
	// A prefix of each spelling of SECRET: its first character, mid-value, and one short of whole.
	const cuts: Array<[string, string]> = [
		["its first character", "t"],
		["mid-value", "tok e"],
		["one character short of whole", "tok en&"],
		["the start of a percent-escape", "tok%"],
		["a partial percent-escape", "tok%2"],
		["its percent-encoded spelling, one character short", "tok%20en%26"],
	];

	it.each(cuts)("masks a secret cut at %s", (_name, prefix) => {
		const shown = storedFrame(`{"token":"${prefix}`, { rawRequestTruncated: true });

		expect(lastRequestLine(shown)).toBe(`> {"token":"${SECRET_UI_MASK}`);
		expect(shown.rawRequest).toContain(`"${prefix}`);
	});

	it("masks a whole secret and then the prefix of a second one that the cut ended", () => {
		const text = `{"a":"${SECRET}","b":"tok e`;
		const shown = storedFrame(text, { rawRequestTruncated: true });

		expect(lastRequestLine(shown)).toBe(`> {"a":"${SECRET_UI_MASK}","b":"${SECRET_UI_MASK}`);
	});

	it("leaves a cut that ends in ordinary text as stored", () => {
		const text = '{"region":"eu-1","note":"plain te';
		const shown = storedFrame(text, { rawRequestTruncated: true });

		expect(lastRequestLine(shown)).toBe(`> ${text}`);
	});

	it("masks only the tail's prefix: text before it that equals the secret's start stays", () => {
		const shown = storedFrame('{"note":"tx","k":"tok', { rawRequestTruncated: true });

		expect(lastRequestLine(shown)).toBe(`> {"note":"tx","k":"${SECRET_UI_MASK}`);
	});

	it("leaves an uncut frame alone, though it ends in the secret's first character", () => {
		const text = '{"note":"hot';
		const shown = storedFrame(text);

		expect(shown.rawRequestTruncated).toBeUndefined();
		expect(lastRequestLine(shown)).toBe(`> ${text}`);
	});

	it("masks that same trailing character when the frame is marked cut", () => {
		const shown = storedFrame('{"note":"hot', { rawRequestTruncated: true });

		expect(lastRequestLine(shown)).toBe(`> {"note":"ho${SECRET_UI_MASK}`);
	});

	it("masks nothing at the tail when no variable is secret", () => {
		state.variables = { token: { value: SECRET } };
		const text = '{"note":"hot';

		expect(lastRequestLine(storedFrame(text, { rawRequestTruncated: true }))).toBe(`> ${text}`);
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

/**
 * A final response whose `Location`, `Set-Cookie` and a custom header hold the secret verbatim, as
 * the lines arrived and as the folded map the engine also sends. `X-Region` holds no secret.
 */
describe("the final response's headers", () => {
	const lines: HeaderLine[] = [
		{ name: "Location", value: `https://api.example.com/cb?t=${ENCODED}` },
		{ name: "Set-Cookie", value: `sid=${SECRET}; Path=/` },
		{ name: "X-Echo", value: `got ${SECRET}` },
		{ name: "X-Region", value: "eu-1" },
	];
	const folded = Object.fromEntries(lines.map(({ name, value }) => [name.toLowerCase(), value]));
	const MASK = SECRET_UI_MASK;
	const maskedRows = [
		["Location", `https://api.example.com/cb?t=${MASK}`],
		["Set-Cookie", `sid=${MASK}; Path=/`],
		["X-Echo", `got ${MASK}`],
		["X-Region", "eu-1"],
	];
	const shapes: Array<[string, Partial<ResponseState>]> = [
		["the lines as received", { headers: folded, headerLines: lines }],
		["the folded map alone", { headers: folded }],
	];

	/** The Headers tab's response rows; the request carries no header, so its table is not drawn. */
	function responseHeaderRows(shown: ResponseState): string[][] {
		const { container } = renderViewer(shown);
		selectTab(/headers/i);
		return Array.from(container.querySelectorAll("tbody tr")).map((tr) =>
			Array.from(tr.querySelectorAll("td")).map((td) => td.textContent ?? "")
		);
	}

	function cookieRows(shown: ResponseState): { text: string; rows: string[][] } {
		const { container } = renderViewer(shown);
		selectTab(/cookies/i);
		const rows = Array.from(container.querySelectorAll("tbody tr")).map((tr) =>
			Array.from(tr.querySelectorAll("td")).map((td) => td.textContent ?? "")
		);
		return { text: container.textContent ?? "", rows };
	}

	describe.each(shapes)("read from %s", (_name, shape) => {
		it("hides a secret variable in the Headers tab's response list", () => {
			const rows = responseHeaderRows(response(shape));

			expect(rows.map(([name, value]) => [name.toLowerCase(), value])).toEqual(
				// The folded map is keyed lower-case, and the lines keep the server's spelling.
				maskedRows.map(([name, value]) => [name.toLowerCase(), value])
			);
		});

		it("hides it in the Raw tab's received half and leaves the other header as received", () => {
			const text = openRawTab(response(shape));
			// The folded map is keyed lower-case and the lines keep the server's spelling.
			const received = text
				.split("\n")
				.filter((line) => line.startsWith("< "))
				.map((line) => line.toLowerCase());

			expect(text).not.toContain(SECRET);
			expect(text).not.toContain(ENCODED);
			expect(received).toContain(`< location: https://api.example.com/cb?t=${MASK}`);
			expect(received).toContain(`< set-cookie: sid=${MASK}; path=/`);
			expect(received).toContain(`< x-echo: got ${MASK}`);
			expect(received).toContain("< x-region: eu-1");
		});

		it("hides it in the Cookies tab's final cookie", () => {
			const { text, rows } = cookieRows(response(shape));

			expect(rows).toEqual([["sid", MASK, "Path=/"]]);
			expect(text).not.toContain(SECRET);
		});

		it("draws every header as received when the variable is not secret", () => {
			state.variables = { token: { value: SECRET }, region: { value: "eu-1" } };
			const shown = response(shape);

			expect(responseHeaderRows(shown).map(([, value]) => value)).toEqual(
				lines.map(({ value }) => value)
			);
			cleanup();
			expect(cookieRows(shown).rows).toEqual([["sid", SECRET, "Path=/"]]);
			cleanup();
			expect(openRawTab(shown)).toContain(`sid=${SECRET}; Path=/`);
		});
	});

	it("keeps the true headers in ResponseState", () => {
		const shown = response({ headers: folded, headerLines: lines });
		responseHeaderRows(shown);

		expect(shown.headers["x-echo"]).toBe(`got ${SECRET}`);
		expect(shown.headerLines?.[1].value).toBe(`sid=${SECRET}; Path=/`);
	});
});

describe("a failed send's error text (#4154)", () => {
	const quoted = (value: string) => `Could not resolve host: api.example.com/v1/${value}/items`;

	/** The message paragraph of the Body tab's `ClientErrorView`, as drawn. */
	function errorMessageOf(shown: ResponseState): string {
		renderViewer(shown);
		selectTab(/body/i);
		return screen.getByText(/Could not resolve host/).textContent ?? "";
	}

	function failed(overrides: Partial<ResponseState> = {}) {
		return response({
			status: 0,
			statusText: "",
			body: "",
			bodyRaw: "",
			errorCode: "DNS_ERROR",
			errorMessage: quoted(SECRET),
			...overrides,
		});
	}

	it("hides a secret variable's value in the message", () => {
		const shown = errorMessageOf(failed());

		expect(shown).not.toContain(SECRET);
		expect(shown).toContain(quoted(SECRET_UI_MASK));
	});

	it("keeps the true message in ResponseState", () => {
		const shown = failed();
		errorMessageOf(shown);

		expect(shown.errorMessage).toBe(quoted(SECRET));
	});

	it("draws the message as stored when the variable is not secret", () => {
		state.variables = { token: { value: SECRET }, region: { value: "eu-1" } };
		const shown = errorMessageOf(failed());

		expect(shown).toBe(quoted(SECRET));
	});

	it("draws the message as stored when no variable is in scope", () => {
		state.variables = {};
		expect(errorMessageOf(failed())).toBe(quoted(SECRET));
	});

	it("leaves a non-secret variable's value in the message", () => {
		expect(errorMessageOf(failed({ errorMessage: quoted("eu-1") }))).toBe(quoted("eu-1"));
	});
});
