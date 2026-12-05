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
 * The "Tests run afterwards, on a sample" notice follows the dialog's own Scripts choice (#4201):
 * All deferred replays an inline-marked post-request script too, All inline replays none. Mutation
 * check: make `hasReplayedPostScript` ignore its override and the All deferred and All inline cases
 * red.
 */

import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, cleanup, fireEvent, within } from "@testing-library/react";
import { TooltipProvider } from "@/components/ui";
import type { ElementDef } from "@/types";
import LoadTestConfigDialog from "./index";

vi.mock("../OAuth2LoadTestGuard", () => ({ default: () => null }));
vi.mock("@/queries", () => ({
	useConfigQuery: () => ({ data: { entries: [] } }),
	useCollectionsQuery: () => ({ data: [] }),
	useFullCollectionRequests: () => ({ requestsByCollection: new Map(), isLoading: false }),
	useRequestDefaultsQuery: () => ({ data: { headers: [] } }),
}));
vi.mock("@/queries/collections", () => ({
	useUpdateCollectionMutation: () => ({
		mutate: vi.fn(),
		isPending: false,
		isError: false,
		error: null,
	}),
	useDataFileReadingMutation: () => ({
		mutate: vi.fn(),
		isPending: false,
		isError: false,
		error: null,
	}),
}));
vi.mock("@/services/data-files/read-declared", () => ({
	canReadDeclaredDataFile: () => false,
	readDeclaredDataFile: vi.fn(),
}));

const postScript = (config: Record<string, unknown> = {}): ElementDef => ({
	id: "post_1",
	kind: "script.post",
	enabled: true,
	config: { script: "pm.test('ok', () => {});", ...config },
});

function open(elementParts: ElementDef[]) {
	render(
		<LoadTestConfigDialog
			onClose={vi.fn()}
			onStart={vi.fn()}
			isStarting={false}
			hasPreRequestScript={false}
			hasInlinePreScript={false}
			elementParts={elementParts}
			isStreamingRequest={false}
			isMcpRequest={false}
			streamFieldError={null}
		/>,
		{ wrapper: TooltipProvider }
	);
}

const chooseScripts = (name: string) =>
	fireEvent.click(
		within(screen.getByRole("radiogroup", { name: /^scripts$/i })).getByRole("radio", { name })
	);
const notice = () => screen.queryByText("Tests run afterwards, on a sample");

beforeEach(() => {
	cleanup();
	localStorage.clear();
});

describe("the sampling notice under the Scripts choice", () => {
	it("hides once Scripts is All inline, and returns at As marked and All deferred", () => {
		open([postScript()]);
		expect(notice()).toBeInTheDocument();

		chooseScripts("All inline");
		expect(notice()).toBeNull();
		chooseScripts("All deferred");
		expect(notice()).toBeInTheDocument();
		chooseScripts("As marked");
		expect(notice()).toBeInTheDocument();
	});

	it("shows for a script marked inline only at All deferred", () => {
		open([postScript({ inline: true })]);
		expect(notice()).toBeNull();

		chooseScripts("All deferred");
		expect(notice()).toBeInTheDocument();
		chooseScripts("As marked");
		expect(notice()).toBeNull();
		chooseScripts("All inline");
		expect(notice()).toBeNull();
	});
});
