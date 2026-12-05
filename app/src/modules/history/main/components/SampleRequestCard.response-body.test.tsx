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
 * A load run's sampled response hides a secret variable's value in the body it draws (#4147), as it
 * does in the headers. A sample's body arrives as UTF-8 or as base64 (`bodyEncoding`) and is masked
 * as the card decodes it, a base64 one by its bytes; one the engine cut at its per-capture cap
 * (`bodyTruncated`) is masked at its tail too, a prefix of the secret included, and an uncut body is
 * not. A variable not marked secret, and a card under no scope, draw the body as stored. The
 * captured sample keeps the true text, and the body is searched once however often the card
 * re-renders.
 *
 * Mutation checks (each run, each failed, each restored): swap `MaskedExchangeViewer` for
 * `UnifiedResponseViewer` in `SampleRequestCard.tsx` and every "hides" case fails; drop `maskedBody`
 * from `MaskedExchangeViewer`'s response and the same cases fail; pass `rawBytes` through unmasked
 * and the image case fails; drop `bodyIncomplete` from the mask call and the cut case fails; pass
 * `true` for it and the uncut case fails; compute the mask outside its memo and the mask-once case
 * fails; decode the body (`capturedBody`) outside its memo and the base64 mask-once case fails.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ReactNode } from "react";
import { cleanup, render, waitFor } from "@testing-library/react";
import { TooltipProvider } from "@/components/ui";
import { SECRET_UI_MASK } from "@/services/codegen";
import * as secretDisplay from "@/modules/request-builder/utils/secret-display";
import {
	NOT_SECRET,
	SECRET,
	scopeOf,
	type TestVariables,
} from "@/components/shared/response-viewer/script-request-secrets.testkit";
import type { RunSample } from "@/types/domain";
import SampleRequestCard from "./SampleRequestCard";
import { base64Of, drawnBody } from "./response-body-secrets.testkit";

vi.mock("@/components/shared/CodeEditor", () => ({
	CodeEditor: ({ value }: { value: string }) => <div data-testid="code-editor">{value}</div>,
}));

vi.mock("@/modules/request-builder/utils/secret-display", async (importOriginal) => {
	const actual =
		await importOriginal<typeof import("@/modules/request-builder/utils/secret-display")>();
	return { ...actual, maskResponseBodyFields: vi.fn(actual.maskResponseBodyFields) };
});
const maskCalls = vi.mocked(secretDisplay.maskResponseBodyFields);

beforeEach(() => {
	maskCalls.mockClear();
});
afterEach(cleanup);

const PREFIX = SECRET.slice(0, 4);

const capturedWith = (response: Partial<RunSample["response"]>): RunSample => ({
	resultId: 1,
	response: { headers: { "content-type": "text/plain" }, body: "", bodyBytes: 20, ...response },
});

const card = (captured: RunSample) => (
	<SampleRequestCard
		sample={{ timestamp: 1_700_000_000_000, statusCode: 200, latencyMs: 5 }}
		index={0}
		isExpanded={true}
		onToggle={() => {}}
		captured={captured}
	/>
);

/** The card's timestamp is a tooltip, so a provider sits under the optional scope. */
function wrapperFor(variables?: TestVariables | null) {
	const Scope = variables === null ? undefined : scopeOf(variables);
	return ({ children }: { children: ReactNode }) => (
		<TooltipProvider>{Scope ? <Scope>{children}</Scope> : children}</TooltipProvider>
	);
}

function drawBody(response: Partial<RunSample["response"]>, variables?: TestVariables | null) {
	render(card(capturedWith(response)), { wrapper: wrapperFor(variables) });
	return drawnBody();
}

describe("a sampled response's body, with a secret variable in scope", () => {
	it("hides the value and keeps the rest of the body", () => {
		expect(drawBody({ body: `token=${SECRET};region=${NOT_SECRET}` })).toBe(
			`token=${SECRET_UI_MASK};region=${NOT_SECRET}`
		);
	});

	it("hides it in a base64 body of a text type, by its bytes", () => {
		expect(drawBody({ body: base64Of(`k=${SECRET}`), bodyEncoding: "base64" })).toBe(
			`k=${SECRET_UI_MASK}`
		);
	});

	it("hides it in the bytes of an image, which is drawn from them", async () => {
		const blobs: Blob[] = [];
		vi.spyOn(URL, "createObjectURL").mockImplementation((blob: Blob | MediaSource) => {
			blobs.push(blob as Blob);
			return "blob:test";
		});
		vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});
		const captured = capturedWith({
			headers: { "content-type": "image/gif" },
			body: base64Of(`GIF89a ${SECRET} tail`),
			bodyEncoding: "base64",
		});
		render(card(captured), { wrapper: wrapperFor() });

		await waitFor(() => expect(blobs).toHaveLength(1));
		expect(await blobs[0].text()).toBe(`GIF89a ${SECRET_UI_MASK} tail`);
	});

	it("hides a secret's prefix at the end of a body the engine cut", () => {
		expect(drawBody({ body: `a=${PREFIX}`, bodyTruncated: true })).toBe(`a=${SECRET_UI_MASK}`);
	});

	it("leaves the same ending alone when nothing cut the body", () => {
		expect(drawBody({ body: `a=${PREFIX}` })).toBe(`a=${PREFIX}`);
	});

	it("keeps the true text in the captured sample", () => {
		const captured = capturedWith({ body: `token=${SECRET}` });
		render(card(captured), { wrapper: wrapperFor() });

		expect(JSON.stringify(captured)).toContain(SECRET);
	});
});

describe("a sampled response's body drawn as stored", () => {
	const echoing = { body: `token=${SECRET}` };

	it("keeps a value whose variable is not marked secret", () => {
		expect(drawBody(echoing, { apiKey: { value: SECRET } })).toBe(`token=${SECRET}`);
	});

	it("keeps it under no scope", () => {
		expect(drawBody(echoing, null)).toBe(`token=${SECRET}`);
	});
});

describe("a sampled response's body masked once", () => {
	it("is searched once however often the card re-renders", () => {
		const captured = capturedWith({ body: `token=${SECRET}` });
		const view = render(card(captured), { wrapper: wrapperFor() });
		expect(maskCalls).toHaveBeenCalledTimes(1);

		view.rerender(card(captured));
		view.rerender(card(captured));

		expect(maskCalls).toHaveBeenCalledTimes(1);
	});

	it("is searched once for a base64 body, whose bytes the card decodes afresh on each call", () => {
		const captured = capturedWith({ body: base64Of(`k=${SECRET}`), bodyEncoding: "base64" });
		const view = render(card(captured), { wrapper: wrapperFor() });
		expect(maskCalls).toHaveBeenCalledTimes(1);

		view.rerender(card(captured));
		view.rerender(card(captured));

		expect(maskCalls).toHaveBeenCalledTimes(1);
	});
});
