/**
 * Copyright (c) 2026 Atharva Kusumbia
 *
 * This source code is licensed under the Apache 2.0 license found in the
 * LICENSE file in the "app" directory of this source tree.
 */

/**
 * AuthFields - the one editor for a concrete {@link EditableAuth}.
 *
 * None / Bearer / Basic / API Key were implemented twice, independently: once in
 * the request builder's `AuthPanel` and once in the collection `AuthTab`. Only
 * OAuth 2.0 was shared, through `OAuth2Form` - which was built host-agnostic
 * precisely so both sides could use it, and then applied to one mode out of
 * five. This is that pattern finished: the field groups live here, the host
 * injects the text input it wants (variable-aware in the builder, plain in the
 * collection editor), and oauth2 still goes to `OAuth2Form`.
 *
 * Because both hosts now hold the domain `RequestAuth` shape, there is nothing
 * to translate at the boundary - the component reads `mode` and `in`, the same
 * words the engine and the database use.
 *
 * Three presentation differences existed that nobody chose; each is settled here
 * once: the builder explained where credentials land and the collection editor
 * did not (it explains, on both); the collection editor highlighted `{{var}}` on
 * a plain input while the builder used the full token editor (the default input
 * keeps the highlight, the builder still injects the token editor); and "Add to"
 * was a `Select` on one side and a hand-rolled button group on the other (it is
 * the `Select` - a hand-rolled copy of a primitive never receives the
 * primitive's fixes).
 */

