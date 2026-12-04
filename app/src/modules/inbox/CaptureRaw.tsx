/**
 * Copyright (c) 2026 Atharva Kusumbia
 *
 * This source code is licensed under the Apache 2.0 license found in the
 * LICENSE file in the "app" directory of this source tree.
 */

/**
 * A capture's raw HTTP text, and the way out for a body that is not text. The engine spells a body
 * that is not valid UTF-8 as base64 (#3109); printing it would show a protobuf or a gzip as letters
 * that look like a payload and are not, so the Raw view says what the body is and its size, and
 * Download and Copy hand over the exact bytes the engine stored. A failed save is a toast; a
 * cancelled save dialog is not (#3246).
 *
 * A secret variable's value is hidden in the text drawn and in what Copy and Download hand over
 * (#4016): the file follows what is on screen, so the masked bytes, not the stored ones. The masker
 * is the pane's (`CaptureDetail`); with none the capture is as stored.
 */

import { useMemo } from "react";
import { Copy, Download } from "lucide-react";
import { Button } from "@/components/ui";
import { buildRawRequest } from "@/components/shared/response-viewer/utils";
import { useCopy } from "@/hooks/useCopy";
import { downloadBlob, saveFailedMessage } from "@/lib/download-text-file";
import {
	contentTypeOf,
	extensionForContentType,
} from "@/modules/request-builder/utils/response-bytes";
import { useToastStore } from "@/stores";
import type { SecretMasker } from "@/modules/request-builder/utils/secret-display";
import type { InboxCapture } from "@/types";
import {
	binaryBodyPlaceholder,
	captureBinaryBytes,
	maskCaptureBase64,
	maskCaptureBytes,
	maskCaptureText,
} from "./utils";

interface CaptureRawProps {
	capture: InboxCapture;
	/** The capture's URL as stored; the raw text is masked whole, after it is built. */
	url: string;
	masker?: SecretMasker;
}

const ACTION_CLASS = "h-control-sm gap-1.5 px-2 text-xs";

export function CaptureRaw({ capture, url, masker }: CaptureRawProps) {
	const { copy } = useCopy();
	const showToast = useToastStore((s) => s.showToast);
	const isBinary = capture.bodyEncoding === "base64";
	const bytes = useMemo(() => captureBinaryBytes(capture), [capture]);

	// The placeholder follows the head with no body argument: `buildRawRequest`
	// would add a Content-Length for the placeholder's own text.
	const stored = isBinary
		? `${buildRawRequest(capture.method, url, capture.headers)}${binaryBodyPlaceholder(capture, bytes?.length)}`
		: buildRawRequest(capture.method, url, capture.headers, capture.body);
	// Masked whole, after the join, so a value in the URL, a header or the body is found wherever
	// it sits.
	const raw = maskCaptureText(masker, stored, capture.bodyTruncated);

	const download = async () => {
		if (!bytes) return;
		const type = contentTypeOf(capture.headers) || "application/octet-stream";
		const fileName = `capture-${capture.id}.${extensionForContentType(type)}`;
		const saved = await downloadBlob(
			new Blob([maskCaptureBytes(masker, bytes, capture.bodyTruncated)], { type }),
			fileName
		);
		if (saved.outcome === "failed") {
			showToast(saveFailedMessage(fileName, saved), "error");
		}
	};

	return (
		<div className="flex min-h-0 flex-col gap-1">
			<div className="flex items-center gap-2">
				<span className="text-xs font-medium text-muted-foreground">Raw</span>
				{isBinary && (
					<>
						{bytes && (
							<Button
								variant="ghost"
								size="sm"
								className={ACTION_CLASS}
								onClick={() => void download()}
							>
								<Download className="size-icon-sm" aria-hidden="true" />
								Download body
							</Button>
						)}
						<Button
							variant="ghost"
							size="sm"
							className={ACTION_CLASS}
							onClick={() =>
								void copy(
									maskCaptureBase64(masker, capture.body, capture.bodyTruncated),
									"Body"
								)
							}
						>
							<Copy className="size-icon-sm" aria-hidden="true" />
							Copy as base64
						</Button>
					</>
				)}
			</div>
			<pre className="max-h-48 overflow-auto surface-sunken border border-rule rounded-md p-2 font-mono text-xs whitespace-pre-wrap break-all">
				{raw}
			</pre>
		</div>
	);
}
