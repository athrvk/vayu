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
 * A capture's Raw text, its Copy as base64 and its Download hide a secret variable's value (#4016),
 * so the file and the clipboard follow what is drawn. The pane hands `CaptureRaw` its one masker;
 * these cases build it from the `SentRequestScope` the tab mounts, and a pane under none hands it
 * nothing and everything is as stored.
 *
 * Mutation checks (each run, each failed, each restored): in `CaptureRaw.tsx`, draw `stored` rather
 * than `raw` and "the Raw text" fails; drop the `cut` argument and "a body cut by storage" fails;
 * copy `capture.body` unmasked and "Copy as base64" fails; build the Blob from `bytes` unmasked and
 * "Download body" fails.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ReactNode } from "react";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { SECRET_UI_MASK } from "@/services/codegen";
import {
	NOT_SECRET,
	SECRET,
	scopeOf,
} from "@/components/shared/response-viewer/script-request-secrets.testkit";
import { useSentRequestMasker } from "@/modules/request-builder/hooks/useSentRequestMasker";
import type { InboxCapture } from "@/types";
import { CaptureRaw } from "./CaptureRaw";
import { INBOX_URL, base64Of, secretCapture } from "./capture-secrets.testkit";

const URL_ = `${INBOX_URL}hooks/orders?key=${SECRET}&region=${NOT_SECRET}`;

/** The pane's side of the contract: one masker from the scope, handed down. */
function Pane({ capture }: { capture: InboxCapture }) {
	const masker = useSentRequestMasker();
	return <CaptureRaw capture={capture} url={URL_} masker={masker} />;
}

function renderRaw(capture: InboxCapture, Scope?: ReturnType<typeof scopeOf>) {
	return render(<Pane capture={capture} />, {
		wrapper: ({ children }: { children: ReactNode }) =>
			Scope ? <Scope>{children}</Scope> : <>{children}</>,
	});
}

const rawText = () => document.querySelector("pre")?.textContent ?? "";

const writeText = vi.fn<(value: string) => Promise<void>>();
let blobs: Blob[];

beforeEach(() => {
	writeText.mockReset();
	writeText.mockResolvedValue(undefined);
	Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
	blobs = [];
	vi.spyOn(URL, "createObjectURL").mockImplementation((blob: Blob | MediaSource) => {
		blobs.push(blob as Blob);
		return `blob:test-${blobs.length}`;
	});
	vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});
	vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
});

afterEach(() => {
	cleanup();
	vi.restoreAllMocks();
});

describe("the Raw text of a text capture", () => {
	it("hides a secret variable's value in the URL, a header and the body", () => {
		renderRaw(secretCapture(), scopeOf());

		expect(rawText()).not.toContain(SECRET);
		expect(rawText().split(SECRET_UI_MASK)).toHaveLength(4);
		expect(rawText()).toContain(NOT_SECRET);
	});

	it("draws a variable that is not marked secret as stored", () => {
		renderRaw(secretCapture(), scopeOf({ apiKey: { value: SECRET } }));

		expect(rawText().split(SECRET)).toHaveLength(4);
	});

	it("draws the capture as stored under no scope", () => {
		renderRaw(secretCapture());

		expect(rawText().split(SECRET)).toHaveLength(4);
	});
});

describe("a body cut by storage", () => {
	const cutBody = `{"key":"${SECRET.slice(0, 8)}`;

	it("hides the secret's prefix at the end of the text", () => {
		renderRaw(secretCapture({ body: cutBody, bodyTruncated: true }), scopeOf());

		expect(rawText().endsWith(`{"key":"${SECRET_UI_MASK}`)).toBe(true);
	});

	it("keeps the same text when the body is complete", () => {
		renderRaw(secretCapture({ body: cutBody }), scopeOf());

		expect(rawText().endsWith(cutBody)).toBe(true);
	});
});

describe("a base64 body", () => {
	const plain = `\u0001\u0002{"key":"${SECRET}","region":"${NOT_SECRET}"}\u0003`;
	const binary = () =>
		secretCapture({
			body: base64Of(plain),
			bodyEncoding: "base64",
			headers: { "Content-Type": "application/octet-stream" },
		});

	it("hides a secret variable's value in the URL and a header of the Raw text", () => {
		renderRaw(binary(), scopeOf());

		expect(rawText()).not.toContain(SECRET);
		expect(rawText()).toContain(SECRET_UI_MASK);
	});

	it("copies the base64 of the masked bytes", async () => {
		renderRaw(binary(), scopeOf());

		fireEvent.click(screen.getByRole("button", { name: "Copy as base64" }));

		await waitFor(() => expect(writeText).toHaveBeenCalledTimes(1));
		const copied = new TextDecoder().decode(
			Uint8Array.from(atob(writeText.mock.calls[0][0]), (c) => c.charCodeAt(0))
		);
		expect(copied).not.toContain(SECRET);
		expect(copied).toBe(plain.replace(SECRET, SECRET_UI_MASK));
	});

	it("downloads the masked bytes", async () => {
		renderRaw(binary(), scopeOf());

		fireEvent.click(screen.getByRole("button", { name: "Download body" }));

		expect(blobs).toHaveLength(1);
		const text = await blobs[0].text();
		expect(text).not.toContain(SECRET);
		expect(text).toContain(SECRET_UI_MASK);
		expect(text).toContain(NOT_SECRET);
	});

	it("hands over the stored base64 and bytes when the variable is not marked secret", async () => {
		renderRaw(binary(), scopeOf({ apiKey: { value: SECRET } }));

		fireEvent.click(screen.getByRole("button", { name: "Copy as base64" }));
		fireEvent.click(screen.getByRole("button", { name: "Download body" }));

		await waitFor(() => expect(writeText).toHaveBeenCalledWith(base64Of(plain)));
		expect(await blobs[0].text()).toContain(SECRET);
	});

	it("hands over the stored base64 and bytes under no scope", async () => {
		renderRaw(binary());

		fireEvent.click(screen.getByRole("button", { name: "Copy as base64" }));
		fireEvent.click(screen.getByRole("button", { name: "Download body" }));

		await waitFor(() => expect(writeText).toHaveBeenCalledWith(base64Of(plain)));
		expect(await blobs[0].text()).toContain(SECRET);
	});
});
