/**
 * Copyright (c) 2026 Atharva Kusumbia
 *
 * This source code is licensed under the Apache 2.0 license found in the
 * LICENSE file in the "app" directory of this source tree.
 */

/**
 * A capture that carries a secret variable's value in its query, a header and its body (#4016), and
 * the base64 spelling of a body that does. Shared by the suites that assert each inbox surface
 * hides the value, so each reads the same fixture.
 */

import {
	NOT_SECRET,
	SECRET,
} from "@/components/shared/response-viewer/script-request-secrets.testkit";
import type { InboxCapture } from "@/types";

export const INBOX_URL = "http://127.0.0.1:4100/";

/** Base64 of @p text's UTF-8 bytes. */
export const base64Of = (text: string) =>
	btoa(String.fromCharCode(...new TextEncoder().encode(text)));

export function secretCapture(overrides: Partial<InboxCapture> = {}): InboxCapture {
	const body = `{"key":"${SECRET}","region":"${NOT_SECRET}"}`;
	return {
		id: 7,
		inboxId: "inbox_a",
		receivedAt: 1700000000000,
		method: "POST",
		path: "/hooks/orders",
		query: `key=${SECRET}&region=${NOT_SECRET}`,
		headers: { "X-Tenant-Key": SECRET, "X-Region": NOT_SECRET },
		body,
		bodyEncoding: "utf8",
		bodyBytes: body.length,
		bodyTruncated: false,
		remoteAddr: "127.0.0.1",
		...overrides,
	};
}
