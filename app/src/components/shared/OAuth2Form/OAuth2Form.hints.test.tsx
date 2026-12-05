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
 * A field's hint is announced with the field (#4090). `LabelledField` hands the id down; the
 * form's own plain input, its masked input, its read-only discovered field and its seconds
 * field are four elements that each have to forward it, and a store-level test cannot see one
 * that does not.
 */

import { describe, it, expect, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { TooltipProvider } from "@/components/ui";
import type { OAuth2Config } from "@/types";
import OAuth2Form from "./OAuth2Form";
import { PlainTextInput } from "./OAuth2Form.testkit";

vi.mock("./TokenStatusRow", () => ({ default: () => null }));

const BASE: OAuth2Config = {
	grantType: "client_credentials",
	accessTokenUrl: "https://idp.test/token",
	clientId: "cid",
};

function open(value: OAuth2Config) {
	render(
		<TooltipProvider>
			<OAuth2Form value={value} onChange={vi.fn()} TextInput={PlainTextInput} />
		</TooltipProvider>
	);
	fireEvent.click(screen.getByRole("button", { name: "Advanced" }));
}

describe("OAuth2Form describes each field by its hint", () => {
	it.each([
		[
			"a plain text field",
			{ ...BASE, grantType: "authorization_code" as const },
			"Callback URL",
			"Leave blank to use an automatic loopback redirect.",
		],
		[
			"a plain text field under Advanced",
			BASE,
			"Credentials ID",
			"Separate token cache entries for the same URL/client.",
		],
		[
			"a masked field",
			{ ...BASE, grantType: "jwt_bearer" as const },
			"Client secret (optional)",
			/Sent as client authentication beside the assertion/,
		],
		[
			"a text field's own hint under a grant",
			{ ...BASE, grantType: "jwt_bearer" as const },
			"Client ID",
			"The assertion's iss claim.",
		],
		[
			"a seconds field",
			BASE,
			"Token lifetime if none is stated (seconds)",
			/How long to keep a token whose response has no expires_in/,
		],
		[
			"a discovered, read-only field",
			{
				...BASE,
				grantType: "authorization_code" as const,
				discoverUrl: "https://mcp.test/mcp",
				discoveredFields: ["clientId" as const],
			},
			"Client ID",
			// The ordinary Client ID carries no hint under this grant: the control must be
			// described by nothing rather than by a dangling id.
			null,
		],
	])("%s", (_case, config, label, hint) => {
		open(config);

		const field = screen.getByLabelText(label);
		if (hint === null) {
			expect(field).not.toHaveAttribute("aria-describedby");
			return;
		}
		expect(field).toHaveAccessibleDescription(hint);
	});

	it("describes a jwt_bearer client ID that discovery wrote, read-only, by its hint", () => {
		open({
			...BASE,
			grantType: "jwt_bearer",
			discoveredFields: ["clientId"],
		});

		expect(screen.getByLabelText("Client ID")).toHaveAccessibleDescription(
			"The assertion's iss claim."
		);
	});
});
