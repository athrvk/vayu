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
 * A load run's sampled response hides a secret variable's value in the header values it lists
 * (#4016). A sample draws no request (a load run's request is one constant in the run's
 * snapshot), so the response headers are the whole of what the card can leak; the masker is the
 * `SentRequestScope` `LoadTestDetail` declares around the Samples tab.
 *
 * Mutation checks (each run, each failed, each restored): draw the viewer unmasked (swap
 * `MaskedExchangeViewer` for `UnifiedResponseViewer` in `SampleRequestCard.tsx`) and the masking
 * case fails. The sample's transport error (#4158): draw `sample.error` unmasked (drop
 * `maskStoredText` in `SampleRequestCard.tsx`) and the error cases that hide the value fail.
 */

import { afterEach, describe, expect, it, vi } from "vitest";
import type { ReactNode } from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { TooltipProvider } from "@/components/ui";
import { SECRET_UI_MASK } from "@/services/codegen";
import {
	NOT_SECRET,
	SECRET,
	occurrences,
	scopeOf,
} from "@/components/shared/response-viewer/script-request-secrets.testkit";
import type { RunSample } from "@/types/domain";
import SampleRequestCard from "./SampleRequestCard";

vi.mock("@/components/shared/response-viewer/ResponseBody", () => ({
	default: ({ body }: { body: string }) => <div data-testid="response-body">{body}</div>,
}));

afterEach(cleanup);

const CAPTURED: RunSample = {
	resultId: 1,
	response: {
		headers: { "x-echo": SECRET, "x-region": NOT_SECRET },
		body: "ok",
		bodyBytes: 2,
	},
};

/** The card's timestamp is a tooltip, so a provider sits under the optional scope. */
function renderHeaders(Scope?: ReturnType<typeof scopeOf>) {
	const view = render(
		<SampleRequestCard
			sample={{ timestamp: 1_700_000_000_000, statusCode: 200, latencyMs: 5 }}
			index={0}
			isExpanded={true}
			onToggle={() => {}}
			captured={CAPTURED}
		/>,
		{
			wrapper: ({ children }: { children: ReactNode }) => (
				<TooltipProvider>{Scope ? <Scope>{children}</Scope> : children}</TooltipProvider>
			),
		}
	);
	const trigger = screen.getByRole("tab", { name: /headers/i });
	trigger.focus();
	fireEvent.mouseDown(trigger);
	return view.container.textContent ?? "";
}

describe("a sampled response's headers", () => {
	it("hides a secret variable's value", () => {
		const shown = renderHeaders(scopeOf());

		expect(shown).not.toContain(SECRET);
		expect(occurrences(shown, SECRET_UI_MASK)).toBe(1);
		expect(shown).toContain(NOT_SECRET);
	});

	it("draws a variable that is not marked secret as stored", () => {
		const shown = renderHeaders(scopeOf({ apiKey: { value: SECRET } }));

		expect(occurrences(shown, SECRET)).toBe(1);
	});

	it("draws the headers as stored under no scope", () => {
		expect(occurrences(renderHeaders(), SECRET)).toBe(1);
	});
});

const quoted = (value: string) => `Could not resolve host: h.test/v1/${value}/items`;

/** The expanded Error block, which carries the whole message. */
function errorBlock(error: string, Scope?: ReturnType<typeof scopeOf>) {
	render(
		<SampleRequestCard
			sample={{ timestamp: 1_700_000_000_000, statusCode: 0, latencyMs: 5, error }}
			index={0}
			isExpanded={true}
			onToggle={() => {}}
		/>,
		{
			wrapper: ({ children }: { children: ReactNode }) => (
				<TooltipProvider>{Scope ? <Scope>{children}</Scope> : children}</TooltipProvider>
			),
		}
	);
	return screen.getByText("Error").nextElementSibling?.textContent ?? "";
}

describe("a sample's error text", () => {
	it("hides a secret variable's value", () => {
		const shown = errorBlock(quoted(SECRET), scopeOf());

		expect(shown).not.toContain(SECRET);
		expect(shown).toBe(quoted(SECRET_UI_MASK));
	});

	it("draws a variable that is not marked secret as stored", () => {
		expect(errorBlock(quoted(SECRET), scopeOf({ apiKey: { value: SECRET } }))).toBe(
			quoted(SECRET)
		);
	});

	it("leaves a non-secret variable's value in the message", () => {
		expect(errorBlock(quoted(NOT_SECRET), scopeOf())).toBe(quoted(NOT_SECRET));
	});

	it("draws the error as stored under no scope", () => {
		expect(errorBlock(quoted(SECRET))).toBe(quoted(SECRET));
	});
});
