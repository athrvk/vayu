/**
 * Copyright (c) 2026 Atharva Kusumbia
 *
 * This source code is licensed under the Apache 2.0 license found in the
 * LICENSE file in the "app" directory of this source tree.
 */

/**
 * One `pm.sendRequest` a script made (#3633): a summary row expanding into the exchange, drawn by
 * the Console in its summary line's place and by the Setup / teardown card under a lifecycle row.
 * Built from the per-concern primitives, not `UnifiedResponseViewer`, which tabs each body and
 * header list apart, never shows sent header lines and pins panels at 500px, where a script request
 * wants both bodies, both header lists and the timing in one short stack. The engine masks the
 * record by header name and auth parameter where it builds it (a `<redacted>` header is its word);
 * a secret *variable* spliced into the URL, a header value or the body is still in the text, so the
 * request half is drawn through the `masker` the host passes (#4057), and so is each redirect hop's
 * URL and header values, which a redirect to a URL carrying the value has echoed, and the final
 * response's own header values (#4016) and body (#4147; a base64 body by its bytes, a body storage
 * cut at its tail too), and the call's error text. The row holds no provider, so the host owns
 * which variables are in scope.
 */

import { useMemo, useState } from "react";
import { ChevronDown, ChevronRight } from "lucide-react";

import { Button, Card, Collapsible, CollapsibleContent, Eyebrow } from "@/components/ui";
import { formatLatency } from "@/lib/format-number";
import { cn } from "@/lib/utils";
import { responseHeadFromTrace } from "@/modules/request-builder/utils/restore-response";
import {
	maskReceivedHeaders,
	maskRedirectHops,
	maskSentHeaders,
	maskDrawnText,
	maskResponseBodyFields,
	maskStoredText,
	type SecretMasker,
} from "@/modules/request-builder/utils/secret-display";
import type { ScriptRequestRecord } from "@/types/domain";

import { Callout } from "../Callout";
import { MethodBadge } from "../MethodBadge";
import { TruncatedText } from "../TruncatedText";
import { BodyBand } from "./BodyBand";
import { CompactHeadersViewer } from "./HeadersViewer";
import { RedirectHops } from "./RedirectHops";
import { StatusCodeBadge } from "./StatusCodeBadge";
import TimingPhaseTiles from "./TimingPhaseTiles";
import { phasesFromTrace } from "./timing-phases";

/** `error_type` and `error_message` as one line; empty when the call did not fail. */
function scriptRequestError(record: ScriptRequestRecord): string {
	return [record.error_type, record.error_message].filter(Boolean).join(": ");
}

export interface ScriptRequestRowProps {
	record: ScriptRequestRecord;
	/** Hides the secret variables in the request, the response and the error; absent draws them as stored. */
	masker?: SecretMasker;
	className?: string;
}

export function ScriptRequestRow({ record, masker, className }: ScriptRequestRowProps) {
	const [open, setOpen] = useState(false);
	const Chevron = open ? ChevronDown : ChevronRight;
	const method = record.request.method || "GET";
	const url = masker ? masker.apply(record.request.url || "") : record.request.url || "";
	// A transport failure's message names the host it could not reach, which a script may have
	// built from a secret variable (#4170). `error_type` is the engine's code and is drawn as is.
	const error = maskDrawnText(masker, scriptRequestError(record));

	return (
		<Collapsible open={open} onOpenChange={setOpen} className={cn("min-w-0", className)}>
			<Button
				type="button"
				variant="listRow"
				onClick={() => setOpen(!open)}
				aria-expanded={open}
				className="min-w-0 gap-2 rounded-md px-1 py-0.5 font-mono text-xs font-normal hover:bg-accent"
			>
				<Chevron aria-hidden="true" className="size-icon-sm text-muted-foreground" />
				<MethodBadge method={method} />
				<TruncatedText className="min-w-0 flex-1 text-foreground">{url}</TruncatedText>
				<StatusCodeBadge status={record.status} statusText={record.statusText} />
				{error && (
					<TruncatedText className="max-w-[40%] min-w-0 text-destructive-text">
						{record.error_type || error}
					</TruncatedText>
				)}
				<span className="shrink-0 tabular-nums text-muted-foreground">
					{formatLatency(record.totalMs)}
				</span>
			</Button>
			<CollapsibleContent className="mt-1 mb-2">
				<ScriptRequestDetail record={record} url={url} error={error} masker={masker} />
			</CollapsibleContent>
		</Collapsible>
	);
}

