/**
 * Copyright (c) 2026 Atharva Kusumbia
 *
 * This source code is licensed under the Apache 2.0 license found in the
 * LICENSE file in the "app" directory of this source tree.
 */

/**
 * The Response pane's eye. The pane hides a secret variable's value wherever the exchange holds it
 * (#4147), and a token endpoint's reply is that value the moment a script stores it, so the reader
 * needs a way to see it here.
 *
 * Every tab masks against the `SentRequestScope` above it, so revealing is one scope that declares
 * no variables, over the whole pane: Body, Raw, Headers, Cookies, Console, Tests and Events, Copy
 * and Download included. No tab knows the pane is revealed.
 *
 * It lasts for one exchange: the next press of Send, another request or another response starts
 * hidden. Keyed on the press rather than the response where there is one, as a stream's stored
 * record replaces its live feed under the same press.
 */

import { useContext, useMemo, useState, type ReactNode } from "react";
import { Eye, EyeOff } from "lucide-react";
import { IconSwap, TooltipIconButton } from "@/components/ui";
import { useExecutionEventsStore } from "@/stores";
import { RequestBuilderContext } from "../../context/RequestBuilderContext";
import { SentRequestScopeContext, useSentRequestScope } from "../../context/sent-request-scope";
import type { ResponseState } from "../../types";
import { secretValues } from "../../utils/secret-display";
import { SecretRevealContext, useSecretReveal } from "./secret-reveal";

/** One getter, as a masker is keyed on its identity. */
const NO_VARIABLES = () => ({});

interface Exchange {
	requestId: string | null;
	/** When this request's Send was last pressed; null for a request with no id, or none pressed. */
	press: number | null;
	response: ResponseState | null;
}

function isSameExchange(a: Exchange, b: Exchange): boolean {
	if (a.requestId !== b.requestId || a.press !== b.press) return false;
	return a.press !== null || a.response === b.response;
}

export function SecretRevealScope({
	requestId,
	response,
	children,
}: {
	requestId: string | null;
	response: ResponseState | null;
	children: ReactNode;
}) {
	const hiddenScope = useSentRequestScope();
	const builder = useContext(RequestBuilderContext);
	const getAllVariables = hiddenScope ?? builder?.getAllVariables;
	const press = useExecutionEventsStore((s) =>
		requestId ? (s.presses[requestId] ?? null) : null
	);
	const [revealedFor, setRevealedFor] = useState<Exchange | null>(null);
	const revealed =
		revealedFor !== null && isSameExchange(revealedFor, { requestId, press, response });
	const hasSecrets = useMemo(
		() =>
			getAllVariables !== undefined &&
			secretValues(getAllVariables()).some((value) => value.trim().length > 0),
		[getAllVariables]
	);

	const reveal = useMemo(
		() => ({
			revealed,
			hasSecrets,
			toggle: () => setRevealedFor(revealed ? null : { requestId, press, response }),
			hiddenScope,
		}),
		[revealed, hasSecrets, requestId, press, response, hiddenScope]
	);

	return (
		<SecretRevealContext.Provider value={reveal}>
			<SentRequestScopeContext.Provider value={revealed ? NO_VARIABLES : hiddenScope}>
				{children}
			</SentRequestScopeContext.Provider>
		</SecretRevealContext.Provider>
	);
}

/**
 * Drawn whenever a secret variable in scope holds a value, whether or not this exchange carries it:
 * which of eight tabs hides something is answered only by masking them all, so the button stands in
 * for the search and keeps its place between responses.
 */
export function SecretRevealButton() {
	const { revealed, hasSecrets, toggle } = useSecretReveal();
	if (!hasSecrets) return null;
	return (
		<TooltipIconButton
			label={revealed ? "Hide secret values" : "Show secret values"}
			onClick={toggle}
			className="h-control-sm w-control-sm shrink-0"
			icon={
				<IconSwap
					state={revealed ? "revealed" : "hidden"}
					icons={{
						hidden: <Eye className="size-icon-sm" />,
						revealed: <EyeOff className="size-icon-sm" />,
					}}
				/>
			}
		/>
	);
}

/** Puts the pane's own scope back, for a child that must know what is secret while it is revealed. */
export function StillHidden({ children }: { children: ReactNode }) {
	const { hiddenScope } = useSecretReveal();
	return (
		<SentRequestScopeContext.Provider value={hiddenScope}>
			{children}
		</SentRequestScopeContext.Provider>
	);
}
