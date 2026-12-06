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
 * A script request row hides a secret variable's value in the response body it draws (#4147), as
 * it does in the request half and the response headers: a server that echoes a token has disclosed
 * it. A base64 body is masked by its bytes, a body a cap went through (`bodyCapped || bodyTruncated`) at its tail too, a
 * prefix of the secret included, and an uncut body is not. A variable not marked secret, and a row
 * given no masker, draw the body as stored. The body is masked once per record, so an image
 * preview's bytes keep their identity across a re-render.
 *
 * Mutation checks (each run, each failed, each restored): hand `BodyBand` `response.body` and
 * `response.bodyRaw` and the text cases fail; hand it `response.rawBytes` and the base64 and image
 * cases fail; pass `response.bodyCapped || response.bodyTruncated` as absent and the cut cases fail,
 * `response.bodyTruncated` alone and the capped case fails, as always true and the uncut case fails; compute `responseBody` outside its memo and the mask-once case fails;
 * collect every variable's value in `uiSecretMasker` and the not-marked case fails.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { TooltipProvider } from "@/components/ui";
import { SECRET_UI_MASK } from "@/services/codegen";
import * as secretDisplay from "@/modules/request-builder/utils/secret-display";
import { uiSecretMasker } from "@/modules/request-builder/utils/secret-display";
import type { ScriptRequestRecord } from "@/types/domain";
import { ScriptRequestRow } from "./ScriptRequestRow";
import {
	NOT_SECRET,
	SECRET,
	SECRET_VARIABLES,
	secretRecord,
	type TestVariables,
} from "./script-request-secrets.testkit";

// Monaco does not run under jsdom; the body's text is the assertion.
vi.mock("@/components/shared/CodeEditor", () => ({
	CodeEditor: ({ value }: { value: string }) => <div data-testid="code-editor">{value}</div>,
}));

vi.mock("@/modules/request-builder/utils/secret-display", async (importOriginal) => {
	const actual =
		await importOriginal<typeof import("@/modules/request-builder/utils/secret-display")>();
	return { ...actual, maskResponseBodyFields: vi.fn(actual.maskResponseBodyFields) };
});
const maskCalls = vi.mocked(secretDisplay.maskResponseBodyFields);

const base64Of = (text: string) => btoa(text);

function recordWith(response: NonNullable<ScriptRequestRecord["response"]>) {
	return { ...secretRecord(), response };
}

function renderRow(
	record: ScriptRequestRecord,
	variables: TestVariables | null = SECRET_VARIABLES
) {
	const masker = variables ? uiSecretMasker(variables) : undefined;
	const ui = (m = masker, r = record) => (
		<TooltipProvider>
			<ScriptRequestRow record={r} masker={m} />
		</TooltipProvider>
	);
	const view = render(ui());
	fireEvent.click(screen.getByRole("button", { name: /POST/ }));
	return { ...view, rerenderRow: () => view.rerender(ui()) };
}

/** The response body's editor: the last one, after the request body's. */
const responseBody = () => screen.getAllByTestId("code-editor").pop()?.textContent;

beforeEach(() => {
	maskCalls.mockClear();
});

describe("a script request row's response body, with a secret variable in scope", () => {
	it("hides the value and keeps the rest of the body", () => {
		renderRow(
			recordWith({ headers: {}, body: `token=${SECRET};region=${NOT_SECRET}`, bodyBytes: 40 })
		);

		expect(responseBody()).toBe(`token=${SECRET_UI_MASK};region=${NOT_SECRET}`);
	});

	it("hides it in a JSON body the viewer pretty-prints", () => {
		renderRow(
			recordWith({
				headers: { "content-type": "application/json" },
				body: JSON.stringify({ echo: SECRET, keep: NOT_SECRET }),
				bodyBytes: 40,
			})
		);

		expect(JSON.parse(responseBody() ?? "")).toEqual({
			echo: SECRET_UI_MASK,
			keep: NOT_SECRET,
		});
	});

	it("hides it in a base64 body of a text type, whose text is a decoding of its bytes", () => {
		renderRow(
			recordWith({
				headers: { "content-type": "text/plain" },
				body: base64Of(`k=${SECRET}`),
				bodyEncoding: "base64",
				bodyBytes: 20,
			})
		);

		expect(responseBody()).toBe(`k=${SECRET_UI_MASK}`);
	});

	it("hides it in the bytes of an image, which is drawn from them", async () => {
		const blobs: Blob[] = [];
		vi.spyOn(URL, "createObjectURL").mockImplementation((blob: Blob | MediaSource) => {
			blobs.push(blob as Blob);
			return "blob:test";
		});
		vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});
		renderRow(
			recordWith({
				headers: { "content-type": "image/gif" },
				body: base64Of(`GIF89a ${SECRET} tail`),
				bodyEncoding: "base64",
				bodyBytes: 30,
			})
		);

		await waitFor(() => expect(blobs).toHaveLength(1));
		expect(await blobs[0].text()).toBe(`GIF89a ${SECRET_UI_MASK} tail`);
	});
});

describe("a script request row's response body storage cut", () => {
	const PREFIX = SECRET.slice(0, 4);

	it.each([
		["storage truncated", { bodyTruncated: true }],
		["the engine capped", { bodyCapped: true }],
	])("hides a secret's prefix at the end of a body %s", (_who, flags) => {
		renderRow(recordWith({ headers: {}, body: `a=${PREFIX}`, bodyBytes: 99, ...flags }));

		expect(responseBody()).toBe(`a=${SECRET_UI_MASK}`);
	});

	it("hides it in the bytes of a cut base64 body", () => {
		renderRow(
			recordWith({
				headers: { "content-type": "text/plain" },
				body: base64Of(`a=${PREFIX}`),
				bodyEncoding: "base64",
				bodyTruncated: true,
				bodyBytes: 99,
			})
		);

		expect(responseBody()).toBe(`a=${SECRET_UI_MASK}`);
	});

	it("leaves the same ending alone when storage cut nothing", () => {
		renderRow(recordWith({ headers: {}, body: `a=${PREFIX}`, bodyBytes: 6 }));

		expect(responseBody()).toBe(`a=${PREFIX}`);
	});
});

describe("a script request row's response body drawn as stored", () => {
	const echoing = () => recordWith({ headers: {}, body: `token=${SECRET}`, bodyBytes: 20 });

	it("keeps a value whose variable is not marked secret", () => {
		renderRow(echoing(), { apiKey: { value: SECRET }, region: { value: NOT_SECRET } });

		expect(responseBody()).toBe(`token=${SECRET}`);
	});

	it("keeps it when the host gives the row no masker", () => {
		renderRow(echoing(), null);

		expect(responseBody()).toBe(`token=${SECRET}`);
	});
});

describe("a script request row's response body masked once", () => {
	it("is searched once however often the row re-renders", () => {
		const { rerenderRow } = renderRow(
			recordWith({ headers: {}, body: `token=${SECRET}`, bodyBytes: 20 })
		);
		expect(maskCalls).toHaveBeenCalledTimes(1);

		rerenderRow();
		rerenderRow();

		expect(maskCalls).toHaveBeenCalledTimes(1);
	});
});
