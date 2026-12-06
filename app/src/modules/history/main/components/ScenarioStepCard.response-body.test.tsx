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
 * A History step card hides a secret variable's value in the response body it draws (#4147), as it
 * does in the headers: a server that echoes a token has disclosed it. The body comes from the
 * stored trace, a base64 one is masked by its bytes, a body the engine capped (`bodyCapped`) or
 * storage truncated (`bodyTruncated`) is masked at its tail too, a prefix of the secret included,
 * and an uncut body is not. A variable not marked secret, and a card under no scope, draw the body
 * as stored. The stored row keeps the true text, and the body is searched once however often the
 * card re-renders.
 *
 * Mutation checks (each run, each failed, each restored): drop `maskedBody` from
 * `MaskedExchangeViewer`'s response and every "hides" case fails; pass `bodyRaw` through unmasked
 * and the Raw case fails; pass `rawBytes` through unmasked and the bytes case fails; drop
 * `bodyIncomplete` from the mask call and the cut cases fail; pass `true` for it and the uncut case
 * fails; drop `bodyCapped` from the card's `bodyIncomplete` and the capped case fails; compute the
 * mask outside its memo and the mask-once case fails.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, waitFor } from "@testing-library/react";
import { SECRET_UI_MASK } from "@/services/codegen";
import * as secretDisplay from "@/modules/request-builder/utils/secret-display";
import {
	NOT_SECRET,
	SECRET,
	scopeOf,
	type TestVariables,
} from "@/components/shared/response-viewer/script-request-secrets.testkit";
import type { RunResultSample } from "@/modules/request-builder/utils/restore-response";
import ScenarioStepCard from "./ScenarioStepCard";
import type { ScenarioStepRow } from "../scenario-steps";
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

function stepWith(response: Record<string, unknown>): ScenarioStepRow {
	return {
		iteration: 0,
		stepIndex: 0,
		name: "Get token",
		outcome: "passed",
		statusCode: 200,
		latencyMs: 12,
		result: {
			timestamp: 1_750_000_000_000,
			statusCode: 200,
			latencyMs: 12,
			trace: {
				request: { method: "GET", url: "https://x.test/token" },
				response: { headers: { "content-type": "text/plain" }, ...response },
			},
		} as RunResultSample,
	};
}

function card(step: ScenarioStepRow) {
	return (
		<ScenarioStepCard
			step={step}
			showIteration={false}
			isExpanded={true}
			onToggle={() => {}}
			runId="run_1"
		/>
	);
}

function drawBody(response: Record<string, unknown>, variables?: TestVariables | null) {
	const Scope = variables === null ? undefined : scopeOf(variables);
	const view = render(card(stepWith(response)), { wrapper: Scope });
	return { ...view, text: drawnBody() };
}

describe("a step card's response body, with a secret variable in scope", () => {
	it("hides the value and keeps the rest of the body", () => {
		const { text } = drawBody({ body: `token=${SECRET};region=${NOT_SECRET}` });

		expect(text).toBe(`token=${SECRET_UI_MASK};region=${NOT_SECRET}`);
	});

	it("hides it in a base64 body of a text type, by its bytes", () => {
		const { text } = drawBody({ body: base64Of(`k=${SECRET}`), bodyEncoding: "base64" });

		expect(text).toBe(`k=${SECRET_UI_MASK}`);
	});

	it("hides it in the bytes of an image, which is drawn from them", async () => {
		const blobs: Blob[] = [];
		vi.spyOn(URL, "createObjectURL").mockImplementation((blob: Blob | MediaSource) => {
			blobs.push(blob as Blob);
			return "blob:test";
		});
		vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});
		const step = stepWith({
			headers: { "content-type": "image/gif" },
			body: base64Of(`GIF89a ${SECRET} tail`),
			bodyEncoding: "base64",
		});
		render(card(step), { wrapper: scopeOf() });

		await waitFor(() => expect(blobs).toHaveLength(1));
		expect(await blobs[0].text()).toBe(`GIF89a ${SECRET_UI_MASK} tail`);
	});

	it.each([
		["storage truncated", { bodyTruncated: true }],
		["the engine capped", { bodyCapped: true }],
	])("hides a secret's prefix at the end of a body %s", (_who, flags) => {
		const { text } = drawBody({ body: `a=${PREFIX}`, ...flags });

		expect(text).toBe(`a=${SECRET_UI_MASK}`);
	});

	it("leaves the same ending alone when nothing cut the body", () => {
		const { text } = drawBody({ body: `a=${PREFIX}` });

		expect(text).toBe(`a=${PREFIX}`);
	});

	it("keeps the true text in the stored row", () => {
		const step = stepWith({ body: `token=${SECRET}` });
		render(card(step), { wrapper: scopeOf() });

		expect(JSON.stringify(step)).toContain(SECRET);
	});
});

describe("a step card's response body drawn as stored", () => {
	const echoing = { body: `token=${SECRET}` };

	it("keeps a value whose variable is not marked secret", () => {
		const { text } = drawBody(echoing, { apiKey: { value: SECRET } });

		expect(text).toBe(`token=${SECRET}`);
	});

	it("keeps it under no scope", () => {
		expect(drawBody(echoing, null).text).toBe(`token=${SECRET}`);
	});
});

describe("a step card's response body masked once", () => {
	it("is searched once however often the card re-renders", () => {
		const step = stepWith({ body: `token=${SECRET}` });
		const Scope = scopeOf();
		const view = render(card(step), { wrapper: Scope });
		expect(maskCalls).toHaveBeenCalledTimes(1);

		view.rerender(card(step));
		view.rerender(card(step));

		expect(maskCalls).toHaveBeenCalledTimes(1);
	});
});
