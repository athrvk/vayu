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
 * A captured request hides a secret variable's value wherever the pane draws it (#4016): the URL
 * line, the Headers tab, the body (text, a cut text, a base64 body by its bytes) and the Raw text.
 * A capture names no collection, so the masker is the `SentRequestScope` the tab mounts; a pane
 * under none draws the capture as stored.
 *
 * Mutation checks (each run, each failed, each restored): in `CaptureDetail.tsx`, draw the URL line
 * unmasked and "the URL line" fails; drop `maskSentHeaders` and "the Headers tab" fails; drop the
 * `maskCaptureText` on the body and the text-body cases fail; drop the `cut` argument and "a text
 * body cut by storage" fails; drop `maskCaptureBytes` and the base64 cases fail; stop passing
 * `masker` to `CaptureRaw` and "the Raw text" fails.
 */

import { afterEach, describe, expect, it, vi } from "vitest";
import type { ReactNode } from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { TooltipProvider } from "@/components/ui";
import { SECRET_UI_MASK } from "@/services/codegen";
import {
	NOT_SECRET,
	SECRET,
	scopeOf,
} from "@/components/shared/response-viewer/script-request-secrets.testkit";
import type { InboxCapture } from "@/types";
import { CaptureDetail } from "./CaptureDetail";
import { INBOX_URL, base64Of, secretCapture } from "./capture-secrets.testkit";

// The body pane's text, and a byte body's bytes as text: the pane's own editor is not the subject.
vi.mock("@/components/shared/response-viewer/ResponseBody", () => ({
	default: ({ body, rawBytes }: { body: string; rawBytes?: { data: Uint8Array } }) => (
		<div data-testid="response-body">
			{rawBytes ? new TextDecoder().decode(rawBytes.data) : body}
		</div>
	),
}));

afterEach(cleanup);

function renderDetail(capture: InboxCapture, Scope?: ReturnType<typeof scopeOf>) {
	return render(<CaptureDetail capture={capture} inboxUrl={INBOX_URL} />, {
		wrapper: ({ children }: { children: ReactNode }) => (
			<TooltipProvider>{Scope ? <Scope>{children}</Scope> : children}</TooltipProvider>
		),
	});
}

const bodyText = () => screen.getByTestId("response-body").textContent;
const rawText = () => document.querySelector("pre")?.textContent ?? "";

function openHeadersTab() {
	const tab = screen.getByRole("tab", { name: /headers/i });
	tab.focus();
	fireEvent.mouseDown(tab);
	return screen.getByRole("tabpanel").textContent ?? "";
}

const STORED_URL = `${INBOX_URL}hooks/orders?key=${SECRET}&region=${NOT_SECRET}`;
const MASKED_URL = STORED_URL.replace(SECRET, SECRET_UI_MASK);

describe("the URL line", () => {
	it("hides a secret variable's value", () => {
		renderDetail(secretCapture(), scopeOf());

		expect(screen.getByText(MASKED_URL)).toBeInTheDocument();
		expect(screen.queryByText(STORED_URL)).toBeNull();
	});

	it("draws a variable that is not marked secret as stored", () => {
		renderDetail(secretCapture(), scopeOf({ apiKey: { value: SECRET } }));

		expect(screen.getByText(STORED_URL)).toBeInTheDocument();
	});

	it("draws the URL as stored under no scope", () => {
		renderDetail(secretCapture());

		expect(screen.getByText(STORED_URL)).toBeInTheDocument();
	});
});

describe("the Headers tab", () => {
	it("hides a secret variable's value in a header and keeps the others", () => {
		renderDetail(secretCapture(), scopeOf());

		const shown = openHeadersTab();

		expect(shown).not.toContain(SECRET);
		expect(shown).toContain(SECRET_UI_MASK);
		expect(shown).toContain(NOT_SECRET);
	});

	it("draws a variable that is not marked secret as stored", () => {
		renderDetail(secretCapture(), scopeOf({ apiKey: { value: SECRET } }));

		expect(openHeadersTab()).toContain(SECRET);
	});

	it("draws the headers as stored under no scope", () => {
		renderDetail(secretCapture());

		expect(openHeadersTab()).toContain(SECRET);
	});
});

describe("a text body", () => {
	it("hides a secret variable's value", () => {
		renderDetail(secretCapture(), scopeOf());

		expect(bodyText()).toBe(`{"key":"${SECRET_UI_MASK}","region":"${NOT_SECRET}"}`);
	});

	it("draws a variable that is not marked secret as stored", () => {
		renderDetail(secretCapture(), scopeOf({ apiKey: { value: SECRET } }));

		expect(bodyText()).toContain(SECRET);
	});

	it("draws the body as stored under no scope", () => {
		renderDetail(secretCapture());

		expect(bodyText()).toContain(SECRET);
	});
});

describe("a text body cut by storage", () => {
	// Storage kept `{"key":"s3cr3t-key-`: a prefix of the value at the end, which no whole-value
	// match finds, and which a complete body would keep (a last character that merely equals the
	// secret's first is not a leak).
	const prefix = SECRET.slice(0, 8);
	const cutBody = `{"key":"${prefix}`;

	it("hides the secret's prefix at its end", () => {
		renderDetail(secretCapture({ body: cutBody, bodyTruncated: true }), scopeOf());

		expect(bodyText()).toBe(`{"key":"${SECRET_UI_MASK}`);
	});

	it("keeps the same text when the body is complete", () => {
		renderDetail(secretCapture({ body: cutBody }), scopeOf());

		expect(bodyText()).toBe(cutBody);
	});
});

describe("a base64 body", () => {
	const bytesBody = `\u0001\u0002{"key":"${SECRET}"}\u0003`;

	it("hides a secret variable's value in its bytes", () => {
		renderDetail(
			secretCapture({
				body: base64Of(bytesBody),
				bodyEncoding: "base64",
				headers: { "Content-Type": "application/octet-stream" },
			}),
			scopeOf()
		);

		expect(bodyText()).not.toContain(SECRET);
		expect(bodyText()).toContain(SECRET_UI_MASK);
	});

	it("hides the secret's prefix at the end of bytes cut by storage", () => {
		renderDetail(
			secretCapture({
				body: base64Of(`\u0001\u0002${SECRET.slice(0, 8)}`),
				bodyEncoding: "base64",
				bodyTruncated: true,
				headers: { "Content-Type": "application/octet-stream" },
			}),
			scopeOf()
		);

		expect(bodyText()).toBe(`\u0001\u0002${SECRET_UI_MASK}`);
	});

	it("draws the bytes as stored when the variable is not marked secret, and under no scope", () => {
		const capture = secretCapture({
			body: base64Of(bytesBody),
			bodyEncoding: "base64",
			headers: { "Content-Type": "application/octet-stream" },
		});

		renderDetail(capture, scopeOf({ apiKey: { value: SECRET } }));
		expect(bodyText()).toContain(SECRET);
		cleanup();

		renderDetail(capture);
		expect(bodyText()).toContain(SECRET);
	});
});

describe("the Raw text", () => {
	it("hides a secret variable's value in the URL, a header and the body", () => {
		renderDetail(secretCapture(), scopeOf());

		expect(rawText()).not.toContain(SECRET);
		expect(rawText().split(SECRET_UI_MASK)).toHaveLength(4);
		expect(rawText()).toContain(NOT_SECRET);
	});

	it("draws the capture as stored under no scope", () => {
		renderDetail(secretCapture());

		expect(rawText().split(SECRET)).toHaveLength(4);
	});
});
