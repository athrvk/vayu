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
 * A pane's response body masked once per body (#4147): the hook masks against the scope above,
 * hands the fields back as given under none, and searches the body again only when a field, the cut
 * flag or the secrets change, never because the caller built a new object around the same fields.
 *
 * Mutation checks (each run, each failed, each restored): key the memo on the `fields` object and
 * the rerender case fails on its call count; leave `cut` out of the keys and the cut-flag case
 * fails; pass `needed` as true always and the not-needed case fails.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";
import { renderHook } from "@testing-library/react";
import type { ReactNode } from "react";
import { SECRET } from "@/components/shared/response-viewer/script-request-secrets.testkit";
import { SECRET_UI_MASK } from "@/services/codegen";
import { SentRequestScopeContext } from "../context/sent-request-scope";
import * as secretDisplay from "../utils/secret-display";
import { useMaskedResponseBody } from "./useMaskedResponseBody";

vi.mock("../utils/secret-display", async (importOriginal) => {
	const actual = await importOriginal<typeof import("../utils/secret-display")>();
	return { ...actual, maskResponseBodyFields: vi.fn(actual.maskResponseBodyFields) };
});

const maskCalls = vi.mocked(secretDisplay.maskResponseBodyFields);

const bytes = new TextEncoder().encode(`b=${SECRET}`) as Uint8Array<ArrayBuffer>;
const rawBytes = { data: bytes, isText: true };

interface Props {
	body: string;
	cut?: boolean;
	needed?: boolean;
}

/**
 * One getter for the whole file: a scope's getter is the masker's memo key, so a new one each render
 * (as the shared testkit's `scopeOf` builds) would rebuild the masker and hide what this suite counts.
 */
const getVariables = () => ({ token: { value: SECRET, secret: true, scope: "global" as const } });

function Scope({ children }: { children: ReactNode }) {
	return (
		<SentRequestScopeContext.Provider value={getVariables}>
			{children}
		</SentRequestScopeContext.Provider>
	);
}

/** The hook as a pane calls it: a new fields object every render. */
const render = (initial: Props) =>
	renderHook(
		({ body, cut, needed }: Props) =>
			useMaskedResponseBody({ body, bodyRaw: body, rawBytes }, cut, needed),
		{ initialProps: initial, wrapper: Scope }
	);

beforeEach(() => {
	maskCalls.mockClear();
});

describe("useMaskedResponseBody", () => {
	it("masks every field against the scope above", () => {
		const { result } = render({ body: `k=${SECRET}` });
		const { body, bodyRaw, rawBytes: masked } = result.current;
		expect({ body, bodyRaw }).toEqual({
			body: `k=${SECRET_UI_MASK}`,
			bodyRaw: `k=${SECRET_UI_MASK}`,
		});
		expect(new TextDecoder().decode(masked?.data)).toBe(`b=${SECRET_UI_MASK}`);
		expect(masked?.isText).toBe(true);
	});

	it("masks once per body, not once per render", () => {
		const { result, rerender } = render({ body: `k=${SECRET}` });
		const first = result.current;
		rerender({ body: `k=${SECRET}` });
		rerender({ body: `k=${SECRET}` });
		expect(maskCalls).toHaveBeenCalledTimes(1);
		expect(result.current).toBe(first);

		rerender({ body: `other=${SECRET}` });
		expect(maskCalls).toHaveBeenCalledTimes(2);
		expect(result.current.body).toBe(`other=${SECRET_UI_MASK}`);
	});

	it("masks again when the cut flag changes", () => {
		const { result, rerender } = render({ body: "k=s3c" });
		expect(result.current.body).toBe("k=s3c");
		rerender({ body: "k=s3c", cut: true });
		expect(result.current.body).toBe(`k=${SECRET_UI_MASK}`);
	});

	it("hands the fields back as given under no scope", () => {
		const { result } = renderHook(() =>
			useMaskedResponseBody({ body: SECRET, bodyRaw: SECRET, rawBytes }, true)
		);
		expect(result.current.body).toBe(SECRET);
		expect(result.current.bodyRaw).toBe(SECRET);
		expect(result.current.rawBytes).toBe(rawBytes);
	});

	it("builds no masker and masks nothing when not needed", () => {
		const { result } = render({ body: `k=${SECRET}`, needed: false });
		expect(result.current.body).toBe(`k=${SECRET}`);
		expect(result.current.rawBytes).toBe(rawBytes);
	});
});
