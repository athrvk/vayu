/**
 * @vitest-environment jsdom
 */

/**
 * Copyright (c) 2026 Atharva Kusumbia
 *
 * This source code is licensed under the Apache 2.0 license found in the
 * LICENSE file in the "app" directory of this source tree.
 */

/**
 * Which variables a script request is masked against (#4057): a `SentRequestScope` above wins, the
 * builder's own are the fallback, and a pane under neither gets no masker rather than an error.
 *
 * Mutation checks (each run, each failed, each restored): read the builder before the scope and the
 * scope case fails; drop the builder fallback and the builder case fails;
 * return an empty masker, not `undefined`, for neither and the last case fails.
 */

import { describe, expect, it } from "vitest";
import { renderHook } from "@testing-library/react";
import type { ReactNode } from "react";
import { RequestBuilderContext } from "../context/RequestBuilderContext";
import type { RequestBuilderContextValue } from "../types";
import {
	SECRET,
	scopeOf,
	type TestVariables,
} from "@/components/shared/response-viewer/script-request-secrets.testkit";
import { SECRET_UI_MASK } from "@/services/codegen";
import { useSentRequestMasker } from "./useSentRequestMasker";

const BUILDER_SECRET = "builder-secret-77";

function builderOf(variables: TestVariables) {
	const value = { getAllVariables: () => variables } as unknown as RequestBuilderContextValue;
	return ({ children }: { children: ReactNode }) => (
		<RequestBuilderContext.Provider value={value}>{children}</RequestBuilderContext.Provider>
	);
}

describe("useSentRequestMasker", () => {
	it("masks against the SentRequestScope above", () => {
		const { result } = renderHook(() => useSentRequestMasker(), { wrapper: scopeOf() });

		expect(result.current?.apply(`k=${SECRET}`)).toBe(`k=${SECRET_UI_MASK}`);
	});

	it("masks against the request builder's variables when no scope is declared", () => {
		const { result } = renderHook(() => useSentRequestMasker(), {
			wrapper: builderOf({ token: { value: BUILDER_SECRET, secret: true } }),
		});

		expect(result.current?.apply(`k=${BUILDER_SECRET}`)).toBe(`k=${SECRET_UI_MASK}`);
	});

	it("prefers the scope over the builder, as the Raw and Headers tabs do", () => {
		const Builder = builderOf({ token: { value: BUILDER_SECRET, secret: true } });
		const Scope = scopeOf();
		const { result } = renderHook(() => useSentRequestMasker(), {
			wrapper: ({ children }) => (
				<Builder>
					<Scope>{children}</Scope>
				</Builder>
			),
		});

		expect(result.current?.apply(`${SECRET} ${BUILDER_SECRET}`)).toBe(
			`${SECRET_UI_MASK} ${BUILDER_SECRET}`
		);
	});

	it("gives no masker under neither, rather than throwing", () => {
		const { result } = renderHook(() => useSentRequestMasker());

		expect(result.current).toBeUndefined();
	});
});
