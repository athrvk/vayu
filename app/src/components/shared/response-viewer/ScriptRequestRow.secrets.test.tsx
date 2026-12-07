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
 * A script request row hides a secret variable's value in the request it draws (#4057): the URL in
 * the summary line and again in the expansion, a header value in both shapes the expansion reads
 * (the sent lines and the folded map), and the body. The engine masks the record by header name
 * only, so a variable spliced into the text is still there. The row holds no provider; the host
 * hands it the masker. The response half's header values, the final response's and each hop's, are
 * masked by value too (#4016); the response body is `ScriptRequestRow.response-body.test.tsx`. A variable not marked secret is drawn as
 * sent, and a row given no masker draws the record as stored.
 *
 * Mutation checks (each run, each failed, each restored): draw `record.request.url` unmasked in the
 * summary row and the summary case fails; draw the unmasked URL in the expansion and the expansion
 * and folded-map cases fail; read `request.sentHeaderLines` unmasked and the expansion case fails;
 * read the unmasked `request.sentHeaders` and the folded-map case fails; hand `BodyBand` the
 * unmasked `request.body` and both of those cases fail; collect every variable's value in
 * `uiSecretMasker` and the not-marked case fails. Hand `RedirectHops` the unmasked
 * `response.redirects` and the hop cases that hide a value fail. Hand the response's `Response
 * headers` viewer the unmasked `headers` and the summary-free cases (every `expectNoCopyOutsideTheBody`)
 * and the final-response header case fail; hand it the unmasked `headerLines` and the lines case
 * fails; hand the response `BodyBand` the unmasked `headers` and the content-type case fails. For a body the engine cut (#4060):
 * mask `request.body` with `apply` whatever `request.bodyTruncated` says and the cut cases fail;
 * mask every body's tail and the whole-body case fails.
 *
 * The call's error text names the host a transport failure could not reach, which a script may have
 * built from a secret (#4170): build `error` unmasked in `ScriptRequestRow` and both error cases
 * fail.
 */

import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { TooltipProvider } from "@/components/ui";
import { SECRET_UI_MASK } from "@/services/codegen";
import { uiSecretMasker } from "@/modules/request-builder/utils/secret-display";
import type { RedirectHop } from "@/types/domain";
import { ScriptRequestRow } from "./ScriptRequestRow";
import {
	NOT_SECRET,
	SECRET,
	SECRET_VARIABLES,
	occurrences,
	secretRecord,
	type TestVariables,
} from "./script-request-secrets.testkit";

// Monaco does not run under jsdom; the body's text is the assertion.
vi.mock("@/components/shared/CodeEditor", () => ({
	CodeEditor: ({ value }: { value: string }) => <div data-testid="code-editor">{value}</div>,
}));

function renderRow(record = secretRecord(), variables: TestVariables | null = SECRET_VARIABLES) {
	const masker = variables ? uiSecretMasker(variables) : undefined;
	return render(
		<TooltipProvider>
			<ScriptRequestRow record={record} masker={masker} />
		</TooltipProvider>
	);
}

const summary = () => screen.getByRole("button", { name: /POST/ });
const open = () => fireEvent.click(summary());
/** A header row's text, name and value, from the compact list. */
const headerRow = (name: string) => screen.getByText(`${name}:`).parentElement?.textContent;
const bodies = () => screen.getAllByTestId("code-editor").map((el) => el.textContent);

/**
 * No copy anywhere, the server's header echo included: only a response body could keep the value,
 * and the fixture's body is `ok`.
 */
function expectNoCopyOutsideTheBody(container: HTMLElement) {
	expect(occurrences(container.textContent ?? "", SECRET)).toBe(0);
	expect(headerRow("x-echo")).toBe(`x-echo:${SECRET_UI_MASK}`);
}

describe("a script request row's request half", () => {
	it("hides a secret variable in the summary line's URL", () => {
		renderRow();

		expect(summary().textContent).not.toContain(SECRET);
		expect(summary().textContent).toContain(
			`https://h.example.test/${SECRET_UI_MASK}/x?r=${NOT_SECRET}`
		);
	});

	it("hides it in the expansion's URL, header values and body", () => {
		const { container } = renderRow();
		open();

		// The summary line's copy and the expansion's own.
		expect(
			screen.getAllByText(`https://h.example.test/${SECRET_UI_MASK}/x?r=${NOT_SECRET}`)
		).toHaveLength(2);
		expect(headerRow("X-Key")).toBe(`X-Key:${SECRET_UI_MASK}`);
		// The body viewer pretty-prints JSON; the parsed value is what it was handed.
		expect(JSON.parse(bodies()[0] ?? "")).toEqual({ key: SECRET_UI_MASK, region: NOT_SECRET });
		expectNoCopyOutsideTheBody(container);
	});

	it("hides it in the folded header map when the engine sent no lines", () => {
		const { container } = renderRow(secretRecord({ sentHeaderLines: undefined }));
		open();

		expect(headerRow("X-Key")).toBe(`X-Key:${SECRET_UI_MASK}`);
		expect(headerRow("X-Region")).toBe(`X-Region:${NOT_SECRET}`);
		expectNoCopyOutsideTheBody(container);
	});

	it("draws a variable that is not marked secret as sent", () => {
		const { container } = renderRow(secretRecord(), {
			apiKey: { value: SECRET },
			region: { value: NOT_SECRET },
		});
		open();

		expect(container.textContent).not.toContain(SECRET_UI_MASK);
		expect(summary().textContent).toContain(SECRET);
		expect(bodies()[0]).toContain(SECRET);
	});

	it("draws the record as stored when the host gives it no masker", () => {
		const { container } = renderRow(secretRecord(), null);
		open();

		expect(container.textContent).not.toContain(SECRET_UI_MASK);
		expect(summary().textContent).toContain(SECRET);
	});
});

