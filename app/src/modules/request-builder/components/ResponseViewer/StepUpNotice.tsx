/**
 * Copyright (c) 2026 Atharva Kusumbia
 *
 * This source code is licensed under the Apache 2.0 license found in the
 * LICENSE file in the "app" directory of this source tree.
 */

/**
 * The response asks for more scope (#3766): a 403 whose `WWW-Authenticate` the engine classifies as
 * `insufficient_scope` (`POST /oauth2/step-up`), on a request whose effective auth is OAuth 2.0:
 * its own, or a collection's it inherits (#4031). It names the scopes and, for the authorization
 * code grant, offers a sign-in asking for them beside the held ones, then stores that scope in the
 * config's owner: the request, or that collection. Nothing retries itself: a load run cannot take a
 * browser step, so only a click re-authorizes. Here, not in the Auth tab, since this is where the
 * 403 is read and the context holds response and config.
 */

import { useMemo } from "react";
import { Loader2, RefreshCw } from "lucide-react";
import { Button } from "@/components/ui";
import { Callout } from "@/components/shared";
import { resolveOAuth2Config } from "@/components/shared/OAuth2Form/resolve-config";
import {
	useOAuth2SignIn,
	type OAuth2SignedIn,
} from "@/components/shared/OAuth2Form/useOAuth2SignIn";
import { useCollectionAncestors, useUpdateCollectionMutation } from "@/queries";
import { useOAuth2StepUpQuery } from "@/queries/oauth";
import { discoveredValues, markTyped, withDiscoveredValues } from "@/services/oauth/discovery";
import { useToastStore } from "@/stores";
import type { Collection, OAuth2Config, OAuth2StepUpResponse, RequestAuth } from "@/types";
import { useRequestBuilderContext } from "../../context";
import type { ResponseState } from "../../types";
import { resolveAuthSource } from "../../utils/auth-resolution";
import { stepUpChallenges } from "./step-up";

/** The OAuth 2.0 config the request signs in with, and the collection owning it when inherited. */
interface StepUpTarget {
	config: OAuth2Config;
	owner: Collection | null;
}

/** Null when the effective auth is not OAuth 2.0, including a chain a `noauth` stops. */
function stepUpTarget(auth: RequestAuth, ancestors: Collection[]): StepUpTarget | null {
	if (auth.mode === "oauth2") return { config: auth.config, owner: null };
	if (auth.mode !== "inherit") return null;
	const { source } = resolveAuthSource(ancestors);
	return source?.auth.mode === "oauth2" ? { config: source.auth.config, owner: source } : null;
}

export default function StepUpNotice({
	response,
	className,
}: {
	response: ResponseState;
	className?: string;
}) {
	const challenges = useMemo(() => stepUpChallenges(response), [response]);
	// Every response but a challenged 403 ends here, before the request is read.
	if (challenges.length === 0) return null;
	return <EffectiveConfigStepUp challenges={challenges} className={className} />;
}

function EffectiveConfigStepUp({
	challenges,
	className,
}: {
	challenges: string[];
	className?: string;
}) {
	const { request, resolveString } = useRequestBuilderContext();
	const ancestors = useCollectionAncestors(request.collectionId);
	const target = stepUpTarget(request.auth, ancestors);
	const config = target?.config ?? null;
	// An own config takes the Auth tab's resolution and cache entries (`AuthPanel`'s `resolveKey`),
	// so a sign-in here posts what Get token would. An inherited one resolves through the request's
	// chain too, which holds the owner's variables and is what `/compose` sends for this request,
	// under the owner's id so its entries are not the request's own config's.
	const resolveKey = target?.owner?.id ?? request.id ?? "new";
	const resolved = useMemo(
		() => (config ? resolveOAuth2Config(config, resolveString, resolveKey) : null),
		[config, resolveString, resolveKey]
	);
	const { data } = useOAuth2StepUpQuery(
		resolved ? { wwwAuthenticate: challenges, scope: resolved.scope ?? "" } : null
	);

	if (!target || !resolved || !data?.stepUp) return null;
	return (
		<div className={className}>
			<StepUpCallout target={target} resolved={resolved} stepUp={data} />
		</div>
	);
}

function scopeList(scopes: string[]) {
	return scopes.map((scope, index) => (
		<span key={scope}>
			{index > 0 && (index === scopes.length - 1 ? " and " : ", ")}
			<code className="font-mono">{scope}</code>
		</span>
	));
}

function nextStep(interactive: boolean, named: boolean, owner: Collection | null): string {
	if (interactive) {
		const from = owner ? ` Its sign-in comes from "${owner.name}".` : "";
		return named
			? `${from} Re-authorize signs in again asking for them too.`
			: `${from} Re-authorize signs in again.`;
	}
	if (!named) return "";
	const tab = owner ? `the Auth tab of "${owner.name}"` : "the Auth tab";
	return ` Add them to Scope in ${tab}, then get a new token.`;
}

/**
 * Its own component, so the sign-in (holding the config's sign-in key while mounted) exists only
 * with a step-up to act on.
 */
function StepUpCallout({
	target,
	resolved,
	stepUp,
}: {
	target: StepUpTarget;
	resolved: OAuth2Config;
	stepUp: OAuth2StepUpResponse;
}) {
	const { config, owner } = target;
	const { updateField } = useRequestBuilderContext();
	const updateCollection = useUpdateCollectionMutation();
	const showToast = useToastStore((s) => s.showToast);

	// The scope written is the one signed in with, so it is typed from here on: left in
	// `discoveredFields`, Discover again would clear it and the next sign-in would ask for the
	// server's default scope and meet this 403 again. A discovered start's filled members are
	// written as the Auth tab's sign-in writes them. `useOAuth2SignIn` calls the latest render's
	// `store`, so an owner's `config` is the one it holds when the sign-in lands, minutes after it
	// began; an owner no longer on OAuth 2.0 unmounts this callout, which ends the sign-in unwritten.
	const store: OAuth2SignedIn = (result, sent) => {
		const scoped = markTyped({ ...config, scope: sent.scope }, "scope");
		const next = result.resolved
			? withDiscoveredValues(scoped, discoveredValues(sent, result.resolved))
			: scoped;
		if (!owner) {
			updateField("auth", { mode: "oauth2", config: next });
			return;
		}
		updateCollection
			.mutateAsync({ id: owner.id, auth: { mode: "oauth2", config: next } })
			.catch((err: unknown) =>
				showToast(
					err instanceof Error
						? `Couldn't save the scope - ${err.message}`
						: "Couldn't save the scope",
					"error"
				)
			);
	};
	const signin = useOAuth2SignIn(resolved, store);
	const interactive = config.grantType === "authorization_code";
	const named = stepUp.requiredScopes.length > 0;

	return (
		<Callout
			severity="info"
			title="More scope needed"
			action={
				interactive && (
					<Button
						size="sm"
						variant="outline"
						onClick={() => void signin.signIn({ ...resolved, scope: stepUp.scope })}
						disabled={signin.authorizing}
					>
						{signin.authorizing ? (
							<Loader2 className="size-icon-sm animate-spin" />
						) : (
							<RefreshCw className="size-icon-sm" />
						)}
						Re-authorize
					</Button>
				)
			}
		>
			{named ? (
				<>The server needs {scopeList(stepUp.requiredScopes)} for this request.</>
			) : (
				<>The server refused the token&apos;s scope without naming the one it needs.</>
			)}
			{nextStep(interactive, named, owner)}
		</Callout>
	);
}
