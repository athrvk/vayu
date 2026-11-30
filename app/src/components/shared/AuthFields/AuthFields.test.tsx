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
 * The shared auth field editor (issue #105).
 *
 * Bearer / Basic / API Key / None existed twice - once in the request builder's
 * `AuthPanel`, once in the collection `AuthTab` - and had already drifted in
 * three visible ways. These tests pin the consolidated behaviour: the domain
 * vocabulary on the wire out (`mode`, `in` - never `api-key` / `addTo`), the
 * injected text input, and the `{{var}}` accent the collection editor
 * contributed surviving in the default input.
 */

import { describe, it, expect, vi } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { TooltipProvider } from "@/components/ui";
import type { EditableAuth, AuthTextInput } from "./types";
import AuthFields from "./AuthFields";

function renderFields(value: EditableAuth, TextInput?: AuthTextInput) {
	const onChange = vi.fn();
	const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
	const result = render(
		<QueryClientProvider client={client}>
			<TooltipProvider>
				<AuthFields
					value={value}
					onChange={onChange}
					noAuthDescription="Nothing will be sent."
					TextInput={TextInput}
				/>
			</TooltipProvider>
		</QueryClientProvider>
	);
	return { ...result, onChange };
}

describe("AuthFields edits in the domain vocabulary", () => {
	it("writes apikey's location as `in`, not `addTo`", () => {
		// The builder's flat editor state called this `addTo`, and a mapper
		// renamed it on every boundary crossing. Both sides say `in` now; a
		// reintroduced rename fails here.
		const { onChange } = renderFields({
			mode: "apikey",
			key: "X-API-Key",
			value: "v",
			in: "header",
		});

		fireEvent.click(screen.getByRole("combobox"));
		fireEvent.click(screen.getByRole("option", { name: /Query Params/i }));

		expect(onChange).toHaveBeenCalledWith({
			mode: "apikey",
			key: "X-API-Key",
			value: "v",
			in: "query",
		});
	});

	it("keeps the rest of the object when one field changes", () => {
		const { onChange } = renderFields({ mode: "basic", username: "u", password: "p" });

		fireEvent.change(screen.getByPlaceholderText(/Username/i), {
			target: { value: "root" },
		});

		expect(onChange).toHaveBeenCalledWith({
			mode: "basic",
			username: "root",
			password: "p",
		});
	});

	it("drops an imported `postman` source once a field is edited", () => {
		// The source is the Postman block the auth was imported from, the
		// credential included. Spread along with an edit, it would keep the
		// replaced token in the stored row.
		const imported = {
			mode: "bearer",
			token: "live",
			postman: { type: "bearer", bearer: [{ key: "token", value: "live" }] },
		} as EditableAuth;
		const { onChange } = renderFields(imported);

		fireEvent.change(screen.getByPlaceholderText(/Bearer token or/i), {
			target: { value: "rotated" },
		});

		expect(onChange).toHaveBeenCalledWith({ mode: "bearer", token: "rotated" });
	});

	it("renders nothing for a mode the engine cannot resolve", () => {
		// digest/aws/ntlm have no fields, but they are never collapsed to "none"
		// either - the host names the stored mode, and the config rides along in
		// `value` untouched so a save returns exactly what was loaded.
		const { container } = renderFields({ mode: "digest", config: { username: "u" } });
		expect(container).toBeEmptyDOMElement();
	});
});

describe("AuthFields host parameterisation", () => {
	it("routes every text field through the injected input", () => {
		const Injected: AuthTextInput = ({ value, onChange, placeholder }) => (
			<input
				data-testid="injected"
				value={value}
				placeholder={placeholder}
				onChange={(e) => onChange(e.target.value)}
			/>
		);
		renderFields({ mode: "apikey", key: "k", value: "v", in: "header" }, Injected);

		// Key name and Value - the two text fields of the api-key group.
		expect(screen.getAllByTestId("injected")).toHaveLength(2);
	});

	it("accents {{variables}} in the default input, which the collection editor relies on", () => {
		// The collection tab used a plain Input with a `text-variable` class; the
		// builder used the full token editor. The default input keeps the accent
		// so the collection side lost nothing in the consolidation.
		renderFields({ mode: "basic", username: "{{user}}", password: "" });
		expect(screen.getByPlaceholderText(/Username/i).className).toContain("text-variable");
	});

	it("does not accent a literal value", () => {
		renderFields({ mode: "basic", username: "abc", password: "" });
		expect(screen.getByPlaceholderText(/Username/i).className).not.toContain("text-variable");
	});

	it("says where the credentials land, on both hosts", () => {
		// The builder explained this; the collection editor did not. One
		// presentation now, so the explanation reaches both.
		renderFields({ mode: "basic", username: "", password: "" });
		expect(screen.getByText(/Authorization: Basic/i)).toBeInTheDocument();
	});

	it("warns that a header API key follows a redirect to another host", () => {
		// The engine drops Authorization and Cookie on a cross-host redirect and
		// nothing else, so an API key in a header travels on (issue #2476).
		renderFields({ mode: "apikey", key: "X-Api-Key", value: "v", in: "header" });
		expect(screen.getByText(/redirect leads to/i)).toBeInTheDocument();
		expect(screen.getByText(/Turn off Follow redirects/i)).toBeInTheDocument();
	});

	it("keeps the redirect warning off a query API key, which is part of the URL sent", () => {
		renderFields({ mode: "apikey", key: "api_key", value: "v", in: "query" });
		expect(screen.queryByText(/redirect/i)).not.toBeInTheDocument();
	});

	it("keeps the redirect warning off modes whose credential is Authorization", () => {
		// The engine's redirect handling drops Authorization, so the sentence
		// would be false for bearer and basic.
		const { unmount } = renderFields({ mode: "bearer", token: "t" });
		expect(screen.queryByText(/redirect/i)).not.toBeInTheDocument();
		unmount();
		renderFields({ mode: "basic", username: "u", password: "p" });
		expect(screen.queryByText(/redirect/i)).not.toBeInTheDocument();
	});

	it("uses the host's own words for No Auth", () => {
		// A request sends nothing; a collection hands nothing down. Different
		// statements, one empty state.
		renderFields({ mode: "none" });
		expect(screen.getByText("Nothing will be sent.")).toBeInTheDocument();
	});
});

describe("AuthFields masks the credential fields", () => {
	it("masks the bearer token and reveals it on request", () => {
		renderFields({ mode: "bearer", token: "tok-123" });
		const input = screen.getByPlaceholderText(/Bearer token/i);
		expect(input).toHaveAttribute("type", "password");
		fireEvent.click(screen.getByRole("button", { name: /Show value/i }));
		expect(input).toHaveAttribute("type", "text");
	});

	it("masks the API key value but not the key name", () => {
		renderFields({ mode: "apikey", key: "X-API-Key", value: "sekret", in: "header" });
		expect(screen.getByPlaceholderText("{{api_key}}")).toHaveAttribute("type", "password");
		expect(screen.getByPlaceholderText("X-API-Key")).not.toHaveAttribute("type", "password");
	});
});

/**
 * `<Label>` as a bare sibling named nothing: a screen reader announced each
 * field by its placeholder, or a picker as a bare "combo box" (#3498). Dropping
 * the `htmlFor`/`id` pair in `LabelledField` fails these.
 */
describe("AuthFields links each label to its control", () => {
	it("bearer", () => {
		renderFields({ mode: "bearer", token: "t" });
		expect(screen.getByLabelText("Token")).toBeInTheDocument();
	});

	it("basic", () => {
		renderFields({ mode: "basic", username: "u", password: "p" });
		expect(screen.getByLabelText("Username")).toBeInTheDocument();
		expect(screen.getByLabelText("Password")).toBeInTheDocument();
	});

	it("apikey, picker included", () => {
		renderFields({ mode: "apikey", key: "k", value: "v", in: "header" });
		expect(screen.getByRole("combobox", { name: "Add to" })).toBeInTheDocument();
		expect(screen.getByLabelText("Key name")).toBeInTheDocument();
		expect(screen.getByLabelText("Value")).toBeInTheDocument();
	});

	it("hands an injected input the id its label points at, and the label's text", () => {
		const Injected: AuthTextInput = ({ id, label, value }) => (
			<input id={id} data-label={label} value={value} readOnly />
		);
		renderFields({ mode: "bearer", token: "t" }, Injected);

		const field = screen.getByLabelText("Token");
		expect(field.getAttribute("data-label")).toBe("Token");
	});

	it("gives two fields two ids", () => {
		renderFields({ mode: "basic", username: "u", password: "p" });
		expect(screen.getByLabelText("Username")).not.toBe(screen.getByLabelText("Password"));
	});
});

describe("AuthFields describes an OAuth 2.0 field by its hint", () => {
	it("through its own default text input, the one the collection editor uses", () => {
		renderFields({
			mode: "oauth2",
			config: {
				grantType: "authorization_code",
				accessTokenUrl: "https://idp.test/token",
				clientId: "cid",
			},
		});
		expect(screen.getByLabelText("Callback URL")).toHaveAccessibleDescription(
			"Leave blank to use an automatic loopback redirect."
		);
	});
});
