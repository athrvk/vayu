/**
 * Copyright (c) 2026 Atharva Kusumbia
 *
 * This source code is licensed under the Apache 2.0 license found in the
 * LICENSE file in the "app" directory of this source tree.
 */

/**
 * The one masker the Console draws a collection-run step's title and matches its search against
 * (#4058). The step frame's URL is the engine's, masked by variable name only, so a secret
 * variable's value reaches the row as written.
 *
 * The scope is a deliberate superset of the expansion's own (`StepExchange` in `StepRow.tsx`, the
 * step's request's collection chain): the globals, the active environment and every collection's
 * variables. One run's steps can sit in different collections and the filter runs over every ring
 * row before any is drawn, so neither has a per-row scope to read. A value secret in a collection the
 * step never read is still hidden; a value that is not secret anywhere is drawn as sent.
 */

import { useMemo } from "react";
import { useVariableResolver } from "@/hooks/useVariableResolver";
import { coerceVariableValue, isEnabledDefinition } from "@/lib/variable-resolution";
import { useCollectionsQuery } from "@/queries/collections";
import { secretValues, type SecretMasker } from "@/modules/request-builder/utils/secret-display";
import type { Collection } from "@/types";
import { consoleSecretMasker } from "./console-rows";

/** The values of the enabled secret rows of every collection. */
function collectionSecrets(collections: readonly Collection[]): string[] {
	return collections.flatMap((collection) =>
		Object.values(collection.variables ?? {})
			.filter((variable) => variable.secret && isEnabledDefinition(variable))
			.map((variable) => coerceVariableValue(variable.value))
	);
}

export function useStepSecretMasker(): SecretMasker {
	const { getScopeVariables } = useVariableResolver();
	const { data: collections } = useCollectionsQuery();
	return useMemo(
		() =>
			consoleSecretMasker([
				...secretValues(getScopeVariables("global")),
				...secretValues(getScopeVariables("environment")),
				...collectionSecrets(collections ?? []),
			]),
		[getScopeVariables, collections]
	);
}