import { Lock } from "lucide-react";
import {
	Card,
	Input,
	SecretInput,
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "@/components/ui";
import { OAuth2Form } from "../OAuth2Form";
import { LabelledField as Field } from "../LabelledField";
import { cn } from "@/lib/utils";
import type { AuthFieldsProps, AuthTextInput, EditableAuth } from "./types";

/**
 * Plain-input fallback for a host that injects nothing. It keeps the `{{var}}`
 * accent the collection editor had - the affordance survived the consolidation
 * even though the full token editor did not follow it here.
 */
const PlainTextInput: AuthTextInput = ({ id, describedBy, value, onChange, placeholder, type }) =>
	type === "password" ? (
		<SecretInput
			id={id}
			aria-describedby={describedBy}
			value={value}
			onChange={onChange}
			placeholder={placeholder}
		/>
	) : (
		<Input
			id={id}
			aria-describedby={describedBy}
			value={value}
			onChange={(e) => onChange(e.target.value)}
			placeholder={placeholder}
			className={cn("font-mono", value.includes("{{") && "text-variable")}
		/>
	);

/** `Authorization: Bearer <token>` and friends, in the one treatment. */
function SentAs({ children }: { children: React.ReactNode }) {
	return (
		<p className="text-sm text-muted-foreground">
			Sent as <code className="bg-muted px-1 rounded-md font-mono text-xs">{children}</code>
		</p>
	);
}

/**
 * @p value with @p patch applied and without the `postman` source an import
 * may have attached. The source is the Postman block the auth came from,
 * credentials included; once a field is edited it no longer describes the
 * auth, and re-sending it would keep the replaced credential in the stored
 * row. The engine drops a stale source at the write too
 * (`without_stale_postman_source`); this keeps the editor from sending one.
 */
function edited<T extends EditableAuth>(value: T, patch: Partial<T>): T {
	const { postman: _source, ...own } = value as T & { postman?: unknown };
	return { ...own, ...patch } as T;
}

export default function AuthFields({
	value,
	onChange,
	noAuthDescription,
	TextInput = PlainTextInput,
	resolveString,
	resolveKey,
	variables,
	deferredNames,
	collectionId,
}: AuthFieldsProps) {
	// `noauth` is the collection-only terminal form of "none" (it stops the
	// inheritance walk instead of being stepped over). Neither has fields; the
	// host's `noAuthDescription` is what tells the two apart.
	if (value.mode === "none" || value.mode === "noauth") {
		return (
			<Card className="p-6 text-center">
				<Lock className="w-5 h-5 mx-auto mb-2 text-subtle-foreground" />
				<div className="text-sm text-muted-foreground">{noAuthDescription}</div>
			</Card>
		);
	}

	if (value.mode === "bearer") {
		return (
			<div className="space-y-4">
				<SentAs>Authorization: Bearer &lt;token&gt;</SentAs>
				<Field label="Token">
					{(c) => (
						<TextInput
							{...c}
							value={value.token}
							onChange={(token) => onChange(edited(value, { token }))}
							placeholder="Bearer token or {{variable}}"
							type="password"
						/>
					)}
				</Field>
			</div>
		);
	}

	if (value.mode === "basic") {
		return (
			<div className="space-y-4">
				<SentAs>Authorization: Basic &lt;base64&gt;</SentAs>
				<div className="grid grid-cols-2 gap-4">
					<Field label="Username">
						{(c) => (
							<TextInput
								{...c}
								value={value.username}
								onChange={(username) => onChange(edited(value, { username }))}
								placeholder="Username or {{variable}}"
							/>
						)}
					</Field>
					<Field label="Password">
						{(c) => (
							<TextInput
								{...c}
								value={value.password}
								onChange={(password) => onChange(edited(value, { password }))}
								placeholder="Password"
								type="password"
							/>
						)}
					</Field>
				</div>
			</div>
		);
	}

	if (value.mode === "apikey") {
		return (
			<div className="space-y-4">
				<p className="text-sm text-muted-foreground">
					The API key will be added as a{" "}
					{value.in === "header" ? "header" : "query parameter"}.
				</p>

				{/* A header key rides a redirect to the next host: the engine drops only
				    Authorization and Cookie there (issue #2476). A query key is part
				    of the URL sent, and a redirect continues at whatever `Location`
				    names, so the note is the header's alone. */}
				{value.in === "header" && (
					<p className="text-sm text-muted-foreground">
						If the server redirects, this key is sent to whichever host the redirect
						leads to. Turn off Follow redirects in the request's Settings to prevent
						that.
					</p>
				)}

				<Field label="Add to">
					{(c) => (
						<Select
							value={value.in}
							onValueChange={(next: "header" | "query") =>
								onChange(edited(value, { in: next }))
							}
						>
							{/* `w-[12rem]`, not `w-48`: the trigger holds a fixed option
						    label ("Query params"), a text measure, and `w-48` rides
						    `--spacing`, which narrowed it below the label's width at
						    the Default density. No named container-scale step sits
						    this low (the scale starts at `3xs`/16rem), so this is a
						    literal rem value instead - the same reasoning as the
						    toast's `w-xs`, at a size the scale does not cover. */}
							<SelectTrigger id={c.id} className="w-[12rem]">
								<SelectValue />
							</SelectTrigger>
							<SelectContent>
								<SelectItem value="header">Header</SelectItem>
								<SelectItem value="query">Query params</SelectItem>
							</SelectContent>
						</Select>
					)}
				</Field>

				<div className="grid grid-cols-2 gap-4">
					<Field label="Key name">
						{(c) => (
							<TextInput
								{...c}
								value={value.key}
								onChange={(key) => onChange(edited(value, { key }))}
								placeholder="X-API-Key"
							/>
						)}
					</Field>
					<Field label="Value">
						{(c) => (
							<TextInput
								{...c}
								value={value.value}
								onChange={(v) => onChange(edited(value, { value: v }))}
								placeholder="{{api_key}}"
								type="password"
							/>
						)}
					</Field>
				</div>
			</div>
		);
	}

	if (value.mode === "oauth2") {
		return (
			<OAuth2Form
				value={value.config}
				onChange={(config) => onChange(edited(value, { config }))}
				resolveString={resolveString}
				resolveKey={resolveKey}
				variables={variables}
				deferredNames={deferredNames}
				collectionId={collectionId}
				TextInput={TextInput}
			/>
		);
	}

	/*
	 * digest/aws/ntlm/hawk/oauth1/edgegrid/jwt. The engine cannot resolve them, so
	 * there are no fields to render and the request goes out without auth - but
	 * they are never collapsed to "none" either: the host names the stored mode
	 * and warns that Vayu does not send it, and the config rides along untouched
	 * in `value` so a save returns exactly what was loaded.
	 */
	return null;
}
