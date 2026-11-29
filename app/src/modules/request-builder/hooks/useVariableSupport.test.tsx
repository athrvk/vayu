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
 * The builder's inputs only paint a `{{data.*}}` token against the contract if
 * the contract actually reaches them (issue #600).
 *
 * This is the wiring half of the feature, and it is the half this codebase
 * keeps losing: `VariableInput` reads `variables.dataColumns`, and every test
 * of the painting hands it a stub, so a `useVariableSupport` that never filled
 * the member would leave every token neutral in the running app with a green
 * suite.
 */

import { describe, it, expect, vi } from "vitest";
import { renderHook } from "@testing-library/react";
import type { ReactNode } from "react";
import type { DataContractScope } from "@/types";
import { SECRET_UI_MASK } from "@/services/codegen";
import { SentRequestScopeContext } from "../context/sent-request-scope";

const contract: DataContractScope = {
	collectionId: "col-checkout",
	collectionName: "Checkout flow",
	columns: ["id", "email"],
};

/*
 * Stable member identities, as the provider's own `useCallback`s give: the
 * memo below can only be measured against a context that does not hand out
 * fresh functions every render.
 */
let variables: Record<string, { value: string; scope: string; secret?: boolean }> = {};
const contextValue = {
	request: { collectionId: "col_leaf" },
	resolveString: (s: string) => s,
	getAllVariables: () => variables,
	getVariableOrigins: () => [],
	updateVariable: () => {},
	writableScopes: [],
	dataColumns: contract,
};

vi.mock("../context/RequestBuilderContext", () => ({
	useRequestBuilderContext: () => contextValue,
}));

const { useVariableSupport } = await import("./useVariableSupport");

describe("useVariableSupport", () => {
	it("carries the contract in scope, so the tokens can be painted against it", () => {
		const { result } = renderHook(() => useVariableSupport());
		expect(result.current.dataColumns).toBe(contract);
	});

	it("keeps its identity across renders, since it is a prop on a memoised row", () => {
		const { result, rerender } = renderHook(() => useVariableSupport());
		const first = result.current;
		rerender();
		expect(result.current).toBe(first);
	});

	describe("maskSecrets (#1810)", () => {
		it("hides a secret variable's value and leaves a plain one", () => {
			variables = {
				token: { value: "hunter2", scope: "environment", secret: true },
				region: { value: "eu-1", scope: "environment" },
			};
			const { result } = renderHook(() => useVariableSupport());
			expect(result.current.maskSecrets?.("a=hunter2&r=eu-1")).toBe(
				`a=${SECRET_UI_MASK}&r=eu-1`
			);
		});

		it("reads the secrets when it is called, so the memo never holds one", () => {
			variables = {};
			const { result } = renderHook(() => useVariableSupport());
			expect(result.current.maskSecrets?.("hunter2")).toBe("hunter2");

			variables = { token: { value: "hunter2", scope: "environment", secret: true } };
			expect(result.current.maskSecrets?.("hunter2")).toBe(SECRET_UI_MASK);
		});

		describe("under a SentRequestScope (#4059)", () => {
			const scoped = {
				tenant: { value: "tenant-s3cr3t", scope: "collection" as const, secret: true },
			};
			// Stable, as `useVariableResolver`'s `useCallback` gives.
			const getScoped = () => scoped;
			const inScope = ({ children }: { children: ReactNode }) => (
				<SentRequestScopeContext.Provider value={getScoped}>
					{children}
				</SentRequestScopeContext.Provider>
			);

			it("masks what the scope marks secret, not what the builder's own scope does", () => {
				variables = { token: { value: "hunter2", scope: "environment", secret: true } };
				const { result } = renderHook(() => useVariableSupport(), { wrapper: inScope });
				expect(result.current.maskSecrets?.("t=tenant-s3cr3t&a=hunter2")).toBe(
					`t=${SECRET_UI_MASK}&a=hunter2`
				);
			});

			it("leaves every other member on the builder's context", () => {
				variables = {};
				const { result } = renderHook(() => useVariableSupport(), { wrapper: inScope });
				expect(result.current.getAllVariables).toBe(contextValue.getAllVariables);
				expect(result.current.getAllVariables()).not.toBe(scoped);
			});

			it("keeps its identity across renders", () => {
				const { result, rerender } = renderHook(() => useVariableSupport(), {
					wrapper: inScope,
				});
				const first = result.current;
				rerender();
				expect(result.current).toBe(first);
			});

			it("masks against the builder's own scope again once the scope is gone", () => {
				variables = { token: { value: "hunter2", scope: "environment", secret: true } };
				const { result } = renderHook(() => useVariableSupport());
				expect(result.current.maskSecrets?.("t=tenant-s3cr3t&a=hunter2")).toBe(
					`t=tenant-s3cr3t&a=${SECRET_UI_MASK}`
				);
			});
		});
	});
});
