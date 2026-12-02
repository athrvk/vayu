/**
 * Copyright (c) 2026 Atharva Kusumbia
 *
 * This source code is licensed under the Apache 2.0 license found in the
 * LICENSE file in the "app" directory of this source tree.
 */

/**
 * The redirect hops a response followed (#2461), each with the header lines it carried. One
 * component for the two surfaces that list them in a stack: a script request's expansion
 * (`ScriptRequestRow`) and the session Console's exchange (`modules/console/ExchangeView`). The
 * values are drawn as given; a caller holding unmasked data masks it first (`maskRedirectHops`
 * for a secret variable's value, #4016).
 */

import { Eyebrow } from "@/components/ui";
import type { RedirectHop } from "@/types/domain";

import { TruncatedText } from "../TruncatedText";
import { CompactHeadersViewer } from "./HeadersViewer";
import { StatusCodeBadge } from "./StatusCodeBadge";

export function RedirectHops({ hops }: { hops: RedirectHop[] | undefined }) {
	if (!hops?.length) return null;
	return (
		<div className="space-y-2">
			<Eyebrow>Redirects</Eyebrow>
			{hops.map((hop, i) => (
				<div key={i} className="space-y-1">
					<div className="flex min-w-0 items-center gap-2 text-xs">
						<StatusCodeBadge status={hop.status} statusText={hop.statusText} />
						<TruncatedText className="min-w-0 font-mono">{hop.url || ""}</TruncatedText>
					</div>
					<CompactHeadersViewer headers={{}} headerLines={hop.headerLines} />
				</div>
			))}
		</div>
	);
}
