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
 * Issue #4021: the engine 400s a whole PUT on a stream text path outside its JSONPath subset or a
 * first content marker it refuses, and a 4xx is final, so one such field would leave every other
 * edit of the request unsaved. `handleSave` holds those fields back the way it holds an incomplete
 * elements list (#3048): they stay touched, the rest is sent, and the save ends with
 * `SaveBlockedError` so the status is `pending`, not a failed save.
 *
 * Mutation checks: drop the two stream branches of `fieldsHeldBack` and every "without" case
 * reddens (the PUT carries the field); drop the `heldBack.length > 0` throw and the
 * `SaveBlockedError` cases redden; hold back by `elements` alone and the combined case reddens.
 */

import { describe, it, expect, vi, afterEach } from "vitest";
import { TestQueryClient } from "@/test/TestQueryClient";
import { render, screen, act, cleanup } from "@testing-library/react";
import RequestBuilderProvider from "./RequestBuilderProvider";
import { useRequestBuilderContext } from "./RequestBuilderContext";
import { SaveBlockedError } from "@/lib/elements";
import type { RequestState, MergeableRequestField } from "../types";
import type { ElementConfigSchema, ElementKindSchema } from "@/types";

type OnSave = (
	request: RequestState,
	changedFields: ReadonlySet<MergeableRequestField>
) => Promise<void>;

/** The options the provider handed the save manager on the last render. */
let managerOptions: { onSave: () => Promise<void>; hasChanges: boolean; changeToken: number };

const EXTRACT: ElementKindSchema = {
	kind: "extract.json",
	version: 1,
	label: "extract.json",
	description: "",
	category: "extract",
	hotPathClass: "declarative",
	collectionOnly: false,
	configSchema: {
		type: "object",
		required: ["path", "variable"],
		properties: { path: { type: "string" }, variable: { type: "string", minLength: 1 } },
	} satisfies ElementConfigSchema,
	phases: [],
};

vi.mock("@/hooks", () => ({
	useVariableResolver: () => ({
		resolveString: (s: string) => s,
		resolveObject: (o: unknown) => o,
		getVariable: () => null,
		getAllVariables: () => ({}),
		getVariableOrigins: () => [],
	}),
	useVariableWriter: () => ({ updateVariable: vi.fn(), writableScopes: [] }),
	useSaveManager: (options: {
		onSave: () => Promise<void>;
		hasChanges: boolean;
		changeToken: number;
	}) => {
		managerOptions = options;
		return { forceSave: vi.fn(), status: "idle", isSaving: false };
	},
}));

vi.mock("@/queries", () => ({
	useGlobalsQuery: () => ({ data: { variables: {} } }),
	useUpdateGlobalsMutation: () => ({ mutate: vi.fn() }),
	useCollectionsQuery: () => ({ data: [] }),
	useCollectionAncestors: () => [],
	useUpdateCollectionMutation: () => ({ mutate: vi.fn() }),
	useEnvironmentsQuery: () => ({ data: [] }),
	useUpdateEnvironmentMutation: () => ({ mutate: vi.fn() }),
	useLastDesignRunQuery: () => ({ run: undefined, report: undefined, isLoading: false }),
	useConfigQuery: () => ({ data: { entries: [] } }),
	useElementKindsQuery: () => ({ data: [EXTRACT] }),
}));

const VALID_PATH = "$.choices[0].delta.content";
const OVER_LIMIT = "a".repeat(257);

function Probe() {
	const { updateField, hasUnsavedChanges } = useRequestBuilderContext();
	return (
		<>
			<span data-testid="dirty">{String(hasUnsavedChanges)}</span>
			<button onClick={() => updateField("url", "https://api.test/edited")}>
				edit the url
			</button>
			<button onClick={() => updateField("streamTextPath", "choices[0]")}>
				type an invalid path
			</button>
			<button onClick={() => updateField("streamTextPath", VALID_PATH)}>
				type a valid path
			</button>
			<button onClick={() => updateField("streamFirstContentMarker", OVER_LIMIT)}>
				type an over-long marker
			</button>
			<button onClick={() => updateField("streamFirstContentMarker", "content_block_delta")}>
				type a valid marker
			</button>
			<button
				onClick={() =>
					updateField("elements", [
						{ id: "el_1", kind: "extract.json", enabled: true, config: {} },
					])
				}
			>
				add an incomplete element
			</button>
		</>
	);
}

function mount(onSave: OnSave, initial: Partial<RequestState> = {}) {
	return render(
		<TestQueryClient>
			<RequestBuilderProvider
				initialRequest={{
					id: "req_1",
					name: "Req",
					url: "https://api.test/a",
					stream: true,
					...initial,
				}}
				collectionId="col_1"
				onSave={onSave}
			>
				<Probe />
			</RequestBuilderProvider>
		</TestQueryClient>
	);
}

const click = (label: string) => act(() => screen.getByText(label).click());
const dirty = () => screen.getByTestId("dirty").textContent;

/** `handleSave` the way `useSaveManager.performSave` calls it, returning what it threw. */
async function save(): Promise<unknown> {
	let thrown: unknown;
	await act(() =>
		managerOptions.onSave().catch((error: unknown) => {
			thrown = error;
		})
	);
	return thrown;
}

const fieldsOf = (onSave: ReturnType<typeof vi.fn<OnSave>>, call: number) =>
	[...(onSave.mock.calls[call][1] as ReadonlySet<string>)].sort();

afterEach(cleanup);

describe.each([
	[
		"a stream text path outside the subset",
		"type an invalid path",
		"type a valid path",
		"streamTextPath",
	],
	[
		"a first content marker over the byte limit",
		"type an over-long marker",
		"type a valid marker",
		"streamFirstContentMarker",
	],
])("a save while the request holds %s", (_label, invalidEdit, validEdit, field) => {
	it("sends the URL edit without the field, ends pending, and stays dirty", async () => {
		const onSave = vi.fn<OnSave>().mockResolvedValue(undefined);
		mount(onSave);
		click(invalidEdit);
		click("edit the url");

		expect(await save()).toBeInstanceOf(SaveBlockedError);

		expect(onSave).toHaveBeenCalledTimes(1);
		expect(fieldsOf(onSave, 0)).toEqual(["url"]);
		expect(onSave.mock.calls[0][0].url).toBe("https://api.test/edited");
		expect(dirty()).toBe("true");
		expect(managerOptions.hasChanges).toBe(true);
	});

	it("sends nothing when the field is the only edit", async () => {
		const onSave = vi.fn<OnSave>().mockResolvedValue(undefined);
		mount(onSave);
		click(invalidEdit);

		expect(await save()).toBeInstanceOf(SaveBlockedError);
		expect(onSave).not.toHaveBeenCalled();
		expect(dirty()).toBe("true");
	});

	it("sends the field alone once it is fixed, and the request is then clean", async () => {
		const onSave = vi.fn<OnSave>().mockResolvedValue(undefined);
		mount(onSave);
		click(invalidEdit);
		click("edit the url");
		await save();

		click(validEdit);
		expect(await save()).toBeUndefined();

		expect(onSave).toHaveBeenCalledTimes(2);
		expect(fieldsOf(onSave, 1)).toEqual([field]);
		expect(dirty()).toBe("false");
	});
});

describe("a save that holds back several fields at once", () => {
	it("withholds the path and the incomplete element, sends the URL, and ends with one block", async () => {
		const onSave = vi.fn<OnSave>().mockResolvedValue(undefined);
		mount(onSave);
		click("type an invalid path");
		click("add an incomplete element");
		click("edit the url");

		expect(await save()).toBeInstanceOf(SaveBlockedError);

		expect(fieldsOf(onSave, 0)).toEqual(["url"]);
		expect(dirty()).toBe("true");
	});

	it("still sends the path once it is valid while the element stays held back", async () => {
		const onSave = vi.fn<OnSave>().mockResolvedValue(undefined);
		mount(onSave);
		click("type an invalid path");
		click("add an incomplete element");
		await save();

		click("type a valid path");
		expect(await save()).toBeInstanceOf(SaveBlockedError);

		expect(onSave).toHaveBeenCalledTimes(1);
		expect(fieldsOf(onSave, 0)).toEqual(["streamTextPath"]);
	});
});

describe("a save of a stream value the engine accepts", () => {
	it("sends it with the other edits and is then clean", async () => {
		const onSave = vi.fn<OnSave>().mockResolvedValue(undefined);
		mount(onSave);
		click("type a valid path");
		click("type a valid marker");
		click("edit the url");

		expect(await save()).toBeUndefined();

		expect(fieldsOf(onSave, 0)).toEqual(["streamFirstContentMarker", "streamTextPath", "url"]);
		expect(dirty()).toBe("false");
	});
});
