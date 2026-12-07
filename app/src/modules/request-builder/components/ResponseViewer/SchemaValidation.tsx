/**
 * Copyright (c) 2026 Atharva Kusumbia
 *
 * This source code is licensed under the Apache 2.0 license found in the
 * LICENSE file in the "app" directory of this source tree.
 */

/**
 * The schema verdict in full, inside the Tests tab (#628): the tab set is constant (`index.tsx`; a
 * tab that comes and goes was #59), and a schema check *is* a test result, the one the spec wrote.
 * Everything the verdict knows is shown, including two things dishonest to drop: the failure count
 * when more were found than listed, and the keywords the validator could not evaluate. A failure's
 * path and message quote the response body, so they are drawn through the scope's masker (#4170).
 */

import { AlertTriangle, CheckCircle2, HelpCircle, XCircle } from "lucide-react";
import { uncheckedReasonText } from "@/components/shared/response-viewer/validation-reasons";
import type { ResponseValidation } from "@/types";
import { pluralize } from "@/modules/dashboard/utils/format";
import { useSentRequestMasker } from "../../hooks/useSentRequestMasker";
import { SCHEMA_MESSAGE_CUT_MARKER, maskDrawnText } from "../../utils/secret-display";

export interface SchemaValidationProps {
	validation: ResponseValidation;
}

export default function SchemaValidation({ validation }: SchemaValidationProps) {
	const failures = validation.failures ?? [];
	const total = validation.failuresTotal ?? failures.length;
	const unevaluated = validation.unevaluatedKeywords ?? [];
	const masker = useSentRequestMasker(failures.length > 0);

	return (
		<section className="space-y-2">
			<div className="flex items-center gap-1.5 text-xs">
				{!validation.checked ? (
					<>
						<HelpCircle
							aria-hidden="true"
							className="size-icon-sm text-muted-foreground"
						/>
						<span className="text-muted-foreground">
							{uncheckedReasonText(validation.reason)}
						</span>
					</>
				) : validation.valid ? (
					<>
						<CheckCircle2
							aria-hidden="true"
							className="size-icon-sm text-status-success-text"
						/>
						<span className="text-foreground">
							Matched the schema the spec declares
							{validation.matchedStatus ? ` for ${validation.matchedStatus}` : ""}
							{validation.matchedContentType
								? ` ${validation.matchedContentType}`
								: ""}
						</span>
					</>
				) : (
					<>
						<XCircle
							aria-hidden="true"
							className="size-icon-sm text-status-error-text"
						/>
						<span className="text-foreground tabular-nums">
							<span className="text-status-error-text font-medium">{total}</span>{" "}
							{pluralize(total, "problem")} against the schema
							{validation.matchedStatus ? ` for ${validation.matchedStatus}` : ""}
						</span>
					</>
				)}
			</div>

			{failures.length > 0 && (
				<ul className="space-y-1">
					{failures.map((failure, i) => (
						<li key={i} className="text-xs">
							<code className="text-foreground">
								{failure.path ? maskDrawnText(masker, failure.path) : "(body)"}
							</code>
							<span className="text-muted-foreground">
								{" - "}
								{maskDrawnText(masker, failure.message, SCHEMA_MESSAGE_CUT_MARKER)}
							</span>
						</li>
					))}
				</ul>
			)}

			{/*
			 * Said, never elided: a list shorter than the count reads as the whole set otherwise.
			 */}
			{total > failures.length && (
				<p className="text-xs text-muted-foreground tabular-nums">
					Showing {failures.length} of {total}.
				</p>
			)}

			{/*
			 * The dialect gap: a body can pass every check that ran while the schema part that
			 * would reject it was never evaluated, so this is what makes the verdict honest, not a
			 * footnote.
			 */}
			{unevaluated.length > 0 && (
				<div className="flex items-start gap-1.5 text-xs text-muted-foreground">
					<AlertTriangle aria-hidden="true" className="mt-0.5 size-icon-sm shrink-0" />
					<span>
						Part of this schema was not evaluated:{" "}
						{unevaluated
							.map(({ keyword, count }) =>
								count > 1 ? `${keyword} (${count})` : keyword
							)
							.join(", ")}
						. The validator can't evaluate these keywords where the schema uses them, so
						what they describe was neither checked nor failed.
					</span>
				</div>
			)}
		</section>
	);
}
