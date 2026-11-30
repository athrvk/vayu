/**
 * Copyright (c) 2026 Atharva Kusumbia
 *
 * This source code is licensed under the Apache 2.0 license found in the
 * LICENSE file in the "app" directory of this source tree.
 */

/**
 * The OAuth 2.0 config fields the **engine names in error prose**, and the label each one carries
 * on screen. The engine's messages are written against the JSON contract, which is right for an API
 * (`accessTokenUrl must be an http(s) URL` is exactly what an MCP client or a curl user needs) and
 * the wrong string in front of someone looking at a form field labelled **Access token URL**. Those
 * messages would reach the screen unaltered at every site that prints one (the token action in
 * `TokenStatusRow`, the `AUTH_FAILED` toasts in the request builder and `DesignRunView`, and the
 * Send error pane, `ClientErrorView`), so the renderer relabels on the way out, in one place,
 * rather than each site paraphrasing.
 *
 * Only the twelve fields that actually appear in an engine message are listed: `OAuth2Form` has
 * ~25, and registering the rest would add entries no code path ever reads, this codebase's most
 * repeated defect. Each key here is read by {@link humanizeOAuth2Error} and by the form's own
 * field label, except `privateKeyFile`: the form shows a chosen file in the Private key field, so
 * its label is only ever the error's. Six also name a missing field in the token status row.
 *
 * `subject` is an ordinary English word, so a provider's own prose that says "subject" comes out
 * capitalised: the price of naming the member the engine's `subject is required` refusal points at.
 * The provider's sentence is otherwise untouched.
 */

import type { OAuth2DiscoveredField } from "@/types";

/**
 * Label for each config field the engine can name. Source of truth: `OAuth2Form`
 * renders these, so an error and the field it points at cannot drift apart.
 */
export const OAUTH2_FIELD_LABELS = {
	grantType: "Grant type",
	authorizationUrl: "Authorization URL",
	accessTokenUrl: "Access token URL",
	callbackUrl: "Callback URL",
	clientId: "Client ID",
	subject: "Subject",
	assertionAudience: "Assertion audience",
	privateKey: "Private key",
	privateKeyFile: "Private key file",
	signingAlgorithm: "Signing algorithm",
	keyId: "Key ID",
	assertionLifetimeSeconds: "Assertion lifetime",
} as const;

export type OAuth2LabelledField = keyof typeof OAUTH2_FIELD_LABELS;

/**
 * The `discoverUrl` field's label (#3766), outside the registry because no engine message names
 * `discoverUrl`; its two readers are the form's field and the token row's missing-field sentence.
 */
export const DISCOVER_URL_LABEL = "Server URL";

/** Each member discovery can fill, as its form field is labelled. */
export const DISCOVERED_FIELD_LABELS: Record<OAuth2DiscoveredField, string> = {
	authorizationUrl: OAUTH2_FIELD_LABELS.authorizationUrl,
	accessTokenUrl: OAUTH2_FIELD_LABELS.accessTokenUrl,
	clientId: OAUTH2_FIELD_LABELS.clientId,
	resource: "Resource",
	scope: "Scope",
};

/** The `jwt_bearer` grant as `OAuth2Form`'s grant select labels it. */
export const JWT_BEARER_GRANT_LABEL = "JWT bearer";

// Whole words only, so `clientIdentifier` in a provider's own message survives, and
// `privateKey` cannot match inside `privateKeyFile`.
const FIELD_PATTERN = new RegExp(`\\b(${Object.keys(OAUTH2_FIELD_LABELS).join("|")})\\b`, "g");

// The grant's API value, in the three phrases the engine writes it ("for the jwt_bearer grant",
// "the jwt_bearer grant needs", "the jwt_bearer assertion"); a bare `jwt_bearer` is left alone.
const GRANT_PATTERN = /\bjwt_bearer(?= (?:grant|assertion)\b)/g;

/**
 * Rewrite the JSON field names in an engine (or provider) OAuth 2.0 error into
 * the labels the user sees, and the `jwt_bearer` grant value into the grant's label. Anything unrecognised passes through untouched, so a
 * provider's own `invalid_client` prose still reads as the provider's.
 */
export function humanizeOAuth2Error(message: string): string {
	return message
		.replace(FIELD_PATTERN, (field) => OAUTH2_FIELD_LABELS[field as OAuth2LabelledField])
		.replace(GRANT_PATTERN, JWT_BEARER_GRANT_LABEL);
}
