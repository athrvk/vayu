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
 * A History step card's Headers tab hides a secret variable's value (#4016): in the request
 * headers it lists and in the response headers the server sent back, by value and whatever the
 * header's name. The card reads the `SentRequestScope` the run view declares and masks only what
 * it draws, so the stored row keeps the text that was sent.
 *
 * Mutation checks (each run, each failed, each restored): draw the viewer unmasked (swap
 * `MaskedExchangeViewer` for `UnifiedResponseViewer` in `ScenarioStepCard.tsx`) and the request and
 * response cases fail; drop `maskReceivedHeaders` from `MaskedExchangeViewer` and only the response
 * case fails; drop the request-header masking and only the request case fails. The step's error
 * text (#4154): draw `step.result.error` unmasked in `ScenarioStepCard` and the error cases that
 * hide a value fail.
 */

import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { SECRET_UI_MASK } from "@/services/codegen";
import {
	NOT_SECRET,
	SECRET,
	occurrences,
	scopeOf,
} from "@/components/shared/response-viewer/script-request-secrets.testkit";
import type { RunResultSample } from "@/modules/request-builder/utils/restore-response";
import ScenarioStepCard from "./ScenarioStepCard";
import type { ScenarioStepRow } from "../scenario-steps";

vi.mock("@/components/shared/response-viewer/ResponseBody", () => ({
	default: ({ body }: { body: string }) => <div data-testid="response-body">{body}</div>,
}));

afterEach(cleanup);

/** The echo is a header the server named for itself, which is why masking is by value alone. */
function stepEchoingTheSecret(): ScenarioStepRow {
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
				request: {
					method: "GET",
					url: "https://x.test/token",
					headers: { "X-Key": SECRET, "X-Region": NOT_SECRET },
				},
				response: {
					headers: { "x-echo": SECRET, "x-region": NOT_SECRET },
					headerLines: [
						{ name: "X-Echo", value: SECRET },
						{ name: "X-Region", value: NOT_SECRET },
					],
					body: "ok",
				},
			},
		} as RunResultSample,
	};
}

function renderHeaders(step: ScenarioStepRow, wrapper?: ReturnType<typeof scopeOf>) {
	const view = render(
		<ScenarioStepCard
			step={step}
			showIteration={false}
			isExpanded={true}
			onToggle={() => {}}
			runId="run_1"
		/>,
		{ wrapper }
	);
	const trigger = screen.getByRole("tab", { name: /headers/i });
	trigger.focus();
	fireEvent.mouseDown(trigger);
	return view.container.textContent ?? "";
}

/** The list under a "Request headers" or "Response headers" title. */
const listUnder = (title: string) =>
	(screen.getByText(title).parentElement as HTMLElement).textContent;

describe("a step card's headers", () => {
	it("hides a secret variable's value in the request headers", () => {
		renderHeaders(stepEchoingTheSecret(), scopeOf());

		const sent = listUnder("Request headers");
		expect(sent).not.toContain(SECRET);
		expect(sent).toContain(SECRET_UI_MASK);
		expect(sent).toContain(NOT_SECRET);
	});

	it("hides it in the response headers, by value and whatever the header's name", () => {
		renderHeaders(stepEchoingTheSecret(), scopeOf());

		const received = listUnder("Response headers");
		expect(received).not.toContain(SECRET);
		expect(received).toContain(SECRET_UI_MASK);
		expect(received).toContain(NOT_SECRET);
	});

	it("keeps the true text in the stored row", () => {
		const step = stepEchoingTheSecret();
		renderHeaders(step, scopeOf());

		expect(JSON.stringify(step)).toContain(SECRET);
	});

	it("draws a variable that is not marked secret as stored", () => {
		const shown = renderHeaders(stepEchoingTheSecret(), scopeOf({ apiKey: { value: SECRET } }));

		expect(occurrences(shown, SECRET)).toBe(2);
		expect(shown).not.toContain(SECRET_UI_MASK);
	});

	it("draws the headers as stored under no scope", () => {
		const shown = renderHeaders(stepEchoingTheSecret());

		expect(occurrences(shown, SECRET)).toBe(2);
	});
});

const quoted = (value: string) => `Could not resolve host: h.test/v1/${value}/items`;

function failedStep(
	error: string,
	outcome: ScenarioStepRow["outcome"] = "failed"
): ScenarioStepRow {
	return {
		iteration: 0,
		stepIndex: 0,
		name: "Get token",
		outcome,
		statusCode: 0,
		latencyMs: 12,
		result: {
			timestamp: 1_750_000_000_000,
			statusCode: 0,
			latencyMs: 12,
			error,
			trace: { request: { method: "GET", url: "https://x.test/token", headers: {} } },
		} as RunResultSample,
	};
}

/** The expanded Error block, which carries the whole message. */
function errorBlock(step: ScenarioStepRow, wrapper?: ReturnType<typeof scopeOf>) {
	render(
		<ScenarioStepCard
			step={step}
			showIteration={false}
			isExpanded={true}
			onToggle={() => {}}
			runId="run_1"
		/>,
		{ wrapper }
	);
	return screen.getByText("Error").nextElementSibling?.textContent ?? "";
}

describe("a step card's error text", () => {
	it("hides a secret variable's value", () => {
		const shown = errorBlock(failedStep(quoted(SECRET)), scopeOf());

		expect(shown).not.toContain(SECRET);
		expect(shown).toContain(quoted(SECRET_UI_MASK));
	});

	it("hides it in the row's preview, drawn with the card collapsed", () => {
		const { container } = render(
			<ScenarioStepCard
				step={failedStep(`${SECRET} refused: detail`)}
				showIteration={false}
				isExpanded={false}
				onToggle={() => {}}
				runId="run_1"
			/>,
			{ wrapper: scopeOf() }
		);

		expect(container.textContent).not.toContain(SECRET);
		expect(container.textContent).toContain(SECRET_UI_MASK);
	});

	it("keeps the true text in the stored row", () => {
		const step = failedStep(quoted(SECRET));
		errorBlock(step, scopeOf());

		expect(step.result?.error).toBe(quoted(SECRET));
	});

	it("draws a variable that is not marked secret as stored", () => {
		const shown = errorBlock(
			failedStep(quoted(SECRET)),
			scopeOf({ apiKey: { value: SECRET } })
		);

		expect(shown).toBe(quoted(SECRET));
	});

	it("leaves a non-secret variable's value in the message", () => {
		const shown = errorBlock(failedStep(quoted(NOT_SECRET)), scopeOf());

		expect(shown).toBe(quoted(NOT_SECRET));
	});

	it("draws the error as stored under no scope", () => {
		const shown = errorBlock(failedStep(quoted(SECRET)));

		expect(shown).toBe(quoted(SECRET));
	});
});
