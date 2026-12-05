/**
 * Copyright (c) 2026 Atharva Kusumbia
 *
 * This source code is licensed under the Apache 2.0 license found in the
 * LICENSE file in the "app" directory of this source tree.
 */

import type { ComponentType } from "react";
import type { OAuth2Config, VariableSupport } from "@/types";

/**
 * Text input the form renders for every string field. Injected so the request
 * builder can supply a variable-aware VariableInput while the collection editor
 * supplies a plain Input - the shared form stays agnostic.
 */
export type OAuth2TextInput = ComponentType<{
	/** The id the field's visible `<Label htmlFor>` points at. */
	id: string;
	/**
	 * That label's text. An input that names itself from something else (the
	 * variable-aware one falls back to its placeholder) passes it as its
	 * `aria-label`, which outranks the `<label for>`.
	 */
	label: string;
	/** The field's hint, for the rendered input's `aria-describedby` (`LabelledField`). */
	describedBy?: string;
	value: string;
	onChange: (value: string) => void;
	placeholder?: string;
	type?: "text" | "password";
}>;

export interface OAuth2FormProps {
	value: OAuth2Config;
	onChange: (next: OAuth2Config) => void;
	/** Resolves {{variables}} before a token request (defaults to identity). */
	resolveString?: (value: string) => string;
	/**
	 * The id of the entity this config belongs to - a request id, say.
	 *
	 * It identifies the *fields* for the resolved-value cache the form keeps, so
	 * a `{{$guid}}` in a credential answers the same thing after the host tab
	 * has been unmounted and remounted. Omit it where nothing resolves (a host
	 * that passes no `resolveString` has no dynamic values to hold still); see
	 * the note above `stableConfigField` in `resolve-config.ts`.
	 */
	resolveKey?: string;
	/**
	 * The names in `value` that a pre-request script may change (#2742), for the
	 * token row, which then reports no token state - see `TokenStatusRow`. Only a
	 * host that knows the request can ask the engine; the collection editor omits it.
	 */
	deferredNames?: readonly string[];
	/**
	 * The collection a `jwt_bearer` token request names so the engine can resolve
	 * the key's `{{variable}}` from the scopes a Send of this request reads (#3632).
	 * The active environment is read from the session. Omitted, a key held as a
	 * reference cannot be resolved for Get token, and the engine says so.
	 */
	collectionId?: string | null;
	/** The text input every string field renders; the host decides whether it is variable-aware. */
	TextInput: OAuth2TextInput;
	/**
	 * The variable scope the extra-parameter tables edit inside (the key/value
	 * table's own prop). Omitted, they resolve nothing and offer no `{{`
	 * autocomplete, like the collection editor's plain fields.
	 */
	variables?: VariableSupport;
}
