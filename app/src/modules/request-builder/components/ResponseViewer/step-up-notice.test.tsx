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
 * A 403 `insufficient_scope` names the scopes it needs and offers one person's
 * re-authorization with them added (#3766). The classification is the engine's
 * (`POST /oauth2/step-up`, stubbed here), and the pane never retries by itself.
 * An inherited OAuth 2.0 config steps up too, and the widened scope is written
 * to the collection that owns it (#4031).
 *
 * Mutation checks, each run and reverted: reading only the request's own
 * `auth.config` fails "steps up an inherited config"; writing an inherited
 * config through `updateField("auth")` fails it too; building the write from the
 * config the callout first rendered with (`useRef(config).current`) fails
 * "writes the owner's config as it stands when the sign-in lands"; dropping
 * `markTyped` from `store` fails both "types the widened scope" cases; dropping
 * the `withDiscoveredValues` branch fails "writes what a discovered start
 * filled"; rendering the Re-authorize button for every grant fails "names the
 * scopes without a sign-in"; removing the toast `.catch` fails "says so when the
 * collection write fails"; keeping the callout mounted once the owner leaves
 * OAuth 2.0 fails "writes nothing once the owner is no longer on OAuth 2.0".
 */

import { describe, it, expect, vi, beforeEach } from "vitest";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { TooltipProvider } from "@/components/ui/tooltip";
import { queryKeys } from "@/queries/keys";
import { useToastStore } from "@/stores";
import type { Collection, OAuth2Config, RequestAuth } from "@/types";
import type { ResponseState } from "../../types";

vi.mock("@/components/shared/CodeEditor", () => ({
	CodeEditor: () => <div data-testid="code-editor" />,
}));

const classify = vi.fn();
vi.mock("@/services/api", () => ({
	apiService: { classifyOAuth2StepUp: (...a: unknown[]) => classify(...a) as unknown },
}));

const authorize = vi.fn();
vi.mock("@/services/oauth/authorize", () => ({
	runInteractiveAuthorization: (...a: unknown[]) => authorize(...a) as unknown,
}));
vi.mock("@/services/notify", async (importOriginal) => ({
	...(await importOriginal<typeof import("@/services/notify")>()),
	systemNotify: { post: vi.fn(), availability: vi.fn() },
}));

const updateField = vi.fn();
const builder = vi.hoisted(() => ({
	response: null as ResponseState | null,
	auth: { mode: "none" } as RequestAuth,
	ancestors: [] as Collection[],
}));
vi.mock("../../context", () => ({
	useRequestBuilderContext: () => ({
		response: builder.response,
		isExecuting: false,
		request: { id: "req_1", collectionId: "col_leaf", auth: builder.auth },
		updateField,
		resolveString: (s: string) => s,
	}),
}));

const mutateAsync = vi.fn();
vi.mock("@/queries/collections", async (importOriginal) => ({
	...(await importOriginal<typeof import("@/queries/collections")>()),
	useCollectionAncestors: () => builder.ancestors,
	useUpdateCollectionMutation: () => ({ mutateAsync }),
}));

const { default: ResponseViewer } = await import("./index");

const CONFIG: OAuth2Config = {
	grantType: "authorization_code",
	authorizationUrl: "https://auth.example.com/authorize",
	accessTokenUrl: "https://auth.example.com/token",
	clientId: "cid",
	scope: "mcp:read",
};
const CHALLENGE = 'Bearer error="insufficient_scope", scope="mcp:write"';
const STEP_UP = {
	stepUp: true,
	error: "insufficient_scope",
	requiredScopes: ["mcp:write"],
	scope: "mcp:read mcp:write",
	description: "",
};

function collection(id: string, name: string, auth: Collection["auth"]): Collection {
	return {
		id,
		name,
		description: "",
		order: 0,
		variables: {},
		auth,
		elements: [],
		createdAt: "2026-01-01T00:00:00Z",
		updatedAt: "2026-01-01T00:00:00Z",
	};
}

function renderWith(
	response: Partial<ResponseState>,
	auth: RequestAuth,
	seed?: (client: QueryClient) => void
) {
	builder.auth = auth;
	builder.response = {
		status: 403,
		statusText: "Forbidden",
		headers: { "www-authenticate": CHALLENGE },
		body: "",
		size: 0,
		time: 5,
		...response,
	};
	const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
	seed?.(client);
	const tree = () => (
		<QueryClientProvider client={client}>
			<TooltipProvider>
				<ResponseViewer />
			</TooltipProvider>
		</QueryClientProvider>
	);
	const { rerender } = render(tree());
	return { rerender: () => rerender(tree()) };
}

/** A request inheriting from `col_leaf`, under a root carrying @p rootAuth. */
function renderInherited(
	rootAuth: Collection["auth"],
	leafAuth: Collection["auth"] = { mode: "none" }
) {
	builder.ancestors = [
		collection("col_root", "Acme tools", rootAuth),
		collection("col_leaf", "Writes", leafAuth),
	];
	return renderWith({}, { mode: "inherit" });
}

const reauthorize = () => screen.queryByRole("button", { name: "Re-authorize" });

beforeEach(() => {
	classify.mockReset();
	authorize.mockReset();
	updateField.mockReset();
	mutateAsync.mockReset();
	builder.ancestors = [];
	useToastStore.setState({ toasts: [] });
});

describe("a 403 the engine classifies as a step-up", () => {
	it("asks the engine with the challenge and the scope already requested", async () => {
		classify.mockResolvedValue(STEP_UP);
		renderWith({}, { mode: "oauth2", config: CONFIG });

		expect(await screen.findByText("More scope needed")).toBeInTheDocument();
		expect(classify).toHaveBeenCalledWith({ wwwAuthenticate: [CHALLENGE], scope: "mcp:read" });
		expect(screen.getByText("mcp:write")).toBeInTheDocument();
		expect(screen.queryByText(/comes from/)).toBeNull();
	});

	it("re-authorizes with the union of scopes and stores it in the request's config", async () => {
		classify.mockResolvedValue(STEP_UP);
		authorize.mockResolvedValue({ cacheKey: "k" });
		renderWith({}, { mode: "oauth2", config: CONFIG });

		fireEvent.click(await screen.findByRole("button", { name: "Re-authorize" }));

		await waitFor(() => expect(updateField).toHaveBeenCalledTimes(1));
		expect(authorize).toHaveBeenCalledWith(
			{ ...CONFIG, scope: "mcp:read mcp:write" },
			expect.any(AbortSignal)
		);
		expect(updateField).toHaveBeenCalledWith("auth", {
			mode: "oauth2",
			config: { ...CONFIG, scope: "mcp:read mcp:write" },
		});
	});

	it("types the widened scope, so Discover again keeps it", async () => {
		classify.mockResolvedValue(STEP_UP);
		authorize.mockResolvedValue({ cacheKey: "k" });
		renderWith(
			{},
			{
				mode: "oauth2",
				config: { ...CONFIG, discoveredFields: ["scope", "accessTokenUrl"] },
			}
		);

		fireEvent.click(await screen.findByRole("button", { name: "Re-authorize" }));

		await waitFor(() => expect(updateField).toHaveBeenCalledTimes(1));
		expect(updateField).toHaveBeenCalledWith("auth", {
			mode: "oauth2",
			config: {
				...CONFIG,
				scope: "mcp:read mcp:write",
				discoveredFields: ["accessTokenUrl"],
			},
		});
	});

	it("stores nothing when the sign-in fails", async () => {
		classify.mockResolvedValue(STEP_UP);
		authorize.mockRejectedValue(new Error("access_denied"));
		renderWith({}, { mode: "oauth2", config: CONFIG });

		fireEvent.click(await screen.findByRole("button", { name: "Re-authorize" }));

		await waitFor(() => expect(authorize).toHaveBeenCalledTimes(1));
		await waitFor(() => expect(reauthorize()).toBeEnabled());
		expect(updateField).not.toHaveBeenCalled();
	});

	it("names the scopes without a sign-in for a grant that has none", async () => {
		classify.mockResolvedValue(STEP_UP);
		renderWith({}, { mode: "oauth2", config: { ...CONFIG, grantType: "client_credentials" } });

		expect(await screen.findByText("More scope needed")).toBeInTheDocument();
		expect(reauthorize()).toBeNull();
	});
});

describe("a response that is not a step-up", () => {
	it("shows nothing when the engine reads another error", () => {
		// The engine's answer is already cached, so the first render is the
		// settled one: there is no landing to wait for.
		renderWith({}, { mode: "oauth2", config: CONFIG }, (client) =>
			client.setQueryData(queryKeys.oauth.stepUp([CHALLENGE], "mcp:read"), {
				stepUp: false,
				error: "invalid_token",
				requiredScopes: [],
				scope: "",
				description: "",
			})
		);

		expect(screen.queryByText("More scope needed")).toBeNull();
		expect(classify).not.toHaveBeenCalled();
	});

	it.each([
		["a 401", { status: 401 }],
		["a 403 with no challenge", { headers: {} }],
	])("does not ask the engine about %s", (_case, response) => {
		renderWith(response, { mode: "oauth2", config: CONFIG });

		expect(classify).not.toHaveBeenCalled();
		expect(screen.queryByText("More scope needed")).toBeNull();
	});

	it.each([
		[
			"a request whose own auth is not OAuth 2.0",
			() => renderWith({}, { mode: "bearer", token: "t" }),
		],
		[
			"an inherit under no OAuth 2.0 config",
			() => renderInherited({ mode: "bearer", token: "t" }),
		],
		[
			"an inherit a No Auth collection stops",
			() => renderInherited({ mode: "oauth2", config: CONFIG }, { mode: "noauth" }),
		],
	])("does not ask about %s", (_case, renderCase) => {
		renderCase();

		expect(classify).not.toHaveBeenCalled();
		expect(screen.queryByText("More scope needed")).toBeNull();
	});
});

describe("a step-up on a config inherited from a collection", () => {
	const WIDENED = { ...CONFIG, scope: "mcp:read mcp:write" };

	it("steps up an inherited config and writes the scope to the collection owning it", async () => {
		classify.mockResolvedValue(STEP_UP);
		authorize.mockResolvedValue({ cacheKey: "k" });
		mutateAsync.mockResolvedValue({});
		renderInherited({ mode: "oauth2", config: CONFIG });

		expect(await screen.findByText("More scope needed")).toBeInTheDocument();
		expect(classify).toHaveBeenCalledWith({ wwwAuthenticate: [CHALLENGE], scope: "mcp:read" });
		expect(screen.getByText("mcp:write")).toBeInTheDocument();
		expect(screen.getByText(/Its sign-in comes from "Acme tools"\./)).toBeInTheDocument();

		fireEvent.click(screen.getByRole("button", { name: "Re-authorize" }));

		await waitFor(() => expect(mutateAsync).toHaveBeenCalledTimes(1));
		expect(authorize).toHaveBeenCalledWith(WIDENED, expect.any(AbortSignal));
		expect(mutateAsync).toHaveBeenCalledWith({
			id: "col_root",
			auth: { mode: "oauth2", config: WIDENED },
		});
		expect(updateField).not.toHaveBeenCalled();
	});

	it("types the widened scope, so Discover again keeps it", async () => {
		classify.mockResolvedValue(STEP_UP);
		authorize.mockResolvedValue({ cacheKey: "k" });
		mutateAsync.mockResolvedValue({});
		renderInherited({
			mode: "oauth2",
			config: { ...CONFIG, discoveredFields: ["scope", "accessTokenUrl"] },
		});

		fireEvent.click(await screen.findByRole("button", { name: "Re-authorize" }));

		await waitFor(() => expect(mutateAsync).toHaveBeenCalledTimes(1));
		expect(mutateAsync).toHaveBeenCalledWith({
			id: "col_root",
			auth: { mode: "oauth2", config: { ...WIDENED, discoveredFields: ["accessTokenUrl"] } },
		});
	});

	it("writes what a discovered start filled, naming it in discoveredFields", async () => {
		classify.mockResolvedValue(STEP_UP);
		authorize.mockResolvedValue({
			cacheKey: "k",
			resolved: {
				authorizationUrl: "https://found.example.com/authorize",
				accessTokenUrl: "https://found.example.com/token",
				clientId: "registered",
				resource: "",
				scope: "",
				issuer: "https://found.example.com",
			},
		});
		mutateAsync.mockResolvedValue({});
		const blank: OAuth2Config = {
			...CONFIG,
			authorizationUrl: "",
			accessTokenUrl: "",
			clientId: "",
			discoverUrl: "https://found.example.com",
		};
		renderInherited({ mode: "oauth2", config: blank });

		fireEvent.click(await screen.findByRole("button", { name: "Re-authorize" }));

		await waitFor(() => expect(mutateAsync).toHaveBeenCalledTimes(1));
		expect(mutateAsync).toHaveBeenCalledWith({
			id: "col_root",
			auth: {
				mode: "oauth2",
				config: {
					...blank,
					scope: "mcp:read mcp:write",
					authorizationUrl: "https://found.example.com/authorize",
					accessTokenUrl: "https://found.example.com/token",
					clientId: "registered",
					discoveredFields: ["authorizationUrl", "accessTokenUrl", "clientId"],
				},
			},
		});
	});

	it("points a grant with no sign-in at the owning collection's Auth tab", async () => {
		classify.mockResolvedValue(STEP_UP);
		renderInherited({ mode: "oauth2", config: { ...CONFIG, grantType: "client_credentials" } });

		expect(
			await screen.findByText(
				/Add them to Scope in the Auth tab of "Acme tools", then get a new token\./
			)
		).toBeInTheDocument();
		expect(reauthorize()).toBeNull();
	});

	it("says so when the collection write fails", async () => {
		classify.mockResolvedValue(STEP_UP);
		authorize.mockResolvedValue({ cacheKey: "k" });
		mutateAsync.mockRejectedValue(new Error("disk full"));
		renderInherited({ mode: "oauth2", config: CONFIG });

		fireEvent.click(await screen.findByRole("button", { name: "Re-authorize" }));

		await waitFor(() =>
			expect(useToastStore.getState().toasts.map((t) => t.message)).toContain(
				"Couldn't save the scope - disk full"
			)
		);
	});

	/** Re-authorize, with the sign-in held open until the returned call lands it. */
	async function holdSignIn() {
		let land!: (result: { cacheKey: string }) => void;
		authorize.mockReturnValue(new Promise((resolve) => (land = resolve)));
		fireEvent.click(await screen.findByRole("button", { name: "Re-authorize" }));
		await waitFor(() => expect(authorize).toHaveBeenCalledTimes(1));
		return () => act(async () => land({ cacheKey: "k" }));
	}

	it("writes the owner's config as it stands when the sign-in lands", async () => {
		classify.mockResolvedValue(STEP_UP);
		mutateAsync.mockResolvedValue({});
		const { rerender } = renderInherited({ mode: "oauth2", config: CONFIG });
		const land = await holdSignIn();

		// A member the sign-in's key does not read, edited while the browser is open.
		builder.ancestors[0] = collection("col_root", "Acme tools", {
			mode: "oauth2",
			config: { ...CONFIG, clientSecret: "rotated" },
		});
		rerender();
		await land();

		await waitFor(() => expect(mutateAsync).toHaveBeenCalledTimes(1));
		expect(mutateAsync).toHaveBeenCalledWith({
			id: "col_root",
			auth: { mode: "oauth2", config: { ...WIDENED, clientSecret: "rotated" } },
		});
	});

	it("writes nothing once the owner is no longer on OAuth 2.0", async () => {
		classify.mockResolvedValue(STEP_UP);
		const { rerender } = renderInherited({ mode: "oauth2", config: CONFIG });
		const land = await holdSignIn();

		builder.ancestors[0] = collection("col_root", "Acme tools", { mode: "bearer", token: "t" });
		rerender();
		await land();

		expect(screen.queryByText("More scope needed")).toBeNull();
		expect(mutateAsync).not.toHaveBeenCalled();
		expect(updateField).not.toHaveBeenCalled();
	});
});
