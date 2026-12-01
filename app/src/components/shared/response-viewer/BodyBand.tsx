/**
 * Copyright (c) 2026 Atharva Kusumbia
 *
 * This source code is licensed under the Apache 2.0 license found in the
 * LICENSE file in the "app" directory of this source tree.
 */

/**
 * A body in a short stack: the compact exchange of `ScriptRequestRow` and the Console's
 * `ExchangeView` (#4115), where `ResponseBody`'s editor, which fills its parent, has no height to
 * fill. {@link BodyBandFrame} is the eyebrow and the storage note over whatever the caller puts in
 * it, for a body the band cannot draw (the Console's note for one it never held); {@link BodyBand}
 * is the frame around the editor in a fixed band, so a long body scrolls inside its editor and the stack adds no scroller of its own.
 */

import type { ReactNode } from "react";

import { Eyebrow } from "@/components/ui";
import { formatBytes } from "@/lib/format-number";
import type { ResponseBytes } from "@/modules/request-builder/utils/response-bytes";

import ResponseBody from "./ResponseBody";

export function BodyBandFrame({
	title,
	truncatedFrom,
	children,
}: {
	title: string;
	/** The body's true size when storage kept only a prefix. */
	truncatedFrom?: number;
	children: ReactNode;
}) {
	return (
		<div className="space-y-1">
			<Eyebrow>{title}</Eyebrow>
			{truncatedFrom !== undefined && (
				<p className="text-xs text-muted-foreground">
					Truncated for storage. The full body was {formatBytes(truncatedFrom)}.
				</p>
			)}
			{children}
		</div>
	);
}

export function BodyBand({
	title,
	truncatedFrom,
	...body
}: {
	title: string;
	body: string;
	bodyRaw?: string;
	rawBytes?: ResponseBytes;
	headers: Record<string, string>;
	truncatedFrom?: number;
}) {
	return (
		<BodyBandFrame title={title} truncatedFrom={truncatedFrom}>
			<div className="h-48 overflow-hidden rounded-md border border-rule">
				<ResponseBody {...body} showModeToggle={false} />
			</div>
		</BodyBandFrame>
	);
}
