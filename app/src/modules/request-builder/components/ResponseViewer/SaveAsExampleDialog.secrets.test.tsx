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
 * Save as example says, before it saves, that the example holds a secret variable's value (#4167):
 * it stores the body and header values as received, and the real value travels with an export.
 * The notice is information, never a refusal: the button stays enabled and the payload carries the
 * true text. A variable not marked secret, and a dialog under no scope, show no notice.
 *
 * Mutation checks (each run, each failed, each restored): make `responseHoldsSecret` answer false
 * for a scope and the three "shows" cases fail, true for every scope and the three "silent" cases
 * fail; drop the cut flag from the body check and the cut case fails; skip the header values and
 * the header case fails; disable the button while the notice shows, or save the masked body, and
 * the never-blocks case fails; read the body by the whole-value rule alone (#4232) and the two
 * streamed "shows" cases fail while the silent streamed case and the rest pass.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { ReactNode } from "react";
import { SECRET_UI_MASK } from "@/services/codegen";
import {
	NOT_SECRET,
	SECRET,
	SECRET_VARIABLES,
	scopeOf,
} from "@/components/shared/response-viewer/script-request-secrets.testkit";
import SaveAsExampleDialog from "./SaveAsExampleDialog";
import type { ResponseState } from "../../types";

const mutate = vi.fn();

vi.mock("@/queries", () => ({
	useCreateRequestExampleMutation: () => ({ mutate, isPending: false, error: null }),
}));

const NOTICE = /contains a secret variable's value/i;

function response(overrides: Partial<ResponseState> = {}): ResponseState {
	const body = `{"token":"${SECRET}"}`;
	return {
		status: 200,
		statusText: "OK",
		headers: { "Content-Type": "application/json" },
		body,
		bodyRaw: body,
		size: body.length,
		time: 12,
		...overrides,
	};
}

/** Renders the dialog under a scope over @p variables, or none for a bare render. */
function renderDialog(
	res: ResponseState,
	variables: Parameters<typeof scopeOf>[0] | null = SECRET_VARIABLES
) {
	const Scope = variables ? scopeOf(variables) : null;
	const wrapper = ({ children }: { children: ReactNode }) =>
		Scope ? <Scope>{children}</Scope> : <>{children}</>;
	return render(<SaveAsExampleDialog requestId="req_1" response={res} onClose={vi.fn()} />, {
		wrapper,
	});
}

const FIRST_HALF = SECRET.slice(0, 7);
const SECOND_HALF = SECRET.slice(7);

/** A streamed response whose two frames carry @p first and @p second, with or without its events. */
function streamed(first: string, second: string, withEvents: boolean): ResponseState {
	const body = `data: {"t":"${first}"}\n\ndata: {"t":"${second}"}\n\n`;
	const event = (text: string) => ({ event: "message", data: `{"t":"${text}"}`, text });
	return response({
		headers: { "Content-Type": "text/event-stream" },
		body,
		bodyRaw: body,
		...(withEvents && { events: [event(first), event(second)] }),
	});
}

const saveButton = () => screen.getByRole("button", { name: "Save example" }) as HTMLButtonElement;

beforeEach(() => {
	cleanup();
	mutate.mockClear();
});

describe("the Save as example notice", () => {
	it("shows when the body holds a secret variable's value", () => {
		renderDialog(response());

		expect(screen.getByText(NOTICE)).toBeTruthy();
		expect(screen.getByText(/stores the real value/i)).toBeTruthy();
		expect(screen.getByText(/export/i)).toBeTruthy();
	});

	it("shows when only a header value holds it", () => {
		renderDialog(
			response({ body: "{}", bodyRaw: "{}", headers: { "X-Echo": `Bearer ${SECRET}` } })
		);

		expect(screen.getByText(NOTICE)).toBeTruthy();
	});

	it("shows for a cut body that ends in a prefix of the value", () => {
		const body = `{"token":"${SECRET.slice(0, 7)}`;
		renderDialog(response({ body, bodyRaw: body, bodyTruncated: true }));

		expect(screen.getByText(NOTICE)).toBeTruthy();
	});

	it("stays silent for an uncut body that ends in a prefix of the value", () => {
		const body = `{"token":"${SECRET.slice(0, 7)}`;
		renderDialog(response({ body, bodyRaw: body }));

		expect(screen.queryByText(NOTICE)).toBeNull();
	});

	it("shows when a streamed response's frames split the value across its events", () => {
		renderDialog(streamed(FIRST_HALF, SECOND_HALF, true));

		expect(screen.getByText(NOTICE)).toBeTruthy();
	});

	it("shows when an event-stream body held with no events splits the value across lines", () => {
		renderDialog(streamed(FIRST_HALF, SECOND_HALF, false));

		expect(screen.getByText(NOTICE)).toBeTruthy();
	});

	it("stays silent for a streamed response whose frames hold no secret", () => {
		renderDialog(streamed(NOT_SECRET, NOT_SECRET, true));
		expect(screen.queryByText(NOTICE)).toBeNull();

		cleanup();
		renderDialog(streamed(NOT_SECRET, NOT_SECRET, false));
		expect(screen.queryByText(NOTICE)).toBeNull();
	});

	it("never blocks the save, and saves the true body", () => {
		renderDialog(response());

		expect(saveButton().disabled).toBe(false);
		fireEvent.click(saveButton());

		expect(mutate).toHaveBeenCalledTimes(1);
		const example = mutate.mock.calls[0][0].example;
		expect(example.body).toBe(`{"token":"${SECRET}"}`);
		expect(example.body).not.toContain(SECRET_UI_MASK);
	});

	it("stays silent when the variable is not secret", () => {
		const body = `{"region":"${NOT_SECRET}"}`;
		renderDialog(response({ body, bodyRaw: body, headers: { "X-Region": NOT_SECRET } }));

		expect(screen.queryByText(NOTICE)).toBeNull();
	});

	it("stays silent under no scope, and still renders", () => {
		renderDialog(response(), null);

		expect(screen.queryByText(NOTICE)).toBeNull();
		expect(saveButton().disabled).toBe(false);
	});
});
