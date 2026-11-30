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
 * A protected MCP server's refusal (#4032): the engine marks a `401` (or a `403` that is not
 * `insufficient_scope`) with `mcp_auth_required`, and the dialog answers in the form's own labels
 * where the engine's sentence names an internal method and no next step. The sentence is kept
 * after the line, for the status.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { screen, fireEvent } from "@testing-library/react";
import { useImportModalStore, useToastStore } from "@/stores";
import { apiService } from "@/services/api";
import { ApiError } from "@/services/http-client";
import { IMPORT_MCP_AUTH_REQUIRED_CODE } from "@/constants/import";
import {
	SERVER,
	connectButton,
	openMcpTab,
	typeHeader,
	typeUrl,
	urlInput,
} from "./import-mcp-tab.testkit";

const ENGINE_SENTENCE = "server/discover failed: HTTP 401 with no JSON-RPC response";

/** The refusal the engine answers for a server that wants a credential. */
function authRequired(message = ENGINE_SENTENCE) {
	return new ApiError(502, IMPORT_MCP_AUTH_REQUIRED_CODE, message);
}

async function connectRejectedWith(error: Error): Promise<HTMLElement> {
	vi.spyOn(apiService, "importMcp").mockRejectedValue(error);
	openMcpTab();
	typeUrl();
	typeHeader("X-Team", "core");
	fireEvent.click(connectButton());
	return screen.findByRole("alert");
}

describe("ImportModal MCP server tab: a server that asks for authentication", () => {
	beforeEach(() => {
		vi.restoreAllMocks();
		useToastStore.setState({ toasts: [] });
		useImportModalStore.setState({ isOpen: true });
	});

	afterEach(() => {
		vi.unstubAllGlobals();
	});

	it("names both credential controls on the desktop, and keeps what was typed", async () => {
		vi.stubGlobal("electronAPI", { openExternalUrl: vi.fn(), log: vi.fn() });

		const alert = await connectRejectedWith(authRequired());

		expect(alert).toHaveTextContent(
			`This server asks for authentication - add a bearer token, or choose OAuth sign-in, then connect again. It answered: ${ENGINE_SENTENCE}`
		);
		expect(urlInput().value).toBe(SERVER);
		expect(screen.getByDisplayValue("X-Team")).toBeInTheDocument();
		expect(screen.getByDisplayValue("core")).toBeInTheDocument();
		expect(connectButton().disabled).toBe(false);
	});

	it("names the token alone where OAuth sign-in is off", async () => {
		vi.stubGlobal("electronAPI", undefined);

		const alert = await connectRejectedWith(authRequired());

		expect(alert).toHaveTextContent(
			`This server asks for authentication - add a bearer token, then connect again. It answered: ${ENGINE_SENTENCE}`
		);
		expect(alert).not.toHaveTextContent("OAuth sign-in");
	});

	it("quotes the labels the form's own toggle carries", async () => {
		vi.stubGlobal("electronAPI", { openExternalUrl: vi.fn(), log: vi.fn() });

		const alert = await connectRejectedWith(authRequired());

		for (const label of ["Bearer token", "OAuth sign-in"]) {
			expect(screen.getByRole("radio", { name: label })).toBeInTheDocument();
			expect(alert.textContent?.toLowerCase()).toContain(label.toLowerCase());
		}
	});

	it("keeps the scope sentence for a refusal the engine did not mark", async () => {
		vi.stubGlobal("electronAPI", { openExternalUrl: vi.fn(), log: vi.fn() });
		const scope = 'tools/list failed: insufficient_scope: needs "tools:write"';

		const alert = await connectRejectedWith(new ApiError(502, "UNKNOWN_ERROR", scope));

		expect(alert.textContent).toBe(scope);
	});

	it("shows any other failure as the engine said it", async () => {
		vi.stubGlobal("electronAPI", { openExternalUrl: vi.fn(), log: vi.fn() });
		const refused = "Invalid 'url': put credentials in auth or headers, not the URL";

		const alert = await connectRejectedWith(new ApiError(400, "BAD_REQUEST", refused));

		expect(alert.textContent).toBe(refused);
	});
});