describe("a script request row's body the engine cut (#4060)", () => {
	const cutBody = (text: string, bodyTruncated?: boolean) =>
		secretRecord({ body: text, ...(bodyTruncated && { bodyTruncated, bodyBytes: 4096 }) });

	it.each([
		["its first character", "s"],
		["mid-value", "s3cr3t-k"],
		["one character short of whole", SECRET.slice(0, -1)],
	])("hides a secret cut at %s", (_name, prefix) => {
		renderRow(cutBody(`client_secret=${prefix}`, true));
		open();

		expect(bodies()[0]).toBe(`client_secret=${SECRET_UI_MASK}`);
	});

	it("draws a cut that ends in ordinary text as stored", () => {
		renderRow(cutBody(`client_secret=${SECRET}&region=eu`, true));
		open();

		expect(bodies()[0]).toBe(`client_secret=${SECRET_UI_MASK}&region=eu`);
	});

	it("draws a whole body's last character as stored, though it starts the secret", () => {
		renderRow(cutBody("note=hos"));
		open();

		expect(bodies()[0]).toBe("note=hos");
	});

	it("masks that last character when the engine cut the body", () => {
		renderRow(cutBody("note=hos", true));
		open();

		expect(bodies()[0]).toBe(`note=ho${SECRET_UI_MASK}`);
	});
});

describe("a script request row's redirect hops", () => {
	const hop: RedirectHop = {
		status: 302,
		statusText: "Found",
		url: `https://h.example.test/${SECRET}/start?tenant=${SECRET}&r=${NOT_SECRET}`,
		headerLines: [
			{ name: "Location", value: `https://h.example.test/next?tenant=${SECRET}` },
			{ name: "X-Hop-Region", value: NOT_SECRET },
		],
	};
	const withHop = () => {
		const record = secretRecord();
		return { ...record, response: { ...record.response!, redirects: [hop] } };
	};

	it("hides a secret variable in a hop's URL and header values", () => {
		const { container } = renderRow(withHop());
		open();

		expect(
			screen.getByText(
				`https://h.example.test/${SECRET_UI_MASK}/start?tenant=${SECRET_UI_MASK}&r=${NOT_SECRET}`
			)
		).toBeTruthy();
		expect(headerRow("Location")).toBe(
			`Location:https://h.example.test/next?tenant=${SECRET_UI_MASK}`
		);
		expect(headerRow("X-Hop-Region")).toBe(`X-Hop-Region:${NOT_SECRET}`);
		expectNoCopyOutsideTheBody(container);
	});

	it("draws a hop as received when the variable is not secret", () => {
		const unmarked = { apiKey: { value: SECRET }, region: { value: NOT_SECRET } };
		renderRow(withHop(), unmarked);
		open();

		expect(screen.getByText(hop.url!)).toBeTruthy();
		expect(headerRow("Location")).toContain(SECRET);
	});
});

