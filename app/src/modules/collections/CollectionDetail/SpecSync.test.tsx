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
 * The Spec tab's Sync section (issues #654 and #655).
 *
 * The read half has to prove mostly what it does *not* do: checking a document
 * writes nothing, the up-to-date short-circuit is the engine's byte comparison
 * rather than a second opinion formed here, every count is stated including the
 * zeros, and a binding with no origin says what to do about it instead of
 * failing quietly.
 *
 * The write half (#655) adds the two rules a user has to be able to rely on:
 * applying sends **one** call - so it is one transaction - and what it sends is
 * exactly what was ticked. The defaults are pinned here rather than only in
 * `spec-apply.test.ts` because the default *is* the interface: a removal that
 * arrived pre-ticked, or an edited field that did, would be a silent
 * destruction nobody had to agree to.
 *
 * **The comparison is stubbed, not computed** (issue #854): it is
 * `POST /specs/diff`'s, pinned against real documents in
 * `engine/tests/spec_diff_test.cpp`. What this file drives is the section that
 * renders the answer and turns ticks into a payload, so each case states the
 * diff the engine returned - which is also what the section would break on if
 * the wire shape moved.
 */

import { afterEach, describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor, within } from "@testing-library/react";
import { TooltipProvider } from "@/components/ui";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { useToastStore } from "@/stores";
import type {
	Collection,
	SpecDiffAdded,
	SpecDiffChanged,
	SpecDiffDeclined,
	SpecDiffRemoved,
	SpecDiffResponse,
	SpecDocumentMeta,
	SpecDraftRequest,
	SpecField,
	SpecFieldDiff,
	SpecFileLocation,
	SpecOperation,
	SpecSyncRequest,
} from "@/types";

const importFetch = vi.fn();
const updateRequest = vi.fn();
const updateCollection = vi.fn();
const createRequest = vi.fn();
const deleteRequest = vi.fn();
const createSpec = vi.fn();
const syncSpec = vi.fn();
const diffSpec = vi.fn();
const getSpecMeta = vi.fn();

vi.mock("@/services/api", () => ({
	apiService: {
		// The fifth argument is the `$ref` marking (issue #2364); the bound
		// document's own fetch passes none.
		importFetch: (
			url: string,
			maxBytes?: number,
			_onProgress?: unknown,
			_signal?: unknown,
			options?: unknown
		) => importFetch(url, maxBytes, options),
		readDocument: async (text: string) => JSON.parse(text),
		updateRequest,
		updateCollection,
		createRequest,
		deleteRequest,
		createSpec,
		syncSpec: (payload: SpecSyncRequest) => syncSpec(payload),
		diffSpec: (payload: unknown) => diffSpec(payload),
		// Where the bound document came from - all the check needs of it, since
		// the engine compares its own stored bytes (issues #712, #854).
		getSpecMeta: (id: string) => getSpecMeta(id),
	},
}));

vi.mock("@/hooks/useSpecDocumentLimit", () => ({
	useSpecDocumentLimit: () => ({ maxBytes: 10 * 1024 * 1024 }),
}));

const { default: SpecSync } = await import("./SpecSync");

const LIST_PETS: SpecOperation = { operationId: "listPets", method: "GET", path: "/pets" };
const LIST_OWNERS: SpecOperation = { operationId: "listOwners", method: "GET", path: "/owners" };

const NEXT_DOC = '{"openapi":"3.0.0","info":{"title":"Pets API"}}';

const meta = (
	sourceUrl: string | null = "https://api.example.com/spec.json"
): SpecDocumentMeta => ({
	id: "spec_1",
	sourceUrl,
	fetchedAt: 1_700_000_000_000,
	hash: "abc123",
	contentBytes: 128,
});

function draft(overrides: Partial<SpecDraftRequest> = {}): SpecDraftRequest {
	return {
		name: "List all the pets",
		description: "",
		method: "GET",
		url: "{{baseUrl}}/pets",
		params: [],
		headers: [],
		body: { mode: "none" },
		examples: [],
		...overrides,
	};
}

function field(name: SpecField, userTouched = false): SpecFieldDiff {
	return { field: name, current: "List pets", next: "List all the pets", userTouched };
}

/**
 * A changed entry as the engine answers one.
 *
 * `safe` / `safeFields` are part of that answer since issue #871 - the ticks
 * are `core::safe_spec_apply`'s and this section reads them - so a fixture
 * standing in for `POST /specs/diff` states them. The marks below are what the
 * engine would attach; a case that wants different ones passes them.
 */
function changed(overrides: Partial<SpecDiffChanged> = {}): SpecDiffChanged {
	const base = {
		requestId: "req_1",
		name: "List pets",
		boundOperation: LIST_PETS,
		operation: LIST_PETS,
		matchedBy: "operationId" as const,
		renamed: false,
		previousUnknown: false,
		fields: [field("name")],
		draft: draft(),
		...overrides,
	};
	const safeFields = base.previousUnknown
		? []
		: base.fields.filter((f) => !f.userTouched).map((f) => f.field);
	return {
		safe: !base.previousUnknown && (safeFields.length > 0 || base.renamed),
		safeFields,
		...base,
		...overrides,
	};
}

function diffResponse(parts: Partial<SpecDiffResponse> = {}): SpecDiffResponse {
	return {
		identical: false,
		added: [],
		declined: [],
		removed: [],
		changed: [],
		unchanged: 0,
		unmapped: 0,
		...parts,
	};
}

/** The answer the engine gives for the ordinary case: one reworded summary. */
const RENAMED_SUMMARY = diffResponse({ changed: [changed()] });

const collection = (id = "col_1"): Collection =>
	({
		id,
		name: "Pets API",
		order: 0,
		openapi: { specId: "spec_1", specHash: "abc123" },
	}) as Collection;

/**
 * Renders inside a real query client - the apply path is a mutation, and a
 * stubbed one could not prove that a failed sync leaves the selection alone.
 */
function renderSync(
	props: {
		collections?: Collection[];
		specFile?: SpecFileLocation;
		onFileRead?: (readable: boolean) => void;
	} = {}
) {
	const client = new QueryClient({
		defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
	});
	const wrapper = ({ children }: { children: ReactNode }) => (
		<QueryClientProvider client={client}>
			<TooltipProvider>{children}</TooltipProvider>
		</QueryClientProvider>
	);
	return render(
		<SpecSync
			collection={collection()}
			collections={props.collections ?? [collection()]}
			specId="spec_1"
			specFile={props.specFile}
			onFileRead={props.onFileRead}
		/>,
		{ wrapper }
	);
}

const check = () => fireEvent.click(screen.getByRole("button", { name: /check for changes/i }));
const apply = () => fireEvent.click(screen.getByRole("button", { name: /apply selected/i }));

beforeEach(() => {
	vi.clearAllMocks();
	getSpecMeta.mockResolvedValue(meta());
	importFetch.mockResolvedValue({ content: NEXT_DOC });
	diffSpec.mockResolvedValue(RENAMED_SUMMARY);
	syncSpec.mockResolvedValue({
		idMap: {},
		specId: "spec_2",
		specHash: "def456",
		syncedAt: 1_700_000_100_000,
		created: 0,
		updated: 1,
		deleted: 0,
	});
});

describe("SpecSync", () => {
	it("reports up to date when the engine says the document is the stored one", async () => {
		// The byte comparison is the engine's, over the bytes it hashes - a second
		// one here would be the copy this move exists to remove.
		diffSpec.mockResolvedValue(diffResponse({ identical: true, unchanged: 1 }));
		renderSync();

		check();

		expect(await screen.findByText(/up to date/i)).toBeTruthy();
		expect(screen.queryByText(/the document has changed/i)).toBeNull();
		// The re-fetch is spec-only, so it states the document's own live cap as
		// the fetch's byte bound (issue #784) rather than leaving the engine to
		// buffer whatever the URL now serves.
		expect(importFetch).toHaveBeenCalledWith(expect.any(String), 10 * 1024 * 1024, undefined);
	});

	it("marks the fetch of a $ref as a reference and not the bound document's own", async () => {
		const withRef = JSON.stringify({
			openapi: "3.0.0",
			info: { title: "Pets API" },
			paths: {
				"/pets": {
					get: {
						responses: {
							"200": {
								description: "ok",
								content: {
									"application/json": { schema: { $ref: "./pet.json#/Pet" } },
								},
							},
						},
					},
				},
			},
		});
		importFetch.mockImplementation(async (url: string) => ({
			content: url.endsWith("pet.json") ? '{"Pet":{"type":"object"}}' : withRef,
		}));
		renderSync();

		check();

		await waitFor(() => expect(importFetch).toHaveBeenCalledTimes(2));
		const max = 10 * 1024 * 1024;
		expect(importFetch.mock.calls).toEqual([
			["https://api.example.com/spec.json", max, undefined],
			[
				"https://api.example.com/pet.json",
				max,
				{ reference: true, sourceUrl: "https://api.example.com/spec.json" },
			],
		]);
	});

	it("sends the collection and the re-fetched bytes, and nothing else", async () => {
		renderSync();

		check();

		await screen.findByText(/the document has changed/i);
		// Neither the requests nor the bound document: the engine walks the
		// subtree and reads its own stored bytes, which is what makes the
		// user-touched flag three-way at all.
		expect(diffSpec).toHaveBeenCalledWith({
			collectionId: "col_1",
			spec: { content: NEXT_DOC },
		});
	});

	it("states every count, zeros included, when the document has changed", async () => {
		renderSync();

		check();

		expect(await screen.findByText(/the document has changed/i)).toBeTruthy();
		expect(
			screen.getByText(
				/0 new operations · 0 requests whose operation is gone · 1 changed · 0 unchanged/i
			)
		).toBeTruthy();
		expect(screen.getByText("name")).toBeTruthy();
	});

	it("marks a field the user edited, and leaves one only the document moved unmarked", async () => {
		diffSpec.mockResolvedValue(
			diffResponse({
				changed: [
					changed({
						name: "My pets call",
						fields: [field("name", /* userTouched */ true), field("url")],
					}),
				],
			})
		);
		renderSync();

		check();

		expect(await screen.findByText(/the document has changed/i)).toBeTruthy();
		const flags = screen.getAllByText(/edited here/i);
		expect(flags).toHaveLength(1);
		expect(screen.getByText("url")).toBeTruthy();
	});

	it("writes nothing at all while checking", async () => {
		renderSync();

		check();

		await screen.findByText(/the document has changed/i);
		for (const write of [
			updateRequest,
			updateCollection,
			createRequest,
			deleteRequest,
			createSpec,
			syncSpec,
		]) {
			expect(write).not.toHaveBeenCalled();
		}
	});

	it("says what to do when the binding records no origin to read from", async () => {
		getSpecMeta.mockResolvedValue(meta(null));
		renderSync();

		check();

		expect(await screen.findByText(/Bind it again/i)).toBeTruthy();
		expect(importFetch).not.toHaveBeenCalled();
		expect(diffSpec).not.toHaveBeenCalled();
	});

	/*
	 * The bound file's path rides the row (#2765), so after a restore elsewhere
	 * it can name a file this machine does not have. The check is the read that
	 * finds out, and it tells the tab so the path can be shown unresolved.
	 * Mutation checks: report the outcome for a URL-sourced document, or for a
	 * build that cannot read files at all, and the last case fails.
	 */
	describe("reporting whether the bound file read", () => {
		const PETS: SpecFileLocation = { path: "/home/u/pets.json", fileName: "pets.json" };

		beforeEach(() => getSpecMeta.mockResolvedValue(meta(null)));
		afterEach(() => vi.unstubAllGlobals());

		it("says unreadable, and shows why, when the file does not read", async () => {
			vi.stubGlobal("electronAPI", {
				readSpecFile: () => Promise.reject(new Error("not at /home/u/pets.json")),
			});
			const onFileRead = vi.fn();
			renderSync({ specFile: PETS, onFileRead });

			check();

			expect(await screen.findByText(/not at \/home\/u\/pets.json/)).toBeTruthy();
			expect(onFileRead).toHaveBeenCalledWith(false);
		});

		it("says readable when it does", async () => {
			vi.stubGlobal("electronAPI", {
				readSpecFile: async () => ({ bytes: new TextEncoder().encode(NEXT_DOC) }),
			});
			const onFileRead = vi.fn();
			renderSync({ specFile: PETS, onFileRead });

			check();

			await waitFor(() => expect(diffSpec).toHaveBeenCalled());
			expect(onFileRead.mock.calls).toEqual([[true]]);
		});

		it("says nothing where no file was read: outside Electron, or a URL-sourced document", async () => {
			const onFileRead = vi.fn();
			const view = renderSync({ specFile: PETS, onFileRead });
			check();
			// Outside Electron the file cannot be read at all, which says nothing
			// about the file.
			expect(await screen.findByText(/only be re-read in the desktop app/)).toBeTruthy();
			view.unmount();

			getSpecMeta.mockResolvedValue(meta());
			renderSync({ specFile: PETS, onFileRead });
			check();
			await waitFor(() => expect(diffSpec).toHaveBeenCalled());

			expect(onFileRead).not.toHaveBeenCalled();
		});
	});

	it("surfaces the engine's message when the re-fetch fails", async () => {
		importFetch.mockRejectedValue(new Error("Fetch failed: 404 Not Found"));
		renderSync();

		check();

		expect(await screen.findByText(/404 Not Found/)).toBeTruthy();
	});

	it("surfaces the engine's message when the comparison itself is refused", async () => {
		// A collection whose binding names a document the store no longer holds,
		// which the route answers rather than comparing against nothing.
		diffSpec.mockRejectedValue(
			new Error("Collection is bound to spec 'spec_1', which is not stored")
		);
		renderSync();

		check();

		expect(await screen.findByText(/couldn't check this document/i)).toBeTruthy();
		expect(screen.getByText(/which is not stored/i)).toBeTruthy();
	});

	it("declares a surface everywhere it draws a rule", async () => {
		// The declaration half of the `--rule` contract: `border-rule` under no
		// declared surface falls back to the `:root` default, which inside a card
		// is invisible in dark. Rendered rather than scanned, and the count is
		// asserted so this cannot pass by finding nothing.
		const { container } = renderSync();

		check();
		await screen.findByText(/the document has changed/i);

		const ruled = container.querySelectorAll(".border-rule");
		expect(ruled.length).toBeGreaterThan(1);
		for (const element of ruled) {
			expect(element.className).toMatch(/surface-(card|sunken)/);
		}
	});

	/*
	 * Issues #712 and #854. The section used to be gated on a document the tab
	 * preloaded - so Check was unpressable until a transfer of up to
	 * `maxSpecDocumentBytes` had finished, for a comparison the user had not
	 * asked for yet. Then it read the stored bytes on the click. Now it reads
	 * only the *description* of the document, because the comparison against the
	 * stored bytes is the engine's.
	 */
	it("is pressable before anything is read, and reads only the description on the click", async () => {
		let answer: (meta: SpecDocumentMeta) => void = () => {};
		getSpecMeta.mockReturnValue(
			new Promise<SpecDocumentMeta>((resolve) => {
				answer = resolve;
			})
		);
		diffSpec.mockResolvedValue(diffResponse({ identical: true, unchanged: 1 }));
		renderSync();

		const button = screen.getByRole("button", { name: /check for changes/i });
		expect(button.hasAttribute("disabled")).toBe(false);
		// Nothing is transferred until it is asked for: rendering the section
		// reads nothing at all.
		expect(getSpecMeta).not.toHaveBeenCalled();

		check();

		await waitFor(() => expect(getSpecMeta).toHaveBeenCalledWith("spec_1"));
		answer(meta());
		expect(await screen.findByText(/up to date/i)).toBeTruthy();
	});

	it("says the check failed when the binding cannot be described", async () => {
		getSpecMeta.mockRejectedValue(new Error("Spec not found"));
		renderSync();

		check();

		expect(await screen.findByText(/couldn't check this document/i)).toBeTruthy();
		expect(screen.getByText(/spec not found/i)).toBeTruthy();
		// The comparison never started, so nothing was re-fetched either.
		expect(importFetch).not.toHaveBeenCalled();
	});

	it("applies the whole selection in one call, and stores the bytes it diffed", async () => {
		renderSync();

		check();
		await screen.findByText(/the document has changed/i);
		apply();

		await waitFor(() => expect(syncSpec).toHaveBeenCalledTimes(1));
		const payload = syncSpec.mock.calls[0][0] as SpecSyncRequest;
		expect(payload.collectionId).toBe("col_1");
		// The document that was compared, not a second re-fetch: a sync that
		// stored different bytes from the ones it diffed would apply a diff
		// nobody computed.
		expect(payload.spec.content).toBe(NEXT_DOC);
		expect(payload.update).toHaveLength(1);
		expect(payload.update[0].id).toBe("req_1");
		expect(payload.update[0].name).toBe("List all the pets");
		expect(payload.delete).toEqual([]);
		expect(await screen.findByText(/applied - 0 requests created, 1 updated/i)).toBeTruthy();
	});

	it("leaves a field the user edited out of the payload until it is ticked", async () => {
		// The document moved `summary` and the user renamed the request, so the
		// name is theirs: nothing about this request is ticked for them, and even
		// applying the request writes every field except that one. Mutation check:
		// drop the `userTouched` filter in `defaultSelection` and both halves
		// redden - the first because the name arrives pre-ticked, the second
		// because it is then in the payload before anybody agreed.
		diffSpec.mockResolvedValue(
			diffResponse({
				changed: [changed({ name: "My pets call", fields: [field("name", true)] })],
			})
		);
		renderSync();

		check();
		await screen.findByText(/the document has changed/i);
		// Nothing is ticked, so the apply on offer is the document-level one and
		// says so - it is no longer a disabled button, because a document that
		// moved must always be applyable (#717); what it must not do is carry the
		// user's field. Both halves are asserted below.
		expect(screen.queryByRole("button", { name: /apply selected/i })).toBeNull();
		expect(screen.getByRole("button", { name: /update the stored document/i })).toBeTruthy();

		fireEvent.click(screen.getByRole("checkbox", { name: /apply changes to my pets call/i }));
		apply();

		await waitFor(() => expect(syncSpec).toHaveBeenCalledTimes(1));
		expect((syncSpec.mock.calls[0][0] as SpecSyncRequest).update[0].name).toBeUndefined();

		check();
		await screen.findByText(/the document has changed/i);
		fireEvent.click(screen.getByRole("checkbox", { name: /apply changes to my pets call/i }));
		fireEvent.click(screen.getByRole("checkbox", { name: /apply name to my pets call/i }));
		apply();

		await waitFor(() => expect(syncSpec).toHaveBeenCalledTimes(2));
		expect((syncSpec.mock.calls[1][0] as SpecSyncRequest).update[0].name).toBe(
			"List all the pets"
		);
	});

	// `size-target` (issue #1679), not `size-icon`/`size-icon-sm`: a bare
	// checkbox is its own hit target, same as `KeyValueRow`'s row-enable one.
	// Mutation check: put the smaller class back on any of the three and this
	// fails on that one.
	it("gives every checkbox here its own hit target", async () => {
		diffSpec.mockResolvedValue(
			diffResponse({
				changed: [changed({ name: "My pets call", fields: [field("name", true)] })],
				removed: [
					{ requestId: "req_1", name: "List pets", operation: LIST_PETS, safe: false },
				],
			})
		);
		renderSync();

		check();
		await screen.findByText(/the document has changed/i);

		for (const label of [
			/apply changes to my pets call/i,
			/apply name to my pets call/i,
			/delete list pets \(GET \/pets\)/i,
		]) {
			const box = screen.getByRole("checkbox", { name: label });
			expect(box.className).toContain("size-target");
			expect(box.className).not.toContain("size-icon");
		}
	});

	it("names each list as a group, and a removal's box says it deletes", async () => {
		diffSpec.mockResolvedValue(
			diffResponse({
				added: [
					{
						operation: LIST_OWNERS,
						folder: "owners",
						draft: draft({ name: "List owners", url: "{{baseUrl}}/owners" }),
						safe: true,
					},
				],
				removed: [
					{ requestId: "req_1", name: "List pets", operation: LIST_PETS, safe: false },
				],
			})
		);
		renderSync();

		check();
		await screen.findByText(/the document has changed/i);

		const added = within(screen.getByRole("group", { name: "New operations" }));
		expect(added.getByRole("checkbox", { name: "List owners (GET /owners)" })).toBeTruthy();
		const removed = screen.getByRole("group", {
			name: "Operations the document no longer declares",
		});
		expect(removed).toHaveAccessibleDescription(
			"Unticked by default - deleting a request takes everything saved on it."
		);
		const inRemoved = within(removed);
		expect(inRemoved.getAllByRole("checkbox")).toHaveLength(1);
		expect(
			inRemoved.getByRole("checkbox", { name: "Delete List pets (GET /pets)" })
		).toBeTruthy();
	});

	it("never deletes without a confirm that names the count", async () => {
		// The new document declares a different operation, so the bound request's
		// operation is gone and a second one is added.
		diffSpec.mockResolvedValue(
			diffResponse({
				added: [
					{
						operation: LIST_OWNERS,
						folder: "owners",
						draft: draft({ name: "List owners", url: "{{baseUrl}}/owners" }),
						safe: true,
					},
				],
				// Marked unsafe by the engine, which is where "deleting is opt-in"
				// is decided now (issue #871) - this section reads it.
				removed: [
					{ requestId: "req_1", name: "List pets", operation: LIST_PETS, safe: false },
				],
			})
		);
		renderSync();

		check();
		await screen.findByText(/the document has changed/i);

		// Unticked by default - applying now must not name the request at all.
		apply();
		await waitFor(() => expect(syncSpec).toHaveBeenCalledTimes(1));
		expect((syncSpec.mock.calls[0][0] as SpecSyncRequest).delete).toEqual([]);

		check();
		await screen.findByText(/the document has changed/i);
		fireEvent.click(screen.getByRole("checkbox", { name: /delete list pets \(GET \/pets\)/i }));
		apply();

		// The confirm stands between the tick and the call.
		expect(syncSpec).toHaveBeenCalledTimes(1);
		expect(await screen.findByText(/1 request and everything saved on it/i)).toBeTruthy();
		fireEvent.click(screen.getByRole("button", { name: /apply and delete/i }));

		await waitFor(() => expect(syncSpec).toHaveBeenCalledTimes(2));
		expect((syncSpec.mock.calls[1][0] as SpecSyncRequest).delete).toEqual(["req_1"]);
	});

	/**
	 * The document-level tier (issue #717).
	 *
	 * The comparison covers request-shaped fields, so a document that tightens a
	 * response schema or documents a new status produces three empty buckets -
	 * and Apply used to be disabled on exactly those, permanently, while the
	 * summary truthfully said the document had changed. The stored document, the
	 * response-schema index and the coverage index then stayed stale forever.
	 * These pin the tier that replaces the dead end.
	 */
	describe("a change no request row can carry", () => {
		/** What the engine answers for a document whose only change is a schema. */
		const DOCUMENT_LEVEL = diffResponse({ unchanged: 1 });

		it("says the change is document-level instead of dead-ending on three zeros", async () => {
			diffSpec.mockResolvedValue(DOCUMENT_LEVEL);
			renderSync();

			check();

			expect(await screen.findByText(/the document has changed/i)).toBeTruthy();
			// The counts are still stated in full, and now they are explained.
			expect(
				screen.getByText(
					/0 new operations · 0 requests whose operation is gone · 0 changed · 1 unchanged/i
				)
			).toBeTruthy();
			expect(screen.getByText(/document-level changes only/i)).toBeTruthy();
		});

		it("applies it - the new bytes, with no request row touched", async () => {
			// Mutation check: restore `isEmptySelection(...)` to the Apply button's
			// `disabled` and this reddens at the click - `syncSpec` is never called,
			// which is the dead end this issue is.
			diffSpec.mockResolvedValue(DOCUMENT_LEVEL);
			syncSpec.mockResolvedValue({
				idMap: {},
				specId: "spec_2",
				specHash: "def456",
				syncedAt: 1_700_000_100_000,
				created: 0,
				updated: 0,
				deleted: 0,
			});
			renderSync();

			check();
			await screen.findByText(/the document has changed/i);

			fireEvent.click(screen.getByRole("button", { name: /update the stored document/i }));

			await waitFor(() => expect(syncSpec).toHaveBeenCalledTimes(1));
			const payload = syncSpec.mock.calls[0][0] as SpecSyncRequest;
			// The document moves, so the binding the engine writes moves with it.
			expect(payload.spec.content).toBe(NEXT_DOC);
			// Not one request row is named - the whole point of the tier.
			expect(payload.create).toEqual([]);
			expect(payload.update).toEqual([]);
			expect(payload.delete).toEqual([]);
			expect(payload.collections).toEqual([]);
			// Neither index rides along: the engine derives both from the document
			// this payload stores (issues #853 and #860), which is what makes
			// validation read the *new* contract rather than one a client
			// re-sent - or forgot to.
			expect(Object.keys(payload.spec).sort()).toEqual(["content", "sourceUrl"]);
			expect(
				await screen.findByText(/no request changed.*now bound to the document/i)
			).toBeTruthy();
		});

		it("stays applyable when every offered row is unticked", async () => {
			// The same dead end one step over: a diff that *does* have rows, all of
			// which the user declines, must still let them onto the new document.
			diffSpec.mockResolvedValue(
				diffResponse({
					changed: [changed({ name: "My pets call", fields: [field("name", true)] })],
				})
			);
			renderSync();

			check();
			await screen.findByText(/the document has changed/i);
			// Nothing is ticked (the one changed field is the user's own name).
			expect(
				screen.getByRole("button", { name: /update the stored document/i })
			).toBeTruthy();
			expect(screen.getByText(/no request rows change/i)).toBeTruthy();
		});
	});

	it("never takes back a method the user edited, and offers it as its own row", async () => {
		// Issue #717's problem B, end to end: the document only rewords a summary,
		// but the apply used to write `method` unconditionally - reverting a HEAD
		// to GET with no row, no flag and nothing ticked. Mutation check: restore
		// `patch.method = draft.method` in `updateItem` and the first assertion
		// reddens.
		diffSpec.mockResolvedValue(
			diffResponse({
				changed: [
					changed({
						fields: [
							field("name"),
							{
								field: "method",
								current: "HEAD",
								next: "GET",
								userTouched: true,
							},
						],
					}),
				],
			})
		);
		renderSync();

		check();
		await screen.findByText(/the document has changed/i);
		apply();

		await waitFor(() => expect(syncSpec).toHaveBeenCalledTimes(1));
		const patch = (syncSpec.mock.calls[0][0] as SpecSyncRequest).update[0];
		expect(patch.method).toBeUndefined();
		// The identity still travels, and still records what the operation is.
		expect(patch.specOperation).toEqual(LIST_PETS);

		// It is a row the user can see and take, flagged as theirs - the treatment
		// `url` always had and `method` never did.
		check();
		await screen.findByText(/the document has changed/i);
		expect(screen.getByText("method")).toBeTruthy();
		expect(screen.getAllByText(/edited here/i)).toHaveLength(1);
		fireEvent.click(screen.getByRole("checkbox", { name: /apply method to list pets/i }));
		apply();

		await waitFor(() => expect(syncSpec).toHaveBeenCalledTimes(2));
		expect((syncSpec.mock.calls[1][0] as SpecSyncRequest).update[0].method).toBe("GET");
	});

	it("surfaces a failed apply and keeps the selection", async () => {
		syncSpec.mockRejectedValue(new Error("Request 'req_1' no longer exists"));
		renderSync();

		check();
		await screen.findByText(/the document has changed/i);
		apply();

		expect(await screen.findByText(/no longer exists/i)).toBeTruthy();
		// Still the diff, still ticked: nothing was written, so there is nothing
		// to re-check before trying again.
		expect(screen.getByRole("button", { name: /apply selected/i })).toBeTruthy();
	});
});

/*
 * Operations whose request the user deleted (#3031). The engine lists them apart
 * from `added` and never marks them safe; what this section owes is to draw them
 * unticked, say why, and send a tick as an ordinary create.
 */
describe("operations whose request the user deleted", () => {
	const GET_VET: SpecOperation = { operationId: "getVet", method: "GET", path: "/vets/{vetId}" };
	const GET_VET_BOX = { name: "Get a vet (GET /vets/{vetId})" };

	const declinedVet: SpecDiffDeclined = {
		operation: GET_VET,
		folder: "vets",
		draft: draft({ name: "Get a vet", url: "{{baseUrl}}/vets/{{vetId}}" }),
		safe: false,
	};

	async function renderDeclined(parts: Partial<SpecDiffResponse> = {}) {
		diffSpec.mockResolvedValue(diffResponse({ declined: [declinedVet], ...parts }));
		renderSync();
		check();
		await screen.findByText(/the document has changed/i);
	}

	it("lists them unticked, with the reason and the way back", async () => {
		await renderDeclined();

		expect(screen.getByText("Operations whose request you deleted")).toBeTruthy();
		expect(
			screen.getByText(
				"Unticked - you deleted these requests, so a sync does not bring them back. Tick one to create it again."
			)
		).toBeTruthy();
		expect((screen.getByRole("checkbox", GET_VET_BOX) as HTMLInputElement).checked).toBe(false);
		expect(screen.getByText(/1 operation whose request you deleted/i)).toBeTruthy();
	});

	it("omits the group and its count when nothing was declined", async () => {
		diffSpec.mockResolvedValue(RENAMED_SUMMARY);
		renderSync();
		check();
		await screen.findByText(/the document has changed/i);

		expect(screen.queryByText("Operations whose request you deleted")).toBeNull();
		expect(screen.queryByText(/whose request you deleted ·/i)).toBeNull();
	});

	it("does not call a diff with only declined operations document-level", async () => {
		// Mutation check: leave `declined` out of `documentLevelOnly` and the
		// explanation appears over a bucket the collection does map.
		await renderDeclined();

		expect(screen.queryByText(/document-level changes only/i)).toBeNull();
	});

	it("applies nothing of them by default, so only the document is stored", async () => {
		await renderDeclined();

		fireEvent.click(screen.getByRole("button", { name: /update the stored document/i }));

		await waitFor(() => expect(syncSpec).toHaveBeenCalledTimes(1));
		expect((syncSpec.mock.calls[0][0] as SpecSyncRequest).create).toEqual([]);
	});

	it("sends a tick as an ordinary create, and counts it in the apply summary", async () => {
		// Mutation checks: pre-tick them in `defaultSelection` and the unticked
		// case above reddens; drop the declined loop in `buildSyncPayload` and
		// this reddens at the payload.
		await renderDeclined();

		fireEvent.click(screen.getByRole("checkbox", GET_VET_BOX));
		expect(screen.getByText(/1 to create · 0 to update · 0 to delete/i)).toBeTruthy();
		apply();

		await waitFor(() => expect(syncSpec).toHaveBeenCalledTimes(1));
		const payload = syncSpec.mock.calls[0][0] as SpecSyncRequest;
		expect(payload.create).toHaveLength(1);
		expect(payload.create[0]).toMatchObject({ name: "Get a vet", specOperation: GET_VET });
		expect(payload.delete).toEqual([]);
	});

	it("asks for no delete confirm, since a tick deletes nothing", async () => {
		await renderDeclined();

		fireEvent.click(screen.getByRole("checkbox", GET_VET_BOX));
		apply();

		await waitFor(() => expect(syncSpec).toHaveBeenCalledTimes(1));
		expect(screen.queryByText(/apply and delete/i)).toBeNull();
	});
});

describe("Copy for agent on an operation row (#2047)", () => {
	const SENTINEL = "s3cr3t-sentinel";
	const writeText = vi.fn();

	const GET_PET: SpecOperation = { operationId: "getPet", method: "get", path: "/pets/{petId}" };
	const DELETE_PET: SpecOperation = { method: "DELETE", path: "/pets/{petId}" };

	const added: SpecDiffAdded = {
		operation: GET_PET,
		folder: "pets",
		draft: draft({ name: "Get a pet", url: `{{baseUrl}}/pets/{{petId}}?token=${SENTINEL}` }),
		safe: true,
	};
	const removed: SpecDiffRemoved = {
		requestId: "req_9",
		name: "Delete a pet",
		operation: DELETE_PET,
		safe: false,
	};

	beforeEach(() => {
		writeText.mockReset().mockResolvedValue(undefined);
		Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
		useToastStore.setState({ toasts: [] });
		diffSpec.mockResolvedValue(
			diffResponse({
				added: [added],
				removed: [removed],
				changed: [
					changed({
						fields: [
							{
								field: "url",
								current: `{{baseUrl}}/pets?token=${SENTINEL}`,
								next: "{{baseUrl}}/pets",
								userTouched: false,
							},
						],
					}),
				],
			})
		);
	});

	const copyButton = (operation: string) =>
		screen.getByRole("button", { name: `Copy ${operation} for agent` });

	/** The glyph a button shows now; `IconSwap` keeps the other one invisible beside it. */
	const liveGlyph = (button: HTMLElement) =>
		button.querySelector(".enter-fade svg")?.getAttribute("class") ?? "";

	async function renderDiff() {
		renderSync();
		check();
		await screen.findByText(/the document has changed/i);
	}

	it.each([
		[
			"a new operation",
			"GET /pets/{petId}",
			'Vayu spec operation "GET /pets/{petId}" in collection "Pets API" (col_1) ("getPet")',
		],
		[
			"a removed one",
			"DELETE /pets/{petId}",
			'Vayu spec operation "DELETE /pets/{petId}" in collection "Pets API" (col_1)',
		],
		[
			"a changed one",
			"GET /pets",
			'Vayu spec operation "GET /pets" in collection "Pets API" (col_1) ("listPets")',
		],
	])("copies the formatter's line for %s", async (_row, operation, line) => {
		await renderDiff();

		fireEvent.click(copyButton(operation));

		await waitFor(() => expect(writeText).toHaveBeenCalledTimes(1));
		expect(writeText).toHaveBeenCalledWith(line);
	});

	it("swaps the glyph to a check and raises no toast", async () => {
		await renderDiff();
		const button = copyButton("GET /pets/{petId}");
		expect(liveGlyph(button)).toContain("lucide-copy");

		fireEvent.click(button);

		await waitFor(() => expect(liveGlyph(button)).toContain("lucide-check"));
		expect(useToastStore.getState().toasts).toEqual([]);
	});

	it("keeps everything the draft and the field diff carry off the clipboard", async () => {
		await renderDiff();

		fireEvent.click(copyButton("GET /pets/{petId}"));
		fireEvent.click(copyButton("GET /pets"));

		await waitFor(() => expect(writeText).toHaveBeenCalledTimes(2));
		for (const [line] of writeText.mock.calls) expect(line).not.toContain(SENTINEL);
	});

	it("does not tick the row it sits beside", async () => {
		await renderDiff();
		const box = screen.getByRole("checkbox", { name: "Get a pet (GET /pets/{petId})" });
		const before = (box as HTMLInputElement).checked;

		fireEvent.click(copyButton("GET /pets/{petId}"));

		await waitFor(() => expect(writeText).toHaveBeenCalledTimes(1));
		expect((box as HTMLInputElement).checked).toBe(before);
	});
});

describe("the header tick of a list (#4101)", () => {
	const GET_VET: SpecOperation = { operationId: "getVet", method: "GET", path: "/vets/{vetId}" };

	const addedOp = (operation: SpecOperation, name: string): SpecDiffAdded => ({
		operation,
		folder: "pets",
		draft: draft({ name }),
		safe: true,
	});

	const ADDED = [addedOp(LIST_OWNERS, "List owners"), addedOp(GET_VET, "Get a vet")];
	const OWNERS_BOX = { name: "List owners (GET /owners)" };
	const VET_BOX = { name: "Get a vet (GET /vets/{vetId})" };

	/** Two changed requests, each with one field the document moved and one the user edited here. */
	const CHANGED = [
		changed({ fields: [field("name"), field("url", true)] }),
		changed({
			requestId: "req_2",
			name: "List owners call",
			boundOperation: LIST_OWNERS,
			operation: LIST_OWNERS,
			fields: [field("name"), field("url", true)],
		}),
	];

	const box = (name: string | RegExp) =>
		screen.getByRole("checkbox", { name }) as HTMLInputElement;

	async function renderDiff(parts: Partial<SpecDiffResponse>) {
		diffSpec.mockResolvedValue(diffResponse(parts));
		renderSync();
		check();
		await screen.findByText(/the document has changed/i);
	}

	it("unticks and reticks every new operation, reading mixed in between", async () => {
		await renderDiff({ added: ADDED });
		const header = box("Select all new operations");
		expect(header.checked).toBe(true);
		expect(header.indeterminate).toBe(false);

		fireEvent.click(header);

		expect(box(OWNERS_BOX.name).checked).toBe(false);
		expect(box(VET_BOX.name).checked).toBe(false);
		expect(header.checked).toBe(false);
		expect(header.indeterminate).toBe(false);

		fireEvent.click(box(VET_BOX.name));
		expect(header.checked).toBe(false);
		expect(header.indeterminate).toBe(true);

		fireEvent.click(header);

		expect(box(OWNERS_BOX.name).checked).toBe(true);
		expect(box(VET_BOX.name).checked).toBe(true);
		expect(header.indeterminate).toBe(false);
		apply();
		await waitFor(() => expect(syncSpec).toHaveBeenCalledTimes(1));
		expect((syncSpec.mock.calls[0][0] as SpecSyncRequest).create).toHaveLength(2);
	});

	it("unticks and reticks every changed request with the fields its own tick takes", async () => {
		await renderDiff({ changed: CHANGED });
		const header = box("Select all changed");
		expect(header.checked).toBe(true);

		fireEvent.click(header);

		expect(box(/apply changes to list pets/i).checked).toBe(false);
		expect(box(/apply changes to list owners call/i).checked).toBe(false);
		expect(header.checked).toBe(false);
		expect(header.indeterminate).toBe(false);

		fireEvent.click(box(/apply changes to list owners call/i));
		expect(header.indeterminate).toBe(true);

		fireEvent.click(header);

		expect(box(/apply changes to list pets/i).checked).toBe(true);
		expect(box(/apply changes to list owners call/i).checked).toBe(true);
		expect(header.checked).toBe(true);
		// The field the user edited here is not taken, by the header or by a row's own tick.
		expect(box(/apply name to list pets/i).checked).toBe(true);
		expect(box(/apply url to list pets/i).checked).toBe(false);
		expect(box(/apply url to list owners call/i).checked).toBe(false);
	});

	it("reads mixed when a request has been left without a field its tick takes", async () => {
		await renderDiff({ changed: CHANGED });
		const header = box("Select all changed");

		fireEvent.click(box(/apply name to list pets/i));

		expect(header.checked).toBe(false);
		expect(header.indeterminate).toBe(true);

		fireEvent.click(header);

		expect(box(/apply name to list pets/i).checked).toBe(true);
		expect(header.indeterminate).toBe(false);
	});

	it("keeps a field the user ticked by hand when the list is ticked whole", async () => {
		await renderDiff({ changed: CHANGED });
		const header = box("Select all changed");
		fireEvent.click(box(/apply url to list pets/i));
		expect(header.checked).toBe(true);

		fireEvent.click(box(/apply changes to list owners call/i));
		fireEvent.click(header);

		expect(box(/apply url to list pets/i).checked).toBe(true);
		expect(box(/apply url to list owners call/i).checked).toBe(false);
	});

	it("is drawn on New operations and Changed only, never on Removed or the declined group", async () => {
		await renderDiff({
			added: ADDED,
			changed: CHANGED,
			declined: [{ ...addedOp(GET_VET, "Get a vet"), safe: false }],
			removed: [{ requestId: "req_9", name: "Old call", operation: LIST_PETS, safe: false }],
		});

		const headers = screen.getAllByRole("checkbox", { name: /^select all/i });
		expect(headers.map((header) => header.getAttribute("aria-label"))).toEqual([
			"Select all new operations",
			"Select all changed",
		]);
		for (const title of [
			"Operations the document no longer declares",
			"Operations whose request you deleted",
		]) {
			const list = within(screen.getByRole("group", { name: title }));
			expect(list.queryByRole("checkbox", { name: /^select all/i })).toBeNull();
		}
	});

	it("gives each header its own hit target", async () => {
		await renderDiff({ added: ADDED, changed: CHANGED });

		for (const header of screen.getAllByRole("checkbox", { name: /^select all/i })) {
			expect(header.className).toContain("size-target");
		}
	});
});
