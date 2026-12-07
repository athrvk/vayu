/**
 * Copyright (c) 2026 Atharva Kusumbia
 *
 * This source code is licensed under the Apache 2.0 license found in the
 * LICENSE file in the "app" directory of this source tree.
 */

/**
 * One captured request, through the shared viewer family. A capture is an exchange with no
 * response: `UnifiedResponseViewer` given a request alone reads it as the body's home (tab "Body",
 * panels sized to the card), and `CaptureRaw` prints the raw HTTP text. The same components as an
 * outbound request on purpose: a webhook you received should read like a request you sent.
 *
 * A base64 body (#3109) reaches the viewer as its decoded bytes, never as the base64 text, which
 * would read as a payload and is not one.
 *
 * A secret variable's value is hidden in everything the pane draws, the URL, the headers, the body
 * and the raw text (#4016), and in the path Copy for agent puts on the clipboard (#4180): a webhook
 * that carries a token the user stored as a secret is the common case. One masker for the pane, from
 * the `SentRequestScope` the tab mounts (the globals and the active environment: a capture names no
 * collection); under none the capture is drawn as stored.
 */

import { useMemo } from "react";
import { Inbox } from "lucide-react";
import { Badge } from "@/components/ui";
import {
	CopyForAgentButton,
	EmptyState,
	MethodBadge,
	UnifiedResponseViewer,
} from "@/components/shared";
import { captureReference } from "@/lib/agent-reference";
import type { RequestData } from "@/components/shared/response-viewer";
import { useSentRequestMasker } from "@/modules/request-builder/hooks/useSentRequestMasker";
import { maskSentHeaders, type SecretMasker } from "@/modules/request-builder/utils/secret-display";
import type { InboxCapture } from "@/types";
import { CaptureRaw } from "./CaptureRaw";
import {
	binaryBodyPlaceholder,
	captureBinaryBytes,
	captureUrl,
	maskCaptureBytes,
	maskCaptureText,
} from "./utils";

/** `headers` without any content-type, whatever its case. */
function withoutContentType(headers: Record<string, string>): Record<string, string> {
	return Object.fromEntries(
		Object.entries(headers).filter(([name]) => name.toLowerCase() !== "content-type")
	);
}

/**
 * The `UnifiedResponseViewer` request for a capture, with @p masker's secrets hidden in the URL,
 * the header values and the body. A base64 body is its decoded bytes, which the viewer draws as an
 * image or a "Binary data" pane; bytes that do not decode fall back to the Raw view's placeholder
 * line. `maskCaptureBytes` returns the same array when nothing matched, so an image's object URL,
 * keyed on the identity of `rawBytes`, is not rebuilt by masking.
 */
function viewerRequest(
	capture: InboxCapture,
	url: string,
	masker: SecretMasker | undefined
): RequestData {
	const headers = masker
		? (maskSentHeaders(masker, { requestHeaders: capture.headers }).requestHeaders ??
			capture.headers)
		: capture.headers;
	const head = { method: capture.method, url: maskCaptureText(masker, url), headers };
	if (capture.bodyEncoding !== "base64") {
		return {
			...head,
			body: maskCaptureText(masker, capture.body, capture.bodyTruncated),
		};
	}

	const bytes = captureBinaryBytes(capture);
	// Zero bytes is no body: `rawBytes` would draw "Binary data, 0 B" over it.
	if (bytes?.length === 0) return { ...head, body: "" };
	if (bytes) {
		const data = maskCaptureBytes(masker, bytes, capture.bodyTruncated);
		return { ...head, rawBytes: { data, isText: false } };
	}

	// The placeholder is text. The viewer keeps a declared image or PDF type
	// when there are no `rawBytes` and would draw it as a broken image, so the
	// type is left off: it describes bytes that are not here.
	return {
		...head,
		headers: withoutContentType(head.headers),
		body: binaryBodyPlaceholder(capture, undefined),
	};
}

interface CaptureDetailProps {
	capture: InboxCapture | null;
	inboxUrl: string;
}

export function CaptureDetail({ capture, inboxUrl }: CaptureDetailProps) {
	const masker = useSentRequestMasker();
	// Memoised because the viewer keys an image's object URL on the identity of
	// `rawBytes`, and a poll re-renders this with the same capture.
	const request = useMemo(
		() => (capture ? viewerRequest(capture, captureUrl(capture, inboxUrl), masker) : null),
		[capture, inboxUrl, masker]
	);

	if (!capture) {
		return (
			<EmptyState
				icon={Inbox}
				title="No request selected"
				description="Pick a capture to see its headers and body."
			/>
		);
	}

	const url = captureUrl(capture, inboxUrl);

	return (
		<div className="flex min-h-0 flex-1 flex-col gap-3 p-3">
			<div className="flex flex-wrap items-center gap-2">
				<MethodBadge method={capture.method} variant="badge" size="md" />
				<span className="font-mono text-xs text-muted-foreground break-all">
					{maskCaptureText(masker, url)}
				</span>
				<CopyForAgentButton
					reference={captureReference({
						...capture,
						path: maskCaptureText(masker, capture.path),
					})}
					label="Copy capture for agent"
				/>
				{capture.remoteAddr && (
					<span className="text-xs text-muted-foreground">from {capture.remoteAddr}</span>
				)}
				{/*
				 * A truncated body says so where the body is read, not only in the
				 * row: the stored bytes are a valid prefix, and a reader who does
				 * not know that is reading a payload the sender never sent.
				 */}
				{capture.bodyTruncated && (
					<Badge
						variant="chip"
						className="bg-status-warning-fill text-primary-foreground"
					>
						Truncated - {capture.bodyBytes} bytes received
					</Badge>
				)}
			</div>

			<UnifiedResponseViewer className="min-h-48 flex-1" request={request} />

			<CaptureRaw capture={capture} url={url} masker={masker} />
		</div>
	);
}
