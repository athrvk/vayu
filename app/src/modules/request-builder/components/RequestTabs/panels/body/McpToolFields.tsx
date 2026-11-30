/**
 * Copyright (c) 2026 Atharva Kusumbia
 *
 * This source code is licensed under the Apache 2.0 license found in the
 * LICENSE file in the "app" directory of this source tree.
 */

/**
 * What an `mcp` body adds to the raw JSON pane (#3762): the tool a `tools/call` names, and a note
 * on the headers the engine writes.
 *
 * **The headers are the engine's; this panel derives none.** `Accept`, `MCP-Protocol-Version`,
 * `Mcp-Method`, `Mcp-Name` and `Mcp-Param-*` are derived at send from the outgoing bytes, in the
 * one builder every client shares, and reported on the response as sent headers. A list here would
 * be a second reader that drifts, so the note says where to look.
 *
 * The tool exists for `Mcp-Param-*`: the engine mirrors each argument its `inputSchema` marks
 * `x-mcp-header`. Without a stored tool none is sent, which the note says then, as nothing else
 * would, and likewise when the body calls a different tool than the stored one (#4035). Fields are
 * typed by hand; importing an MCP server will fill them (#3765). The output schema is the one input
 * the engine never reads: the builder uses it to prefill an `assert.jsonschema` for
 * `structuredContent` (#3806). It sits by the input schema because `tools/list` states both and an
 * edit of either must keep the other. The schema editor is not a native control, so
 * `LabelledField`'s `<label for>` cannot name it; label and error reach it through a named group,
 * as in `GenericElementForm`'s map field.
 */

import { useState } from "react";
import { CodeEditor, Input } from "@/components/ui";
import { Callout } from "@/components/shared/Callout";
import { FieldError } from "@/components/shared/FieldError";
import { LabelledField } from "@/components/shared/LabelledField";
import { joinDescribedBy } from "@/lib/described-by";
import type { McpTool } from "@/types";
import { requestModelPath, type EditorPane } from "../../../../utils/editor-models";
import {
	calledTool,
	describes,
	fieldsOf,
	readFields,
	type McpToolFields as Fields,
} from "./mcp-tool";

export interface McpToolFieldsProps {
	/** The tool the request stores, or undefined when it stores none. */
	tool: McpTool | undefined;
	onToolChange: (tool: McpTool | undefined) => void;
	/** The body text, read for the tool a `tools/call` names. */
	body: string;
	requestId: string | null;
}

const NAME_ERROR_ID = "mcp-tool-name-error";
const SCHEMA_LABEL_ID = "mcp-tool-schema-label";
const SCHEMA_ERROR_ID = "mcp-tool-schema-error";
const OUTPUT_LABEL_ID = "mcp-tool-output-schema-label";
const OUTPUT_ERROR_ID = "mcp-tool-output-schema-error";

export default function McpToolFields({ tool, onToolChange, body, requestId }: McpToolFieldsProps) {
	const [fields, setFields] = useState<Fields>(() => fieldsOf(tool));
	const [seenTool, setSeenTool] = useState(tool);

	/*
	 * A request switch or external write moved the stored tool: take it unless the fields already
	 * describe it. Typing does not trip this, and a field the engine would refuse commits nothing,
	 * so it is held. The tool last seen is state, so a second render finds nothing new whatever
	 * shape was stored, and a stored tool the fields never describe cannot loop.
	 */
	if (tool !== seenTool) {
		setSeenTool(tool);
		if (!describes(fields, tool)) setFields(fieldsOf(tool));
	}

	const { nameError, schemaError, outputSchemaError } = readFields(fields, tool);
	const called = calledTool(body);
	const mismatched = tool !== undefined && called !== undefined && called !== tool.name;

	const edit = (next: Fields) => {
		setFields(next);
		const { tool: committed } = readFields(next, tool);
		// Only a change the engine would accept is stored; the fields keep the rest.
		if (!describes(next, tool)) onToolChange(committed);
	};

	return (
		<div className="flex flex-col gap-3">
			<Callout severity="info" title="MCP headers">
				Vayu&apos;s engine adds Accept, MCP-Protocol-Version, Mcp-Method, Mcp-Name and any
				Mcp-Param-* header when it sends, so none is typed here. They appear under the
				response&apos;s request headers.
				{!tool && " With no tool set, no Mcp-Param-* header is sent."}
				{mismatched &&
					` The body calls "${called}" and the tool is "${tool.name}", so no Mcp-Param-* header is sent.`}
			</Callout>

			<div className="grid gap-3 md:grid-cols-[minmax(12rem,16rem)_1fr]">
				<LabelledField
					label="MCP tool"
					hint="The tool a tools/call body names. Set it to mirror x-mcp-header arguments."
				>
					{({ id, describedBy }) => (
						<>
							<Input
								id={id}
								size="sm"
								value={fields.name}
								onChange={(e) => edit({ ...fields, name: e.target.value })}
								placeholder="execute_sql"
								aria-invalid={nameError ? true : undefined}
								aria-describedby={joinDescribedBy(
									describedBy,
									nameError ? NAME_ERROR_ID : undefined
								)}
							/>
							<FieldError id={NAME_ERROR_ID}>{nameError}</FieldError>
						</>
					)}
				</LabelledField>

				<div className="space-y-3">
					<SchemaEditor
						labelId={SCHEMA_LABEL_ID}
						errorId={SCHEMA_ERROR_ID}
						label="Input schema"
						ariaLabel="MCP tool input schema"
						modelName="mcp-input-schema"
						requestId={requestId}
						value={fields.schema}
						error={schemaError}
						onChange={(schema) => edit({ ...fields, schema })}
					/>
					<SchemaEditor
						labelId={OUTPUT_LABEL_ID}
						errorId={OUTPUT_ERROR_ID}
						label="Output schema"
						hint="What the tool's structuredContent conforms to. A new Assert JSON Schema element starts from it."
						ariaLabel="MCP tool output schema"
						modelName="mcp-output-schema"
						requestId={requestId}
						value={fields.outputSchema}
						error={outputSchemaError}
						onChange={(outputSchema) => edit({ ...fields, outputSchema })}
					/>
				</div>
			</div>
		</div>
	);
}

interface SchemaEditorProps {
	labelId: string;
	errorId: string;
	label: string;
	hint?: string;
	ariaLabel: string;
	/** The editor's model name; one per schema so the two never share an undo stack. */
	modelName: EditorPane;
	requestId: string | null;
	value: string;
	error: string | null;
	onChange: (value: string) => void;
}

function SchemaEditor({
	labelId,
	errorId,
	label,
	hint,
	ariaLabel,
	modelName,
	requestId,
	value,
	error,
	onChange,
}: SchemaEditorProps) {
	return (
		<div
			role="group"
			aria-labelledby={labelId}
			aria-describedby={error ? errorId : undefined}
			className="space-y-2"
		>
			<p id={labelId} className="text-sm font-medium leading-none">
				{label}
			</p>
			{hint && <p className="text-xs text-muted-foreground">{hint}</p>}
			<div className="h-28 overflow-hidden rounded-md border border-input">
				<CodeEditor
					height="100%"
					language="json"
					ariaLabel={ariaLabel}
					path={requestModelPath(requestId, modelName)}
					value={value}
					onChange={(v) => onChange(v ?? "")}
				/>
			</div>
			<FieldError id={errorId}>{error}</FieldError>
		</div>
	);
}
