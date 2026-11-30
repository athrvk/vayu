/**
 * Copyright (c) 2026 Atharva Kusumbia
 *
 * This source code is licensed under the Apache 2.0 license found in the
 * LICENSE file in the "app" directory of this source tree.
 */

/**
 * The Import dialog's MCP server tab (#3843): where a live server is, what to send it, and which of
 * its primitives to list. Controlled: the dialog owns the state, because a tab switch must leave the
 * entered values in place. Closing the dialog clears them, the token included; a Cancel leaves the
 * form as typed and a Dismissed preview returns it minus the token (`withoutSecrets`). The token
 * lives in this state and nowhere else - no store, no query key, no log.
 *
 * The server is signed in to with a static bearer token or an OAuth sign-in at Connect (#3983).
 * The sign-in opens the system browser through the desktop bridge, so without `electronAPI` the
 * option is off and says why.
 */

import type { KeyboardEvent } from "react";
import {
	Button,
	Checkbox,
	DisabledHint,
	Input,
	Label,
	LabelSwap,
	SecretInput,
	ToggleGroup,
	ToggleGroupItem,
} from "@/components/ui";
import KeyValueEditor from "@/components/shared/KeyValueEditor";
import { isCommitEnter } from "@/lib/keyboard";
import {
	canConnectMcp,
	MCP_AUTH_LABELS,
	mcpSignInAvailable,
	type McpAuthChoice,
	type McpFormState,
	type McpPrimitive,
} from "./import-mcp";

const PRIMITIVES: readonly { key: McpPrimitive; label: string }[] = [
	{ key: "tools", label: "Tools" },
	{ key: "resources", label: "Resources" },
	{ key: "prompts", label: "Prompts" },
];

interface ImportMcpFormProps {
	form: McpFormState;
	onChange: (form: McpFormState) => void;
	onConnect: () => void;
	/** A connect is in flight: every field is held, as the URL tab holds its box. */
	busy: boolean;
}

const OAUTH_NEEDS_DESKTOP = "OAuth sign-in needs the Vayu desktop app.";
const CONNECT_NEEDS_PRIMITIVE = "Tick Tools, Resources or Prompts to connect.";

export function ImportMcpForm({ form, onChange, onConnect, busy }: ImportMcpFormProps) {
	const desktop = mcpSignInAvailable();
	const connectable = canConnectMcp(form);
	// A blank URL is the one obvious reason to be off; the unticked case is the one that is not.
	const connectReason =
		!connectable && form.url.trim() !== "" && !busy && CONNECT_NEEDS_PRIMITIVE;
	const commitOnEnter = (e: KeyboardEvent<HTMLInputElement>) => {
		if (isCommitEnter(e) && connectable && !busy) onConnect();
	};

	return (
		<div className="space-y-4">
			<div className="space-y-1.5">
				<Label htmlFor="import-mcp-url" className="text-xs">
					Server URL
				</Label>
				<div className="flex gap-2">
					<Input
						id="import-mcp-url"
						value={form.url}
						onChange={(e) => onChange({ ...form, url: e.target.value })}
						onKeyDown={commitOnEnter}
						placeholder="https://mcp.example.com/mcp"
						className="flex-1"
						disabled={busy}
					/>
					<DisabledHint reason={connectReason}>
						<Button onClick={onConnect} disabled={!connectable || busy}>
							<LabelSwap
								label={busy ? "Connecting…" : "Connect"}
								states={["Connect", "Connecting…"]}
							/>
						</Button>
					</DisabledHint>
				</div>
				<p className="text-label text-muted-foreground">
					A key in the query string is saved with the collection.
				</p>
			</div>

			<div className="space-y-1.5">
				<span className="text-xs font-medium">Headers</span>
				<KeyValueEditor
					items={form.headers}
					onChange={(headers) => onChange({ ...form, headers })}
					keyPlaceholder="Name"
					valuePlaceholder="Value"
					readOnly={busy}
				/>
			</div>

			<div className="space-y-1.5">
				<span className="block text-xs font-medium">Authentication</span>
				<ToggleGroup
					size="sm"
					aria-label="Authentication"
					value={form.auth}
					// Radix clears the value when the active segment is pressed again; one is always on.
					onValueChange={(next) =>
						next && onChange({ ...form, auth: next as McpAuthChoice })
					}
					disabled={busy}
				>
					<ToggleGroupItem value="token">{MCP_AUTH_LABELS.token}</ToggleGroupItem>
					<DisabledHint reason={!desktop && OAUTH_NEEDS_DESKTOP}>
						<ToggleGroupItem value="oauth" disabled={!desktop}>
							{MCP_AUTH_LABELS.oauth}
						</ToggleGroupItem>
					</DisabledHint>
				</ToggleGroup>
				{form.auth === "token" ? (
					<>
						<Label htmlFor="import-mcp-token" className="sr-only">
							Bearer token (optional)
						</Label>
						<SecretInput
							id="import-mcp-token"
							value={form.token}
							onChange={(token) => onChange({ ...form, token })}
							onKeyDown={commitOnEnter}
							placeholder="Optional"
							disabled={busy}
						/>
					</>
				) : (
					<p className="text-label text-muted-foreground">
						Connect opens your browser to sign in. The collection keeps the sign-in
						settings, never the token.
					</p>
				)}
			</div>

			<fieldset className="flex flex-wrap items-center gap-x-4 gap-y-1 text-label text-muted-foreground">
				<legend className="sr-only">Import from the server</legend>
				{PRIMITIVES.map(({ key, label }) => (
					<label key={key} className="flex w-fit items-center gap-1.5">
						<Checkbox
							className="size-target"
							checked={form.include[key]}
							disabled={busy}
							onChange={(e) =>
								onChange({
									...form,
									include: { ...form.include, [key]: e.target.checked },
								})
							}
						/>
						{label}
					</label>
				))}
			</fieldset>
		</div>
	);
}