describe("a script request row's final response headers (#4016)", () => {
	const lines = [
		{ name: "Location", value: `https://h.example.test/cb?k=${SECRET}` },
		{ name: "Set-Cookie", value: `sid=${SECRET}; Path=/` },
		{ name: "X-Echo", value: SECRET },
		{ name: "X-Served-By", value: NOT_SECRET },
	];
	const withResponseHeaders = (headerLines?: typeof lines) => {
		const record = secretRecord();
		const headers = Object.fromEntries(lines.map(({ name, value }) => [name, value]));
		return {
			...record,
			response: { ...record.response!, headers, ...(headerLines && { headerLines }) },
		};
	};
	const expectMasked = () => {
		expect(headerRow("Location")).toBe(
			`Location:https://h.example.test/cb?k=${SECRET_UI_MASK}`
		);
		expect(headerRow("Set-Cookie")).toBe(`Set-Cookie:sid=${SECRET_UI_MASK}; Path=/`);
		expect(headerRow("X-Echo")).toBe(`X-Echo:${SECRET_UI_MASK}`);
		expect(headerRow("X-Served-By")).toBe(`X-Served-By:${NOT_SECRET}`);
	};

	it("hides a secret variable in the lines as received", () => {
		const { container } = renderRow(withResponseHeaders(lines));
		open();

		expectMasked();
		expect(occurrences(container.textContent ?? "", SECRET)).toBe(0);
	});

	it("hides it in the folded map when the engine sent no lines", () => {
		const { container } = renderRow(withResponseHeaders());
		open();

		expectMasked();
		expect(occurrences(container.textContent ?? "", SECRET)).toBe(0);
	});

	it("draws the headers as received when the variable is not secret", () => {
		const unmarked = { apiKey: { value: SECRET }, region: { value: NOT_SECRET } };
		renderRow(withResponseHeaders(lines), unmarked);
		open();

		expect(headerRow("Location")).toBe(`Location:https://h.example.test/cb?k=${SECRET}`);
		expect(headerRow("Set-Cookie")).toBe(`Set-Cookie:sid=${SECRET}; Path=/`);
	});

	it("keeps the true headers in the record", () => {
		const record = withResponseHeaders(lines);
		renderRow(record);
		open();

		expect(record.response.headers["X-Echo"]).toBe(SECRET);
		expect(record.response.headerLines?.[1].value).toBe(`sid=${SECRET}; Path=/`);
	});
});

describe("a script request row's error text", () => {
	const UNRESOLVED = (host: string) => `Could not resolve host: ${host}.example.test`;

	/** A failed call: no response, and the URL carries no copy, so only the error can show one. */
	function failedRecord(errorType?: string) {
		const record = secretRecord({ url: "https://h.example.test/x" });
		return {
			...record,
			status: 0,
			statusText: "",
			response: undefined,
			...(errorType && { error_type: errorType }),
			error_message: UNRESOLVED(SECRET),
		};
	}

	it("masks the message in the summary row and the expansion when there is no code", () => {
		const { container } = renderRow(failedRecord());

		expect(summary().textContent).toContain(UNRESOLVED(SECRET_UI_MASK));
		open();
		expect(screen.getAllByText(UNRESOLVED(SECRET_UI_MASK))).toHaveLength(2);
		expect(occurrences(container.textContent ?? "", SECRET)).toBe(0);
	});

	it("shows the code in the summary row and masks the message in the expansion", () => {
		const { container } = renderRow(failedRecord("DNS_ERROR"));

		expect(summary().textContent).toContain("DNS_ERROR");
		open();
		expect(screen.getByText(`DNS_ERROR: ${UNRESOLVED(SECRET_UI_MASK)}`)).toBeTruthy();
		expect(occurrences(container.textContent ?? "", SECRET)).toBe(0);
	});

	it("draws the message as stored for a variable not marked secret", () => {
		renderRow(failedRecord("DNS_ERROR"), { apiKey: { value: SECRET } });
		open();
		expect(screen.getByText(`DNS_ERROR: ${UNRESOLVED(SECRET)}`)).toBeTruthy();
	});

	it("draws the message as stored with no masker", () => {
		renderRow(failedRecord("DNS_ERROR"), null);
		open();
		expect(screen.getByText(`DNS_ERROR: ${UNRESOLVED(SECRET)}`)).toBeTruthy();
	});
});
