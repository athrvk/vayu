/**
 * Copyright (c) 2026 Atharva Kusumbia
 *
 * This source code is licensed under the Apache 2.0 license found in the
 * LICENSE file in the "app" directory of this source tree.
 */

/**
 * A body mode that needs `POST` moves a new request's method, and leaving the mode puts it back
 * (#1228, #4035). A new request is a `GET`. GraphQL-over-HTTP differs there: the document goes as
 * query parameters, not the JSON envelope, and a mutation may not be sent at all (an envelope body
 * on a `GET` is undefined by the specification, and the endpoint answered an unexplained `400`).
 * An MCP call over Streamable HTTP is a `POST`, and a `GET` is how a server opens its stream. The
 * engine sends a GraphQL `GET` the specification's way (`engine/src/http/graphql_body.cpp`); this
 * half keeps the mode from handing the user a transport they did not want.
 *
 * The mode moves the method as it moves a header (`utils/auto-header.ts`'s reversible side effect,
 * on the one field that is not a header row): only from `GET`, only to `POST`, only back to what it
 * replaced. A user-chosen method is never overridden and one chosen *since* never reverted,
 * `switchAutoHeader`'s "a row edited by hand is no longer ours". Ownership is
 * `Request.methodSource` (#1505, the gap #1481 closed for Content-Type and Accept), on the row so
 * it survives a reload; `MethodSelector` clears it on a hand pick, as retyping a marked header
 * clears `KeyValueEntry.source`. Not in the click handler, for `content-type.ts`'s jsdom reason.
 *
 * Both modes want the same `POST`, so moving between them hands the marker over and the method
 * stays put; bouncing through `GET` would be a rewrite nobody asked for. JSON-RPC is not a mode
 * here: it is not always a `POST`-only protocol.
 */

import type { HttpMethod, MethodSource } from "@/types";
import type { BodyMode } from "../../../../types";

/**
 * The marker each mode that needs `POST` writes. A mode absent here owns no method.
 */
const MODE_MARKER: Partial<Record<BodyMode, MethodSource>> = {
	graphql: "graphql",
	mcp: "mcp",
};

/**
 * The method these modes need: what every other client creates a GraphQL or MCP call as, and the
 * only one a mutation may use.
 */
export const POST_BODY_METHOD: HttpMethod = "POST";

/**
 * The one method this side effect replaces, the default: any other was chosen, and `PUT` on a
 * GraphQL or MCP endpoint is unusual, which is why it must survive.
 */
const REPLACEABLE_METHOD: HttpMethod = "GET";

export interface BodyModeMethodSwitch {
	/** The method for the new mode. The same one when nothing changed. */
	method: HttpMethod;
	/** The marker for the new mode, or undefined when this side effect owns nothing. */
	methodSource?: MethodSource;
}

/**
 * Set the method the new mode needs, or put back the one the old mode replaced.
 *
 * @param mode         The body mode being switched *to*.
 * @param method       The request's current method.
 * @param methodSource The request's current marker.
 *
 * Re-selecting the mode that holds the marker keeps it rather than re-deriving it, so a method
 * chosen since is not overwritten by a second visit.
 */
export function switchBodyModeMethod(
	mode: BodyMode,
	method: HttpMethod,
	methodSource: MethodSource | undefined
): BodyModeMethodSwitch {
	const wanted = MODE_MARKER[mode];
	if (wanted) return enterPostMode(wanted, method, methodSource);
	return leavePostMode(method, methodSource);
}

function enterPostMode(
	wanted: MethodSource,
	method: HttpMethod,
	methodSource: MethodSource | undefined
): BodyModeMethodSwitch {
	if (methodSource === wanted) return { method, methodSource: wanted };
	// The other mode's marker: still its `POST`, so the claim passes to this mode. A method moved
	// since is the user's, and falls through to the not-ours cases below.
	if (methodSource && method === POST_BODY_METHOD) return { method, methodSource: wanted };
	if (method !== REPLACEABLE_METHOD) return { method };
	return { method: POST_BODY_METHOD, methodSource: wanted };
}

function leavePostMode(
	method: HttpMethod,
	methodSource: MethodSource | undefined
): BodyModeMethodSwitch {
	// Revert only if the method is still the one the marker wrote, since a user who picked `PUT`
	// since means it. `MethodSelector` clears the marker on a hand pick, so this check matters for
	// a marker something else wrote (import), not trusted past what it wrote.
	if (!methodSource) return { method };
	if (method !== POST_BODY_METHOD) return { method };
	return { method: REPLACEABLE_METHOD };
}

/**
 * Whether a GraphQL body on this method travels in the URL: only for a `GET` the user chose or an
 * import wrote, since the mode switch moves a fresh `GET` away. So the Query header's notice
 * explains a transport, not an error (`GET` suits a query, not a mutation). No mode parameter: the
 * one caller renders only in GraphQL mode.
 */
export function sendsGraphQLInTheUrl(method: HttpMethod): boolean {
	return method === REPLACEABLE_METHOD;
}