/**
 * The expansion, a `Card` of its own so it declares the surface its rules read on, nesting in the
 * Console's sunken slab as well as a card.
 */
function ScriptRequestDetail({
	record,
	url,
	error,
	masker,
}: {
	record: ScriptRequestRecord;
	/** Already masked, as the summary row draws it. */
	url: string;
	error: string;
	masker?: SecretMasker;
}) {
	const { request } = record;
	const sentHeaders = {
		requestHeaders: request.sentHeaders || request.headers || {},
		requestHeaderLines: request.sentHeaderLines,
	};
	const { requestHeaders = {}, requestHeaderLines } = masker
		? maskSentHeaders(masker, sentHeaders)
		: sentHeaders;
	const requestBody = masker
		? maskStoredText(masker, request.body ?? "", request.bodyTruncated)
		: request.body;
	// Memoized: a base64 body decodes to fresh bytes each call, and an image preview keyed on them
	// would mint an object URL per render.
	const response = useMemo(
		() => (record.response ? responseHeadFromTrace(record.response) : undefined),
		[record.response]
	);
	const hops = useMemo(
		() => (masker ? maskRedirectHops(masker, response?.redirects) : response?.redirects),
		[masker, response]
	);
	const received = useMemo(() => {
		const stored = { headers: response?.headers ?? {}, headerLines: response?.headerLines };
		return masker ? maskReceivedHeaders(masker, stored) : stored;
	}, [masker, response]);
	// Once per body: the bytes above are decoded once, and the masked copy keeps them when nothing
	// matched, so the image preview inside `BodyBand` keeps its object URL across renders.
	const responseBody = useMemo(
		() =>
			response &&
			maskResponseBodyFields(
				masker,
				{ body: response.body, bodyRaw: response.bodyRaw, rawBytes: response.rawBytes },
				response.bodyCapped || response.bodyTruncated
			),
		[masker, response]
	);
	const phases = phasesFromTrace(record);

	return (
		<Card pad="sm" className="space-y-3 font-sans shadow-none">
			<p className="font-mono text-xs break-all text-foreground">{url}</p>
			{error && (
				<Callout severity="blocking">
					<span className="font-mono break-all">{error}</span>
				</Callout>
			)}

			<CompactHeadersViewer
				headers={requestHeaders}
				headerLines={requestHeaderLines}
				title="Request headers"
			/>
			{requestBody ? (
				<BodyBand
					title="Request body"
					body={requestBody}
					headers={requestHeaders}
					truncatedFrom={request.bodyTruncated ? request.bodyBytes : undefined}
				/>
			) : null}

			{response && (
				<>
					<RedirectHops hops={hops} />
					<CompactHeadersViewer
						headers={received.headers}
						headerLines={received.headerLines}
						title="Response headers"
					/>
					{responseBody && (response.bodyRaw || response.rawBytes) && (
						<BodyBand
							title="Response body"
							body={responseBody.body}
							bodyRaw={responseBody.bodyRaw}
							rawBytes={responseBody.rawBytes}
							headers={received.headers}
							truncatedFrom={response.bodyTruncated ? response.bodyBytes : undefined}
						/>
					)}
				</>
			)}

			{phases.length > 0 && (
				<div className="space-y-1">
					<Eyebrow>Timing</Eyebrow>
					<TimingPhaseTiles phases={phases} />
				</div>
			)}
		</Card>
	);
}
