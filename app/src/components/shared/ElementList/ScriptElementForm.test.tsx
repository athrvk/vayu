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
 * Three defects reported from the 0.27.0 Elements tab (issue #1605), all in
 * this one form:
 *
 * 1. The editor box resolved `height="100%"` against an auto-height card, so
 *    Monaco laid out at zero height and typed text was invisible. jsdom cannot
 *    lay Monaco out either, so what is pinned here is the box's own inline
 *    style - a definite pixel height, never a percentage.
 * 2. `ScriptSnippets` read one shared boolean, so a `script.pre` and a
 *    `script.post` row on the same screen could not be expanded
 *    independently.
 * 3. The editor could not be resized at all. The handle below the box is
 *    pinned by keyboard (the reliable path in jsdom - `PanelResizeHandle`'s
 *    own test pins its handle the same way) and by a direct pointer-event
 *    dispatch for the drag path - the drag itself writes the box's
 *    `style.height` inside a `requestAnimationFrame` callback
 *    (`PanelResizeHandle`'s own rAF-coalescing, issue #1715), which jsdom
 *    never fires on its own, so the drag tests stub it to run synchronously.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, cleanup } from "@testing-library/react";
import { ScriptElementForm } from "./ScriptElementForm";
import { useLayoutStore } from "@/stores";
import type { ElementConfigSchema } from "@/types";
import type { ScriptCompletion } from "@/types/domain";
import { INTL_MARKER_OWNER } from "@/lib/script-intl-diagnostics";
import {
	DEFAULT_SCRIPT_EDITOR_HEIGHT,
	SCRIPT_EDITOR_HEIGHT_PAGE_STEP,
	SCRIPT_EDITOR_HEIGHT_STEP,
	SCRIPT_EDITOR_MAX_HEIGHT,
	SCRIPT_EDITOR_MIN_HEIGHT,
} from "@/constants/layout";

const mounts = vi.hoisted(() => ({
	onMount: undefined as undefined | ((...args: never[]) => void),
}));

vi.mock("@/components/ui", async (importOriginal) => ({
	...(await importOriginal<typeof import("@/components/ui")>()),
	CodeEditor: ({
		ariaLabel,
		onMount,
	}: {
		ariaLabel: string;
		onMount?: (...args: never[]) => void;
	}) => {
		mounts.onMount = onMount;
		return <div data-testid={`code-editor-${ariaLabel}`} />;
	},
}));

const completions = vi.hoisted(() => ({
	value: undefined as undefined | { completions: ScriptCompletion[] },
}));

vi.mock("@/queries", async (importOriginal) => ({
	...(await importOriginal<typeof import("@/queries")>()),
	useScriptCompletionsQuery: () => ({
		data: completions.value,
		isPending: false,
		isError: false,
	}),
}));

beforeEach(() => {
	completions.value = undefined;
	useLayoutStore.setState({
		scriptEditorHeights: {},
		scriptEditorHeightDefault: DEFAULT_SCRIPT_EDITOR_HEIGHT,
		scriptSnippetsCollapsed: true,
	});
});

afterEach(() => {
	cleanup();
});

const EDITOR_LABEL = {
	"script.pre": "Pre-request script",
	"script.post": "Post-request script",
	"script.setup": "Setup script",
	"script.teardown": "Teardown script",
} as const;

type ScriptKind = keyof typeof EDITOR_LABEL;

function renderForm(kind: ScriptKind = "script.pre", id = "s1") {
	const onChange = vi.fn();
	render(
		<ScriptElementForm
			id={id}
			kind={kind}
			config={{}}
			description="A test description."
			onChange={onChange}
		/>
	);
	return {
		onChange,
		box: screen.getByTestId(`code-editor-${EDITOR_LABEL[kind]}`).parentElement!,
	};
}

function heightHandle() {
	return screen.getByRole("separator");
}

describe("ScriptElementForm's editor box", () => {
	it("gets a definite pixel height, equal to the store's default, not a percentage of an absent ancestor", () => {
		const { box } = renderForm();

		expect(box).toHaveStyle({ height: `${DEFAULT_SCRIPT_EDITOR_HEIGHT}px` });
		expect(box.className).toContain("min-h-0");
	});

	it("reads whatever height the store already holds", () => {
		useLayoutStore.setState({ scriptEditorHeights: { s1: 240 } });
		const { box } = renderForm();

		expect(box).toHaveStyle({ height: "240px" });
	});
});

describe("the editor's name, by kind", () => {
	it.each(Object.entries(EDITOR_LABEL) as [ScriptKind, string][])(
		"%s is labelled %s on the editor and its resize handle",
		(kind, label) => {
			renderForm(kind);

			expect(screen.getByTestId(`code-editor-${label}`)).toBeInTheDocument();
			expect(screen.getByRole("separator")).toHaveAttribute(
				"aria-label",
				`${label} editor height`
			);
		}
	);
});

const SNIPPETS: ScriptCompletion[] = [
	{
		label: "Set a header",
		kind: 28,
		insertText: "pm.request.headers['X'] = 'v';",
		detail: "",
		documentation: "",
		context: "pre",
		group: "Request",
	},
	{
		label: "Test: Status code",
		kind: 28,
		insertText: "pm.test('ok', () => pm.response.to.have.status(200));",
		detail: "",
		documentation: "",
		context: "test",
		group: "Tests",
	},
	{
		label: "Set environment variable",
		kind: 28,
		insertText: "pm.environment.set('k', 'v');",
		detail: "",
		documentation: "",
		context: "both",
		group: "Variables",
	},
];

describe("the snippets offered, by kind", () => {
	function offered(kind: ScriptKind) {
		completions.value = { completions: SNIPPETS };
		useLayoutStore.setState({ scriptSnippetsCollapsed: false });
		renderForm(kind);
		return SNIPPETS.map((s) => s.label).filter((label) => screen.queryByText(label));
	}

	it.each([
		["script.pre", ["Set a header", "Set environment variable"]],
		["script.post", ["Test: Status code", "Set environment variable"]],
		["script.setup", ["Set environment variable"]],
		["script.teardown", ["Set environment variable"]],
	] as const)("%s lists %j", (kind, expected) => {
		// A setup or teardown script has no request and no response, so it is never
		// offered a template that reads either.
		expect(offered(kind).sort()).toEqual([...expected].sort());
	});
});

/**
 * `script.pre` / `script.post` carry `config.inline` in the engine's schema
 * (`x-vayu-group: advanced`); `script.setup` / `script.teardown` do not (#3457).
 */
const INLINE_SCHEMA: ElementConfigSchema = {
	type: "object",
	properties: {
		script: { type: "string", title: "Script" },
		inline: {
			type: "boolean",
			title: "Run inline",
			description: "Runs on the load path's own hooks.",
			default: false,
			"x-vayu-group": "advanced",
		},
	},
	required: ["script"],
};

const NO_INLINE_SCHEMA: ElementConfigSchema = {
	type: "object",
	properties: { script: { type: "string", title: "Script" } },
	required: ["script"],
};

describe("the advanced options under the editor (#3457)", () => {
	function renderWithSchema(
		kind: ScriptKind,
		schema: ElementConfigSchema | undefined,
		config: Record<string, unknown> = { script: "pm.log('x');" }
	) {
		const onChange = vi.fn();
		const view = render(
			<ScriptElementForm
				id="s1"
				kind={kind}
				config={config}
				description="A test description."
				schema={schema}
				onChange={onChange}
			/>
		);
		return { onChange, ...view };
	}

	it.each(["script.pre", "script.post"] as const)(
		"%s offers a Run inline switch that writes inline: true, keeping the script",
		(kind) => {
			const { onChange } = renderWithSchema(kind, INLINE_SCHEMA);

			// Closed for a fresh element: the editor is what the card is for.
			expect(screen.queryByRole("switch", { name: /run inline/i })).not.toBeInTheDocument();
			fireEvent.click(screen.getByRole("button", { name: /advanced/i }));
			fireEvent.click(screen.getByRole("switch", { name: /run inline/i }));

			expect(onChange).toHaveBeenCalledWith({ script: "pm.log('x');", inline: true });
		}
	);

	it("opens the disclosure on an element that already sets inline, and turning it off writes false", () => {
		const { onChange } = renderWithSchema("script.pre", INLINE_SCHEMA, {
			script: "pm.log('x');",
			inline: true,
		});

		const toggle = screen.getByRole("switch", { name: /run inline/i });
		expect(toggle).toBeChecked();
		fireEvent.click(toggle);

		// `GenericElementForm` stores the boolean rather than removing the key.
		expect(onChange).toHaveBeenCalledWith({ script: "pm.log('x');", inline: false });
	});

	it.each([
		["a setup script, whose schema has no inline", "script.setup", NO_INLINE_SCHEMA],
		["a teardown script, whose schema has no inline", "script.teardown", NO_INLINE_SCHEMA],
		["an element of a kind the engine no longer serves", "script.pre", undefined],
	] as const)("renders no advanced section for %s", (_name, kind, schema) => {
		const { container } = renderWithSchema(kind, schema);

		expect(screen.queryByRole("button", { name: /advanced/i })).not.toBeInTheDocument();
		expect(screen.queryByText(/takes no configuration/i)).not.toBeInTheDocument();
		// No stray empty wrapper after the snippets disclosure either: the form's
		// children are the intro, the editor box and the snippets, nothing more.
		expect(container.firstElementChild?.children).toHaveLength(3);
	});
});

describe("the resize handle", () => {
	it("is a focusable, labelled window splitter announcing the current height", () => {
		renderForm("script.post");
		const handle = heightHandle();

		expect(handle).toHaveAttribute("tabindex", "0");
		expect(handle).toHaveAttribute("aria-label", "Post-request script editor height");
		expect(handle).toHaveAttribute("aria-valuenow", String(DEFAULT_SCRIPT_EDITOR_HEIGHT));
		expect(handle).toHaveAttribute("aria-valuemin", String(SCRIPT_EDITOR_MIN_HEIGHT));
		expect(handle).toHaveAttribute("aria-valuemax", String(SCRIPT_EDITOR_MAX_HEIGHT));
	});

	it("nudges the height by the step on ArrowDown/ArrowUp, written immediately - no debounce", () => {
		renderForm();
		const handle = heightHandle();

		fireEvent.keyDown(handle, { key: "ArrowDown" });
		expect(useLayoutStore.getState().scriptEditorHeights.s1).toBe(
			DEFAULT_SCRIPT_EDITOR_HEIGHT + SCRIPT_EDITOR_HEIGHT_STEP
		);

		fireEvent.keyDown(handle, { key: "ArrowUp" });
		expect(useLayoutStore.getState().scriptEditorHeights.s1).toBe(DEFAULT_SCRIPT_EDITOR_HEIGHT);
	});

	it("clamps at the floor", () => {
		useLayoutStore.setState({ scriptEditorHeights: { s1: SCRIPT_EDITOR_MIN_HEIGHT } });
		renderForm();

		fireEvent.keyDown(heightHandle(), { key: "ArrowUp" });

		expect(useLayoutStore.getState().scriptEditorHeights.s1).toBe(SCRIPT_EDITOR_MIN_HEIGHT);
	});

	it("clamps at the ceiling", () => {
		useLayoutStore.setState({ scriptEditorHeights: { s1: SCRIPT_EDITOR_MAX_HEIGHT } });
		renderForm();

		fireEvent.keyDown(heightHandle(), { key: "ArrowDown" });

		expect(useLayoutStore.getState().scriptEditorHeights.s1).toBe(SCRIPT_EDITOR_MAX_HEIGHT);
	});

	it("drags to a new height, previewing every frame via a direct style write and committing once on release", async () => {
		const rafSpy = vi
			.spyOn(window, "requestAnimationFrame")
			.mockImplementation((cb: FrameRequestCallback) => {
				cb(0);
				return 0;
			});
		const { box } = renderForm();
		const handle = heightHandle();

		fireEvent.pointerDown(handle, { clientY: 100, pointerId: 1 });
		window.dispatchEvent(new PointerEvent("pointermove", { clientY: 140, pointerId: 1 }));

		// The frame-by-frame preview is a direct DOM write, not a re-render: the
		// store has not been touched yet, so "s1" still has no entry of its own,
		// but the box's own inline style already shows the live height.
		expect(box).toHaveStyle({ height: `${DEFAULT_SCRIPT_EDITOR_HEIGHT + 40}px` });
		expect(useLayoutStore.getState().scriptEditorHeights.s1).toBeUndefined();

		window.dispatchEvent(new PointerEvent("pointerup", { pointerId: 1 }));

		// The one commit the whole drag makes, with the exact value the last
		// frame already painted - no revert-then-jump, because there is nothing
		// left to jump from.
		expect(useLayoutStore.getState().scriptEditorHeights.s1).toBe(
			DEFAULT_SCRIPT_EDITOR_HEIGHT + 40
		);
		expect(box).toHaveStyle({ height: `${DEFAULT_SCRIPT_EDITOR_HEIGHT + 40}px` });

		rafSpy.mockRestore();
	});

	it("coalesces several moves within one frame into a single scheduled write", () => {
		// A macrotask, not a synchronous callback: `PanelResizeHandle.test.tsx`'s
		// `stubAnimationFrame` does the same, because a callback that runs
		// inline never leaves a frame "pending" for a second `pointermove` to
		// observe - `if (rafIdRef.current !== null) return` would never see a
		// non-null ref to return on.
		vi.useFakeTimers();
		const rafSpy = vi.fn((cb: FrameRequestCallback) => setTimeout(() => cb(0), 0) as never);
		vi.stubGlobal("requestAnimationFrame", rafSpy);
		const { box } = renderForm();
		const handle = heightHandle();
		// React's own scheduler can call requestAnimationFrame during mount,
		// unrelated to the drag - only calls from here on are the resize
		// handler's.
		rafSpy.mockClear();

		fireEvent.pointerDown(handle, { clientY: 100, pointerId: 1 });
		window.dispatchEvent(new PointerEvent("pointermove", { clientY: 140, pointerId: 1 }));
		window.dispatchEvent(new PointerEvent("pointermove", { clientY: 160, pointerId: 1 }));

		// One frame requested for both moves, and the box has painted nothing
		// yet - the frame hasn't run.
		expect(rafSpy).toHaveBeenCalledTimes(1);
		expect(box).toHaveStyle({ height: `${DEFAULT_SCRIPT_EDITOR_HEIGHT}px` });

		vi.runAllTimers();

		// The single frame paints the *latest* move, not the first - the
		// coalescing drops intermediate positions, never the final one.
		expect(box).toHaveStyle({ height: `${DEFAULT_SCRIPT_EDITOR_HEIGHT + 60}px` });

		window.dispatchEvent(new PointerEvent("pointerup", { pointerId: 1 }));
		expect(useLayoutStore.getState().scriptEditorHeights.s1).toBe(
			DEFAULT_SCRIPT_EDITOR_HEIGHT + 60
		);

		vi.useRealTimers();
		vi.unstubAllGlobals();
	});

	it("cancels a still-pending frame on release rather than painting after the commit", () => {
		// A manual capture-and-never-flush stub, not the macrotask one above:
		// stubbing both `requestAnimationFrame` and `cancelAnimationFrame`
		// together under `vi.useFakeTimers()` collides with `ScriptSnippets`'
		// own Radix Collapsible, which schedules its own frame in the same
		// tree - Vitest's fake-timer bookkeeping then sees a timer "created
		// with setTimeout" get "cleared with cancelAnimationFrame" and throws.
		// `vi.spyOn` alone never touches Vitest's timer registry, so it
		// doesn't collide with whatever else in the tree also calls these.
		const held: { frame: FrameRequestCallback | null } = { frame: null };
		const rafSpy = vi
			.spyOn(window, "requestAnimationFrame")
			.mockImplementation((cb: FrameRequestCallback) => {
				held.frame = cb;
				return 7;
			});
		const cancelSpy = vi.spyOn(window, "cancelAnimationFrame").mockImplementation(() => {});
		renderForm();
		const handle = heightHandle();

		fireEvent.pointerDown(handle, { clientY: 100, pointerId: 1 });
		window.dispatchEvent(new PointerEvent("pointermove", { clientY: 140, pointerId: 1 }));
		// Released before the browser ever ran the scheduled frame.
		window.dispatchEvent(new PointerEvent("pointerup", { pointerId: 1 }));

		expect(cancelSpy).toHaveBeenCalledWith(7);
		// The commit still lands with the drag's last computed height, even
		// though no frame ever painted it - onUp reads its own `liveHeight`
		// closure variable, not the DOM. The frame is never flushed (`held.frame`
		// is intentionally left uncalled), matching a real cancelled frame.
		expect(useLayoutStore.getState().scriptEditorHeights.s1).toBe(
			DEFAULT_SCRIPT_EDITOR_HEIGHT + 40
		);
		void held;

		rafSpy.mockRestore();
		cancelSpy.mockRestore();
	});

	it("clamps a drag past the ceiling", () => {
		const rafSpy = vi
			.spyOn(window, "requestAnimationFrame")
			.mockImplementation((cb: FrameRequestCallback) => {
				cb(0);
				return 0;
			});
		renderForm();
		const handle = heightHandle();

		fireEvent.pointerDown(handle, { clientY: 0, pointerId: 1 });
		window.dispatchEvent(
			new PointerEvent("pointermove", {
				clientY: SCRIPT_EDITOR_MAX_HEIGHT * 2,
				pointerId: 1,
			})
		);
		window.dispatchEvent(new PointerEvent("pointerup", { pointerId: 1 }));

		expect(useLayoutStore.getState().scriptEditorHeights.s1).toBe(SCRIPT_EDITOR_MAX_HEIGHT);

		rafSpy.mockRestore();
	});

	// A touch interruption or an OS overlay taking the gesture mid-drag used to
	// leave the listeners attached and the store never written - `pointerup`
	// just never came. `pointercancel` aborts instead: the box's live preview
	// reverts to where the drag started, and nothing is committed.
	it("aborts on pointercancel - the box reverts and nothing is written", () => {
		const rafSpy = vi
			.spyOn(window, "requestAnimationFrame")
			.mockImplementation((cb: FrameRequestCallback) => {
				cb(0);
				return 0;
			});
		const { box } = renderForm();
		const handle = heightHandle();

		fireEvent.pointerDown(handle, { clientY: 100, pointerId: 1 });
		window.dispatchEvent(new PointerEvent("pointermove", { clientY: 140, pointerId: 1 }));
		expect(box).toHaveStyle({ height: `${DEFAULT_SCRIPT_EDITOR_HEIGHT + 40}px` });

		window.dispatchEvent(new PointerEvent("pointercancel", { pointerId: 1 }));

		expect(box).toHaveStyle({ height: `${DEFAULT_SCRIPT_EDITOR_HEIGHT}px` });
		expect(useLayoutStore.getState().scriptEditorHeights.s1).toBeUndefined();

		rafSpy.mockRestore();
	});

	// Page/Home/End/reset - the gap this row's keyboard handling had against
	// `PanelResizeHandle`'s before both shared `useResizeGesture` (#1738).
	it("jumps with Page keys, Home/End, and resets with Enter", () => {
		renderForm();
		const handle = heightHandle();

		fireEvent.keyDown(handle, { key: "PageDown" });
		expect(useLayoutStore.getState().scriptEditorHeights.s1).toBe(
			DEFAULT_SCRIPT_EDITOR_HEIGHT + SCRIPT_EDITOR_HEIGHT_PAGE_STEP
		);
		fireEvent.keyUp(handle, { key: "PageDown" });

		fireEvent.keyDown(handle, { key: "PageUp" });
		expect(useLayoutStore.getState().scriptEditorHeights.s1).toBe(DEFAULT_SCRIPT_EDITOR_HEIGHT);
		fireEvent.keyUp(handle, { key: "PageUp" });

		fireEvent.keyDown(handle, { key: "End" });
		expect(useLayoutStore.getState().scriptEditorHeights.s1).toBe(SCRIPT_EDITOR_MAX_HEIGHT);

		fireEvent.keyDown(handle, { key: "Home" });
		expect(useLayoutStore.getState().scriptEditorHeights.s1).toBe(SCRIPT_EDITOR_MIN_HEIGHT);

		fireEvent.keyDown(handle, { key: "Enter" });
		expect(useLayoutStore.getState().scriptEditorHeights.s1).toBe(DEFAULT_SCRIPT_EDITOR_HEIGHT);
	});

	it("resets to the default on a double-click, like the panel handles (#4185)", () => {
		renderForm();
		const handle = heightHandle();

		fireEvent.keyDown(handle, { key: "End" });
		expect(useLayoutStore.getState().scriptEditorHeights.s1).toBe(SCRIPT_EDITOR_MAX_HEIGHT);

		fireEvent.doubleClick(handle);

		expect(useLayoutStore.getState().scriptEditorHeights.s1).toBe(DEFAULT_SCRIPT_EDITOR_HEIGHT);
	});

	// Holding an arrow key auto-repeats every 30-100 ms (#1738) - slower than
	// a frame, so a per-frame coalesce still writes once per repeat. A single
	// press still commits immediately (the test above); a held key's repeats
	// are throttled on time and flushed on release.
	it("throttles a held key's repeats on time, flushed on release", () => {
		vi.useFakeTimers();
		renderForm();
		const handle = heightHandle();

		fireEvent.keyDown(handle, { key: "ArrowDown", repeat: true });
		vi.advanceTimersByTime(40);
		fireEvent.keyDown(handle, { key: "ArrowDown", repeat: true });
		vi.advanceTimersByTime(40);
		// Nothing committed yet - both repeats landed inside one interval.
		expect(useLayoutStore.getState().scriptEditorHeights.s1).toBeUndefined();

		fireEvent.keyUp(handle, { key: "ArrowDown" });
		expect(useLayoutStore.getState().scriptEditorHeights.s1).toBe(
			DEFAULT_SCRIPT_EDITOR_HEIGHT + SCRIPT_EDITOR_HEIGHT_STEP * 2
		);

		vi.useRealTimers();
	});
});

/**
 * Issue #1643 part 2: `scriptEditorHeight` used to be one number for every
 * script row, so dragging any one row's handle resized every other one too.
 * Mutation check: have `ScriptElementForm` key `scriptEditorHeights` by `kind`
 * instead of `id` (both rows below are `script.pre`/`script.post`, distinct
 * kinds, so that alone would still pass) - key it by a constant instead, and
 * the first case here reds because dragging "s1" would then also move "s2".
 */
describe("the editor height, per row", () => {
	function renderTwoRows() {
		render(
			<>
				<ScriptElementForm
					id="s1"
					kind="script.pre"
					config={{}}
					description="Runs before the request is sent."
					onChange={() => {}}
				/>
				<ScriptElementForm
					id="s2"
					kind="script.post"
					config={{}}
					description="Runs after the response is received."
					onChange={() => {}}
				/>
			</>
		);
		const [preBox, postBox] = screen
			.getAllByTestId(/^code-editor-/)
			.map((editor) => editor.parentElement!);
		const [preHandle, postHandle] = screen.getAllByRole("separator");
		return { preBox, postBox, preHandle, postHandle };
	}

	it("dragging one row's handle leaves the other row's height unchanged", () => {
		const rafSpy = vi
			.spyOn(window, "requestAnimationFrame")
			.mockImplementation((cb: FrameRequestCallback) => {
				cb(0);
				return 0;
			});
		const { preBox, postBox, preHandle } = renderTwoRows();

		fireEvent.pointerDown(preHandle, { clientY: 0, pointerId: 1 });
		window.dispatchEvent(new PointerEvent("pointermove", { clientY: 40, pointerId: 1 }));
		window.dispatchEvent(new PointerEvent("pointerup", { pointerId: 1 }));

		expect(preBox).toHaveStyle({ height: `${DEFAULT_SCRIPT_EDITOR_HEIGHT + 40}px` });
		expect(postBox).toHaveStyle({ height: `${DEFAULT_SCRIPT_EDITOR_HEIGHT}px` });
		expect(useLayoutStore.getState().scriptEditorHeights).toEqual({
			s1: DEFAULT_SCRIPT_EDITOR_HEIGHT + 40,
		});
		expect(useLayoutStore.getState().scriptEditorHeightDefault).toBe(
			DEFAULT_SCRIPT_EDITOR_HEIGHT + 40
		);

		rafSpy.mockRestore();
	});

	it("double-clicking one row's handle resets that row and leaves the other row's height alone (#4185)", () => {
		useLayoutStore.setState({
			scriptEditorHeights: { s1: 300, s2: 340 },
			scriptEditorHeightDefault: 340,
		});
		const { preBox, postBox, preHandle } = renderTwoRows();

		fireEvent.doubleClick(preHandle);

		expect(preBox).toHaveStyle({ height: `${DEFAULT_SCRIPT_EDITOR_HEIGHT}px` });
		expect(postBox).toHaveStyle({ height: "340px" });
		expect(useLayoutStore.getState().scriptEditorHeights).toEqual({
			s1: DEFAULT_SCRIPT_EDITOR_HEIGHT,
			s2: 340,
		});
	});

	it("starts a freshly mounted row with no entry of its own from the shared default", () => {
		useLayoutStore.setState({
			scriptEditorHeights: { s1: 300 },
			scriptEditorHeightDefault: 300,
		});

		const { box } = renderForm("script.pre", "s3");

		expect(box).toHaveStyle({ height: "300px" });
	});
});

describe("the Snippets disclosure, per row", () => {
	it("keeps two script rows independent - opening one leaves the other closed", () => {
		render(
			<>
				<ScriptElementForm
					id="s1"
					kind="script.pre"
					config={{}}
					description="Runs before the request is sent."
					onChange={() => {}}
				/>
				<ScriptElementForm
					id="s2"
					kind="script.post"
					config={{}}
					description="Runs after the response is received."
					onChange={() => {}}
				/>
			</>
		);
		const [preToggle, postToggle] = screen.getAllByRole("button", { name: /snippets/i });
		expect(preToggle).toHaveAttribute("aria-expanded", "false");
		expect(postToggle).toHaveAttribute("aria-expanded", "false");

		fireEvent.click(preToggle);

		expect(preToggle).toHaveAttribute("aria-expanded", "true");
		expect(postToggle).toHaveAttribute("aria-expanded", "false");
	});

	it("seeds a fresh row from the store's default", () => {
		useLayoutStore.setState({ scriptSnippetsCollapsed: false });
		renderForm();

		expect(screen.getByRole("button", { name: /snippets/i })).toHaveAttribute(
			"aria-expanded",
			"true"
		);
	});

	it("writes the toggle back as the default the next row opened will start from", () => {
		renderForm();
		fireEvent.click(screen.getByRole("button", { name: /snippets/i }));

		expect(useLayoutStore.getState().scriptSnippetsCollapsed).toBe(false);
	});
});

describe("the editor's Intl warning (#3129)", () => {
	function mountEditor(script: string) {
		const setModelMarkers = vi.fn();
		const disposeListeners: (() => void)[] = [];
		const model = {
			getValue: () => script,
			getPositionAt: (offset: number) => ({ lineNumber: 1, column: offset + 1 }),
			isDisposed: () => false,
			onDidChangeContent: () => ({ dispose: () => {} }),
		};
		const editor = {
			getModel: () => model,
			onDidChangeModel: () => ({ dispose: () => {} }),
			onDidDispose: (listener: () => void) => {
				disposeListeners.push(listener);
				return { dispose: () => {} };
			},
		};
		const monaco = { MarkerSeverity: { Warning: 4 }, editor: { setModelMarkers } };
		renderForm();
		(mounts.onMount as (...args: unknown[]) => void)(editor, monaco);
		return {
			setModelMarkers,
			model,
			disposeEditor: () => disposeListeners.forEach((l) => l()),
		};
	}

	it("marks a bare Intl in the script it mounts with, and clears it with the editor", () => {
		const { setModelMarkers, model, disposeEditor } = mountEditor("Intl.NumberFormat");

		expect(setModelMarkers).toHaveBeenCalledWith(model, INTL_MARKER_OWNER, [
			expect.objectContaining({ severity: 4, startColumn: 1, endColumn: 5 }),
		]);

		disposeEditor();
		expect(setModelMarkers).toHaveBeenLastCalledWith(model, INTL_MARKER_OWNER, []);
	});

	it("marks nothing in a script without one", () => {
		const { setModelMarkers } = mountEditor("pm.test('ok', () => {});");

		expect(setModelMarkers).not.toHaveBeenCalled();
	});
});
