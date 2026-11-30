/**
 * Copyright (c) 2026 Atharva Kusumbia
 *
 * This source code is licensed under the Apache 2.0 license found in the
 * LICENSE file in the "app" directory of this source tree.
 */

/**
 * The fixtures below are the engine's OAuth 2.0 error strings copied verbatim:
 *
 *   engine/src/http/oauth_client.cpp:211        accessTokenUrl must be an http(s) URL
 *   engine/src/http/oauth_client.cpp:214        clientId is required
 *   engine/src/http/oauth_client.cpp:219-220    Unsupported grantType: <grant>
 *   engine/src/http/routes/oauth_authorize.cpp:176  authorizationUrl and clientId are required
 *   engine/src/http/routes/oauth_authorize.cpp:199  callbackUrl is required for embedded mode
 *   engine/src/http/oauth_client.cpp:863        <member> is required for the jwt_bearer grant
 *   engine/src/http/oauth_client.cpp:877        assertionLifetimeSeconds must be a number of seconds
 *   engine/src/http/oauth_client.cpp:916-934    privateKeyFile '<path>' ... (four refusals)
 *   engine/src/http/oauth_client.cpp:951        the jwt_bearer grant needs exactly one of privateKey and privateKeyFile
 *   engine/src/http/oauth_client.cpp:1071       Cannot sign the jwt_bearer assertion (check signingAlgorithm, keyId and <member>): ...
 *   engine/src/http/oauth_client.cpp:1085       privateKey names {{ref}}, which no variable ...
 *
 * This is a **snapshot, not a contract**. Nothing here fails if the C++ side
 * rewords a message - no cross-language guard is feasible, and the engine is
 * free to reword, since it answers MCP and curl clients as well as this UI. What
 * the test does hold is that every field name the engine currently emits comes
 * out as the label the form puts on that field. If a message changes, the worst
 * case degrades to today's behaviour: the raw identifier passes through.
 */

import { describe, it, expect } from "vitest";
import { OAUTH2_FIELD_LABELS, humanizeOAuth2Error } from "./oauth2-fields";

describe("humanizeOAuth2Error over the engine's own messages", () => {
	it.each([
		["accessTokenUrl must be an http(s) URL", "Access token URL must be an http(s) URL"],
		["clientId is required", "Client ID is required"],
		["Unsupported grantType: password", "Unsupported Grant type: password"],
		[
			"authorizationUrl and clientId are required",
			"Authorization URL and Client ID are required",
		],
		["callbackUrl is required for embedded mode", "Callback URL is required for embedded mode"],
		[
			"subject is required for the jwt_bearer grant",
			"Subject is required for the JWT bearer grant",
		],
		[
			"assertionAudience is required for the jwt_bearer grant",
			"Assertion audience is required for the JWT bearer grant",
		],
		[
			"privateKey names {{signing_key}}, which no variable in scope defines",
			"Private key names {{signing_key}}, which no variable in scope defines",
		],
		[
			"assertionLifetimeSeconds must be a number of seconds",
			"Assertion lifetime must be a number of seconds",
		],
		[
			"privateKeyFile '/nonexistent/key.pem' was not picked on this machine and is not under an allowed folder - pick it again, or allow its folder in Settings",
			"Private key file '/nonexistent/key.pem' was not picked on this machine and is not under an allowed folder - pick it again, or allow its folder in Settings",
		],
		[
			"privateKeyFile '/k.pem' cannot be read: permission denied",
			"Private key file '/k.pem' cannot be read: permission denied",
		],
		[
			"the jwt_bearer grant needs exactly one of privateKey and privateKeyFile",
			"the JWT bearer grant needs exactly one of Private key and Private key file",
		],
		[
			"Cannot sign the jwt_bearer assertion (check signingAlgorithm, keyId and privateKey): not a PEM private key",
			"Cannot sign the JWT bearer assertion (check Signing algorithm, Key ID and Private key): not a PEM private key",
		],
		[
			"Cannot sign the jwt_bearer assertion (check signingAlgorithm, keyId and privateKeyFile): not a PEM private key",
			"Cannot sign the JWT bearer assertion (check Signing algorithm, Key ID and Private key file): not a PEM private key",
		],
	])("relabels %j", (engineMessage, expected) => {
		expect(humanizeOAuth2Error(engineMessage)).toBe(expected);
	});

	it("leaves a message naming no config field untouched", () => {
		// The engine emits this one too, and it names nothing the form labels.
		expect(humanizeOAuth2Error("Couldn't bind a local callback port")).toBe(
			"Couldn't bind a local callback port"
		);
	});

	it("passes a provider's own error through", () => {
		// A 401 body from the IdP is relayed as-is; it is the provider speaking,
		// and rewriting its vocabulary would misattribute the error to Vayu.
		const provider = "invalid_client: Client authentication failed";
		expect(humanizeOAuth2Error(provider)).toBe(provider);
	});

	it("does not rewrite a field name embedded in a longer identifier", () => {
		expect(humanizeOAuth2Error("clientIdentifier is unknown")).toBe(
			"clientIdentifier is unknown"
		);
	});
});

describe("a member that is another's prefix", () => {
	it("relabels privateKeyFile whole, never as Private key plus a stray File", () => {
		// FIELD_PATTERN lists privateKey before privateKeyFile; the trailing \b is what
		// keeps that order from mattering.
		const out = humanizeOAuth2Error("privateKeyFile and privateKey differ");
		expect(out).toBe("Private key file and Private key differ");
		expect(out).not.toContain("keyFile");
	});

	it("leaves a provider's own keyIdentifier word alone", () => {
		expect(humanizeOAuth2Error("keyIdentifier is unknown")).toBe("keyIdentifier is unknown");
	});

	it("leaves a bare jwt_bearer the provider wrote untouched", () => {
		expect(humanizeOAuth2Error("unsupported_grant_type: jwt_bearer")).toBe(
			"unsupported_grant_type: jwt_bearer"
		);
	});
});

describe("the registry", () => {
	it("holds only fields the engine names in an error", () => {
		// Every extra key would be a label nothing reads - the "written but never
		// read" defect. Adding one means an engine message started naming it.
		expect(Object.keys(OAUTH2_FIELD_LABELS).sort()).toEqual([
			"accessTokenUrl",
			"assertionAudience",
			"assertionLifetimeSeconds",
			"authorizationUrl",
			"callbackUrl",
			"clientId",
			"grantType",
			"keyId",
			"privateKey",
			"privateKeyFile",
			"signingAlgorithm",
			"subject",
		]);
	});
});
