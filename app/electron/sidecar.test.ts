/**
 * Copyright (c) 2026 Atharva Kusumbia
 *
 * This source code is licensed under the Apache 2.0 license found in the
 * LICENSE file in the "app" directory of this source tree.
 */

/**
 * The engine the app talks to is the one it spawned this session.
 *
 * `start()` has two paths that find an engine already on the port - the lock
 * file and the health probe. An engine found running lacks this session's
 * grant secret, so both stop and replace it (#2356), and a quit landing during
 * the replacement still stops it (#270). A build for another version is
 * replaced the same way (#1492). Only an engine serving this app's data
 * directory is ever stopped; another's holds its port (#3328).
 *
 * The lifecycle is driven through a fake `SidecarSystem` rather than real
 * processes and ports: replacement, shutdown and the restart/quit race are
 * ownership logic, and the alternative is a spawned binary and a 45-second
 * health ceiling per assertion. The lock file, the data directory and the
 * binary lookup are real, against a temp directory - those are the parts a mock
 * would have "passed" against.
 *
 * The same harness covers the other end of `start()`: an engine that dies at
 * spawn. It must not poll a dead port for the full 45-second ceiling, so the
 * assertions there are about *when* the failure arrives and what it says, not
 * only that it arrives.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { EventEmitter } from "node:events";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import {
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	writeFileSync,
	existsSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { ChildProcess } from "node:child_process";

/** Mutable because the mock is hoisted above the temp directory each test makes. */
const fake = vi.hoisted(() => ({ userData: "" }));

vi.mock("electron", () => ({
	app: {
		getPath: () => fake.userData,
		getAppPath: () => fake.userData,
		getVersion: () => "0.0.0-test",
	},
}));

// `spawn`, so the default system's spawn options can be read; `execSync`, so
// the default system's process-name check answers what a test says it does.
vi.mock("child_process", async (importOriginal) => ({
	...(await importOriginal<typeof import("child_process")>()),
	spawn: vi.fn(),
	execSync: vi.fn(),
}));

import { execSync, spawn } from "child_process";
import { appLogger } from "./app-log";
import { engineDataDirectory } from "./engine-data-dir";
import {
	EngineSidecar,
	EngineNotReadyError,
	EnginePortInUseError,
	defaultSidecarSystem,
	isSameDataDirectory,
	type EngineHealthAnswer,
	type EngineLifecycle,
	type SidecarSystem,
} from "./sidecar";
import {
	ENGINE_HEALTH_POLL_BUDGET_MS,
	ENGINE_HEALTH_POLL_INITIAL_INTERVAL_MS,
	ENGINE_HEALTH_POLL_MAX_INTERVAL_MS,
	ENGINE_GRANT_SECRET_ENV,
	ENGINE_LOCK_FILE,
	ENGINE_PORT_RELEASE_DELAY_MS,
	ENGINE_RESTART_BASE_DELAY_MS,
	MCP_PORT,
} from "./constants";
import { freePort } from "./mcp/free-port.testkit.js";
import { createMcpLifecycle, type McpLifecycleService } from "./mcp/lifecycle.js";
import { McpListener } from "./mcp/listener.js";

const TEST_PORT = 39876;
const ADOPTED_PID = 4242;

/** What this app's own engine answers on `/health`: the data directory it was given. */
function ourEngine(): EngineHealthAnswer {
	return { dataDir: engineDataDirectory() };
}

/** A Vayu engine serving someone else's data, a daemon started from a terminal (#3328). */
const FOREIGN_ENGINE: EngineHealthAnswer = { dataDir: join(tmpdir(), "someone-elses-vayu") };

/** A probe that finds this app's engine wherever `answering` says one is. */
function oursWhen(answering: (port: number) => boolean) {
	return vi.fn(async (port: number) => (answering(port) ? ourEngine() : null));
}

/** Just enough of a piped stdio stream for the sidecar's drain to attach to. */
class FakeStream extends EventEmitter {
	setEncoding() {}
	resume() {}
}

/** A spawned engine: enough of a ChildProcess for the sidecar to drive. */
class FakeChild extends EventEmitter {
	readonly stdout = new FakeStream();
	readonly stderr = new FakeStream();
	readonly signals: string[] = [];

	/** A wedged engine: only SIGKILL gets it, which is what the grace period is for. */
	ignoresSigterm = false;

	kill(signal?: string) {
		const sent = signal ?? "SIGTERM";
		this.signals.push(sent);
		if (sent !== "SIGKILL" && this.ignoresSigterm) return true;
		this.exit();
		return true;
	}

	/**
	 * Deferred, because the sidecar attaches its handlers only after `spawnEngine`
	 * has returned - anything emitted synchronously inside the mock is emitted at
	 * nobody. A microtask lands after that and still before the first `await`.
	 */
	say(line: string) {
		queueMicrotask(() => this.stderr.emit("data", `${line}\n`));
	}

	exit(code: number | null = null, signal: string | null = null) {
		queueMicrotask(() => this.emit("exit", code, signal));
	}
}

/**
 * The stop path forks on the host platform - Windows has no SIGTERM to send, so
 * the HTTP shutdown is its only graceful route there. Both branches are driven
 * by stubbing the input rather than by trusting whichever CI runner shows up.
 */
function stubPlatform(platform: NodeJS.Platform) {
	Object.defineProperty(process, "platform", { value: platform, configurable: true });
}

/** Each test's fake systems, retired after it so nothing they drive outlives it. */
const liveSystems: Array<{ retired: boolean }> = [];

/**
 * A fake OS: which PIDs are alive, whether anything answers on the port, and
 * what got spawned. `sleep` takes one macrotask turn - the waits under test are
 * ordering, not duration - so a `slow` engine's watch, which keeps polling after
 * `start()` has returned, cannot starve the test of the event loop. Once the
 * test is over it never resolves, which parks that watch for good.
 */
function fakeSystem(overrides: Partial<SidecarSystem> = {}) {
	const state = {
		alivePids: new Set<number>(),
		healthy: false,
		spawned: [] as FakeChild[],
		retired: false,
	};
	liveSystems.push(state);

	const system: SidecarSystem = {
		spawnEngine: vi.fn(() => {
			const child = new FakeChild();
			// The port is the engine's until it exits, as it is a real one's.
			child.once("exit", () => {
				state.healthy = false;
			});
			state.spawned.push(child);
			state.healthy = true;
			return child as unknown as ChildProcess;
		}),
		engineProcessState: vi.fn((pid: number) =>
			state.alivePids.has(pid) ? ("engine" as const) : ("not-engine" as const)
		),
		killEngineProcess: vi.fn((pid: number) => {
			const killed = state.alivePids.delete(pid);
			if (killed) state.healthy = false;
			return killed;
		}),
		probeHealth: oursWhen(() => state.healthy),
		requestShutdown: vi.fn(async () => true),
		isPortFree: vi.fn(async () => !state.healthy),
		sleep: vi.fn(
			() =>
				new Promise<void>((resolve) => {
					if (!state.retired) setImmediate(resolve);
				})
		),
		mcpPort: vi.fn(() => MCP_PORT),
		...overrides,
	};

	return { system, state };
}

/** An engine already up on the port, with the lock file the engine writes. */
function engineAlreadyRunning(state: { alivePids: Set<number>; healthy: boolean }) {
	state.alivePids.add(ADOPTED_PID);
	state.healthy = true;
	writeFileSync(join(fake.userData, ENGINE_LOCK_FILE), `${ADOPTED_PID}\n`);
}

beforeEach(() => {
	fake.userData = mkdtempSync(join(tmpdir(), "vayu-sidecar-"));
	// Production resolves the binary under process.resourcesPath, which exists
	// only inside a packaged Electron app - that is the path that ships, so it is
	// the path these drive.
	Object.defineProperty(process, "resourcesPath", {
		value: fake.userData,
		configurable: true,
	});
	mkdirSync(join(fake.userData, "bin"), { recursive: true });
	writeFileSync(join(fake.userData, "bin", "vayu-engine"), "");
	writeFileSync(join(fake.userData, "bin", "vayu-engine.exe"), "");
	vi.spyOn(console, "log").mockImplementation(() => {});
	vi.spyOn(console, "warn").mockImplementation(() => {});
	vi.spyOn(console, "error").mockImplementation(() => {});
});

afterEach(() => {
	for (const system of liveSystems.splice(0)) system.retired = true;
	rmSync(fake.userData, { recursive: true, force: true });
	vi.restoreAllMocks();
});

/**
 * The environment the engine was spawned with, by spawn. The fake's `spawnEngine`
 * records it as its third argument.
 */
function spawnedEnvs(system: SidecarSystem): NodeJS.ProcessEnv[] {
	return vi.mocked(system.spawnEngine).mock.calls.map(([, , env]) => env);
}

/** A running engine that leaves when `POST /shutdown` asks it to, as a real one does. */
function shutsDownWhenAsked(
	system: SidecarSystem,
	state: { alivePids: Set<number>; healthy: boolean }
) {
	vi.mocked(system.requestShutdown).mockImplementation(async () => {
		state.alivePids.delete(ADOPTED_PID);
		state.healthy = false;
		return true;
	});
}

/*
 * #2356: every write to file trust needs the grant secret the engine was
 * spawned with, and an engine already running was given another session's or
 * none. So an engine found at start is stopped and replaced, never adopted, on
 * every path that used to adopt one. Mutation check: let `start()` return after
 * a healthy engine is found (the old adoption) and each case here reds on
 * `spawnEngine` never being called.
 */
describe("EngineSidecar - an engine already running at start", () => {
	it("stops the engine the lock file points at and spawns its own", async () => {
		const { system, state } = fakeSystem();
		engineAlreadyRunning(state);
		shutsDownWhenAsked(system, state);
		const sidecar = new EngineSidecar([TEST_PORT], system);

		await sidecar.start();

		expect(system.requestShutdown).toHaveBeenCalledWith(TEST_PORT);
		expect(system.killEngineProcess).not.toHaveBeenCalled();
		expect(system.spawnEngine).toHaveBeenCalledOnce();
		expect(sidecar.isRunning()).toBe(true);
	});

	it("stops an engine answering on the port with no readable lock PID", async () => {
		const { system, state } = fakeSystem();
		state.healthy = true;
		shutsDownWhenAsked(system, state);
		const sidecar = new EngineSidecar([TEST_PORT], system);

		await sidecar.start();

		expect(system.requestShutdown).toHaveBeenCalledWith(TEST_PORT);
		expect(system.spawnEngine).toHaveBeenCalledOnce();
		expect(sidecar.isRunning()).toBe(true);
	});

	it("force-kills one that ignores the shutdown request, then spawns", async () => {
		const { system, state } = fakeSystem();
		engineAlreadyRunning(state);
		const sidecar = new EngineSidecar([TEST_PORT], system);

		await sidecar.start();

		// The HTTP request was accepted but the process stayed up - the PID kill
		// is what frees the port and the database lock for this session's engine.
		expect(system.requestShutdown).toHaveBeenCalledWith(TEST_PORT);
		expect(system.killEngineProcess).toHaveBeenCalledWith(ADOPTED_PID);
		expect(state.alivePids.has(ADOPTED_PID)).toBe(false);
		expect(system.spawnEngine).toHaveBeenCalledOnce();
	});

	// Issue #1905: a live lock PID that does not answer /health is an engine
	// that is hung or still starting, not "another application".
	describe("a live lock PID that does not answer /health", () => {
		/** Healthy only once this test's own engine has been spawned. */
		function answersOnlyAfterSpawn(state: { spawned: FakeChild[] }) {
			return oursWhen(() => state.spawned.length > 0);
		}

		it("is waited for, then killed and replaced", async () => {
			const { system, state } = fakeSystem();
			engineAlreadyRunning(state);
			state.healthy = false;
			const probeHealth = answersOnlyAfterSpawn(state);
			system.probeHealth = probeHealth;
			const sidecar = new EngineSidecar([TEST_PORT], system);

			await sidecar.start();

			expect(system.killEngineProcess).toHaveBeenCalledWith(ADOPTED_PID);
			expect(system.spawnEngine).toHaveBeenCalledOnce();
			expect(sidecar.isRunning()).toBe(true);
			// The ramped budget was spent before the kill, not skipped.
			const sleeps = vi.mocked(system.sleep).mock.calls.map(([ms]) => ms);
			expect(sleeps).toContain(ENGINE_HEALTH_POLL_INITIAL_INTERVAL_MS);
			expect(sleeps).toContain(ENGINE_HEALTH_POLL_MAX_INTERVAL_MS);
			expect(sleeps).toContain(ENGINE_PORT_RELEASE_DELAY_MS);
		});

		it("is asked to shut down, not killed, when it answers late", async () => {
			const { system, state } = fakeSystem();
			engineAlreadyRunning(state);
			shutsDownWhenAsked(system, state);
			let probes = 0;
			system.probeHealth = oursWhen(() => state.spawned.length > 0 || ++probes > 3);
			const sidecar = new EngineSidecar([TEST_PORT], system);

			await sidecar.start();

			expect(probes).toBe(4);
			expect(system.requestShutdown).toHaveBeenCalledWith(TEST_PORT);
			expect(system.killEngineProcess).not.toHaveBeenCalled();
			expect(system.spawnEngine).toHaveBeenCalledOnce();
			expect(sidecar.isRunning()).toBe(true);
		});
	});

	// The port-in-use error is for a port held by something that is not a
	// Vayu engine - the lock names nothing alive, or names nothing at all.
	it("reports a port held by another program when no lock names a live engine", async () => {
		const { system, state } = fakeSystem();
		system.isPortFree = vi.fn(async () => false);
		const sidecar = new EngineSidecar([TEST_PORT], system);

		await expect(sidecar.start()).rejects.toThrow(EnginePortInUseError);
		await expect(sidecar.start()).rejects.toThrow(
			`Another program is using port ${TEST_PORT}. Quit it and press Retry.`
		);
		expect(system.spawnEngine).not.toHaveBeenCalled();
		expect(state.spawned).toHaveLength(0);
	});

	it("reports a port held by another program when the lock PID is dead", async () => {
		const { system } = fakeSystem();
		writeFileSync(join(fake.userData, ENGINE_LOCK_FILE), `${ADOPTED_PID}\n`);
		system.isPortFree = vi.fn(async () => false);
		const sidecar = new EngineSidecar([TEST_PORT], system);

		await expect(sidecar.start()).rejects.toThrow(EnginePortInUseError);
		expect(system.spawnEngine).not.toHaveBeenCalled();
	});

	it("reports the port held when the engine it stopped has not let go of it", async () => {
		const { system, state } = fakeSystem();
		engineAlreadyRunning(state);
		shutsDownWhenAsked(system, state);
		system.isPortFree = vi.fn(async () => false);
		const sidecar = new EngineSidecar([TEST_PORT], system);

		await expect(sidecar.start()).rejects.toThrow(EnginePortInUseError);
		expect(system.spawnEngine).not.toHaveBeenCalled();
		expect(sidecar.isRunning()).toBe(false);
	});

	it("leaves no stale lock behind once a restart has spawned its own engine", async () => {
		const { system, state } = fakeSystem();
		engineAlreadyRunning(state);
		shutsDownWhenAsked(system, state);
		const sidecar = new EngineSidecar([TEST_PORT], system);
		await sidecar.start();

		await sidecar.restart(0);

		expect(system.spawnEngine).toHaveBeenCalledTimes(2);
		expect(sidecar.isRunning()).toBe(true);
		// The lock of the engine stopped at start must not survive into ours.
		expect(existsSync(join(fake.userData, ENGINE_LOCK_FILE))).toBe(false);
	});

	it("reports failure when the restarted engine never becomes healthy", async () => {
		const { system, state } = fakeSystem();
		const sidecar = new EngineSidecar([TEST_PORT], system);
		await sidecar.start();
		// From here on it spawns, but never answers /health.
		vi.mocked(system.spawnEngine).mockImplementation(() => {
			const child = new FakeChild();
			state.spawned.push(child);
			return child as unknown as ChildProcess;
		});

		const failure = await sidecar.restart(1).catch((error: unknown) => error);
		expect(failure).toBeInstanceOf(Error);
		const { message, cause } = failure as Error;
		// Two attempts (one retry); the message quotes the last one's failure.
		expect(cause).toBeInstanceOf(Error);
		expect(message).toBe(
			`Nothing answered after 2 attempts (${(cause as Error).message}). Quit Vayu and open it again.`
		);
		expect((cause as Error).message).not.toBe("");
		expect(message).not.toMatch(/please/i);
	});
});

/*
 * #2422: a lock is removed only when its PID is proven not to be an engine. A
 * live PID whose name the OS would not give (`ps` missing in a minimal
 * container, `tasklist` failing) used to read as "not an engine", and startup
 * deleted a live engine's lock. The real classification runs here, against a
 * stubbed process table and name check; the rest of the system is the fake.
 * Mutation check: answer "not-engine" from the name check's catch and the
 * keeps-the-lock cases red on the lock file being gone.
 */
describe("EngineSidecar - the lock of a PID it cannot classify", () => {
	const realPlatform = process.platform;
	const lockPath = () => join(fake.userData, ENGINE_LOCK_FILE);

	/** Signal 0 finds `alive` and nothing else; every other PID is ESRCH. */
	function stubProcessTable(alive: number[]) {
		return vi.spyOn(process, "kill").mockImplementation((pid: number) => {
			if (alive.includes(pid)) return true;
			const err: NodeJS.ErrnoException = new Error("ESRCH");
			err.code = "ESRCH";
			throw err;
		});
	}

	/** The fake system, with the real PID classification and the real kill. */
	function systemWithRealProbe() {
		return fakeSystem({
			engineProcessState: defaultSidecarSystem.engineProcessState,
			killEngineProcess: defaultSidecarSystem.killEngineProcess,
		});
	}

	beforeEach(() => {
		vi.mocked(execSync).mockReset();
		writeFileSync(lockPath(), `${ADOPTED_PID}\n`);
	});
	afterEach(() => stubPlatform(realPlatform));

	it.each(["linux", "win32"] as const)(
		"keeps the lock of a live PID whose name it could not read, and kills nothing, on %s",
		async (platform) => {
			stubPlatform(platform);
			const kill = stubProcessTable([ADOPTED_PID]);
			vi.mocked(execSync).mockImplementation(() => {
				throw new Error("command not found");
			});
			const { system } = systemWithRealProbe();
			const sidecar = new EngineSidecar([TEST_PORT], system);

			await sidecar.start();

			expect(existsSync(lockPath())).toBe(true);
			expect(kill).not.toHaveBeenCalledWith(ADOPTED_PID, "SIGKILL");
			const commands = vi.mocked(execSync).mock.calls.map(([command]) => String(command));
			expect(commands.some((command) => command.includes("taskkill"))).toBe(false);
			// Bounded: the wait and the refused kill end, and this session's
			// engine is spawned for the engine's own lock to admit or refuse.
			expect(system.spawnEngine).toHaveBeenCalledOnce();
		}
	);

	it.each(["linux", "win32"] as const)(
		"removes the lock of a dead PID without asking for its name on %s",
		async (platform) => {
			stubPlatform(platform);
			stubProcessTable([]);
			const { system } = systemWithRealProbe();

			await new EngineSidecar([TEST_PORT], system).start();

			expect(existsSync(lockPath())).toBe(false);
			expect(execSync).not.toHaveBeenCalled();
		}
	);

	it.each([
		["linux", "postgres\n"],
		["win32", '"notepad.exe","4242","Console","1","12,345 K"\n'],
	] as const)(
		"removes the lock of a live PID that is not an engine on %s",
		async (platform, name) => {
			stubPlatform(platform);
			stubProcessTable([ADOPTED_PID]);
			vi.mocked(execSync).mockReturnValue(name);
			const { system } = systemWithRealProbe();

			await new EngineSidecar([TEST_PORT], system).start();

			expect(existsSync(lockPath())).toBe(false);
			expect(execSync).toHaveBeenCalledOnce();
		}
	);
});

/*
 * #2356: the grant secret reaches the engine in its environment and nowhere
 * else, and this process learns it from the spawn that minted it.
 */
describe("EngineSidecar - the grant secret", () => {
	it("spawns the engine with a fresh secret in its environment and none in its arguments", async () => {
		const { system } = fakeSystem();
		const onGrantSecret = vi.fn();
		const sidecar = new EngineSidecar([TEST_PORT], system, () => {}, onGrantSecret);

		await sidecar.start();

		const [[, args, env]] = vi.mocked(system.spawnEngine).mock.calls;
		const secret = env[ENGINE_GRANT_SECRET_ENV] ?? "";
		// 32 random bytes as hex; the engine ignores anything under 32 characters.
		expect(secret).toMatch(/^[0-9a-f]{64}$/);
		expect(args.join(" ")).not.toContain(secret);
		expect(onGrantSecret.mock.calls).toEqual([[secret]]);
	});

	it("keeps the rest of this process's environment", async () => {
		vi.stubEnv("VAYU_SIDECAR_TEST_MARKER", "kept");
		const { system } = fakeSystem();

		await new EngineSidecar([TEST_PORT], system).start();

		expect(spawnedEnvs(system)[0]?.VAYU_SIDECAR_TEST_MARKER).toBe("kept");
		vi.unstubAllEnvs();
	});

	it("mints a different secret for every spawn, a restart included", async () => {
		const { system } = fakeSystem();
		const onGrantSecret = vi.fn();
		const sidecar = new EngineSidecar([TEST_PORT], system, () => {}, onGrantSecret);

		await sidecar.start();
		await sidecar.restart(0);

		const secrets = spawnedEnvs(system).map((env) => env[ENGINE_GRANT_SECRET_ENV]);
		expect(secrets).toHaveLength(2);
		expect(secrets[0]).not.toBe(secrets[1]);
		expect(onGrantSecret.mock.calls).toEqual(secrets.map((secret) => [secret]));
	});

	it("reaches the real spawn as the child's environment", () => {
		const env = { [ENGINE_GRANT_SECRET_ENV]: "s".repeat(64) };

		defaultSidecarSystem.spawnEngine("/opt/vayu-engine", ["--port", "1"], env);

		expect(vi.mocked(spawn)).toHaveBeenCalledWith(
			"/opt/vayu-engine",
			["--port", "1"],
			expect.objectContaining({ env })
		);
	});

	it("is never written to this process's own environment", async () => {
		const { system } = fakeSystem();

		await new EngineSidecar([TEST_PORT], system).start();

		expect(process.env[ENGINE_GRANT_SECRET_ENV]).toBeUndefined();
	});
});

/*
 * #3580: the engine refuses to reach the MCP port, and learns it only from its
 * arguments. Mutation check: drop `--mcp-port` from the spawn, or read the port
 * once in the constructor, and these red.
 */
describe("EngineSidecar - the MCP port", () => {
	const mcpPortArg = (args: string[]) => args[args.indexOf("--mcp-port") + 1];
	const spawnedMcpPorts = (system: SidecarSystem) =>
		vi.mocked(system.spawnEngine).mock.calls.map(([, args]) => mcpPortArg(args));

	it("passes the configured MCP port, the default included, to the engine", async () => {
		const { system } = fakeSystem();

		await new EngineSidecar([TEST_PORT], system).start();

		expect(spawnedMcpPorts(system)).toEqual([String(MCP_PORT)]);
	});

	it("reads it again for a restart, and reports the one the running engine was given", async () => {
		const { system } = fakeSystem();
		const sidecar = new EngineSidecar([TEST_PORT], system);
		expect(sidecar.getMcpPort()).toBeNull();

		await sidecar.start();
		vi.mocked(system.mcpPort).mockReturnValue(19_877);
		expect(sidecar.getMcpPort()).toBe(MCP_PORT);
		await sidecar.restart(0);

		expect(spawnedMcpPorts(system)).toEqual([String(MCP_PORT), "19877"]);
		expect(sidecar.getMcpPort()).toBe(19_877);
	});

	it("awaits beforeSpawn with the port it then spawns with, and spawns only after it", async () => {
		const { system } = fakeSystem({ mcpPort: vi.fn(() => 19_877) });
		let release!: () => void;
		const held = new Promise<void>((resolve) => (release = resolve));
		let entered!: (port: number) => void;
		const hookEntered = new Promise<number>((resolve) => (entered = resolve));
		const sidecar = new EngineSidecar(
			[TEST_PORT],
			system,
			() => {},
			() => {},
			async (port) => {
				entered(port);
				await held;
			}
		);

		const starting = sidecar.start();
		// Raced, so a start that skips the hook fails here rather than hanging.
		expect(await Promise.race([hookEntered, starting.then(() => "spawned without it")])).toBe(
			19_877
		);
		// The listener binds this while the hook runs, so it names the incoming port.
		expect(sidecar.getMcpPort()).toBe(19_877);
		expect(system.spawnEngine).not.toHaveBeenCalled();
		release();
		await starting;

		expect(spawnedMcpPorts(system)).toEqual(["19877"]);
	});

	it("reads the real system's port from mcp-config.json", async () => {
		writeFileSync(join(fake.userData, "mcp-config.json"), JSON.stringify({ port: 19_877 }));
		vi.resetModules();
		const fresh = await import("./sidecar");

		expect(fresh.defaultSidecarSystem.mcpPort()).toBe(19_877);
	});
});

/*
 * #3580: no engine this app started runs while the MCP server holds a port that
 * engine does not guard. The real lifecycle and a real listener, wired the way
 * main.ts wires them: the sidecar's pre-spawn hook releases, and whoever
 * awaited the spawn calls `followEndpoint` after it (`restartEngine`'s
 * `finally`). Mutation check: drop the `beforeSpawn` call from `launch()`, or
 * move it after `spawnChild`, and the first case reds with the listener still
 * up at the spawn.
 */
describe("EngineSidecar - the MCP listener across a spawn", () => {
	const mcpUrl = (port: number) => `http://127.0.0.1:${port}/mcp`;

	async function twoFreePorts(): Promise<[number, number]> {
		const first = await freePort();
		let second = await freePort();
		while (second === first) second = await freePort();
		return [first, second];
	}

	async function canBind(port: number): Promise<boolean> {
		const probe = createServer();
		return new Promise((resolve) => {
			probe.once("error", () => resolve(false));
			probe.listen(port, "127.0.0.1", () => probe.close(() => resolve(true)));
		});
	}

	function wiredToMcp(system: SidecarSystem, enabled: () => boolean = () => true) {
		const service: McpLifecycleService = {
			handleRequest: async () => {},
			stop: async () => {},
		};
		let sidecar: EngineSidecar | null = null;
		const lifecycle = createMcpLifecycle({
			isEnabled: enabled,
			endpoint: () => ({
				host: "127.0.0.1",
				port: sidecar?.getMcpPort() ?? system.mcpPort(),
			}),
			makeListener: (endpoint, loadHandler) => new McpListener({ ...endpoint, loadHandler }),
			loadServiceFactory: async () => () => service,
			log: () => {},
		});
		sidecar = new EngineSidecar(
			[TEST_PORT],
			system,
			() => {},
			() => {},
			(port) => lifecycle.releaseForSpawn(port)
		);
		return { sidecar, lifecycle };
	}

	/** `restartEngine` in main.ts: the restart, then the follow whichever way it went. */
	async function restartEngine(
		sidecar: EngineSidecar,
		lifecycle: ReturnType<typeof wiredToMcp>["lifecycle"]
	): Promise<unknown> {
		try {
			await sidecar.restart(0);
			return null;
		} catch (error) {
			return error;
		} finally {
			await lifecycle.followEndpoint();
		}
	}

	it("releases the listener before spawning an engine that guards another port, and binds that port after", async () => {
		const [first, second] = await twoFreePorts();
		const { system } = fakeSystem({ mcpPort: vi.fn(() => first) });
		const { sidecar, lifecycle } = wiredToMcp(system);
		const listeningAtSpawn: boolean[] = [];
		const spawn = system.spawnEngine;
		system.spawnEngine = vi.fn((...args: Parameters<SidecarSystem["spawnEngine"]>) => {
			listeningAtSpawn.push(lifecycle.listener() !== null);
			return spawn(...args);
		});
		try {
			await sidecar.start();
			await lifecycle.start();
			expect(lifecycle.listener()?.url).toBe(mcpUrl(first));

			vi.mocked(system.mcpPort).mockReturnValue(second);
			expect(await restartEngine(sidecar, lifecycle)).toBeNull();

			expect(listeningAtSpawn).toEqual([false, false]);
			expect(lifecycle.listener()?.url).toBe(mcpUrl(second));
			expect(lifecycle.listener()?.isRunning()).toBe(true);
			expect(await canBind(first)).toBe(true);
		} finally {
			await lifecycle.stop();
		}
	});

	// The launch's own case: Settings is open before the first spawn, the server
	// is switched on there (binding the configured port, since nothing has been
	// spawned) and the port is then changed; `whenReady` follows `engineStartup`.
	it("moves a server switched on before the first spawn onto the port saved meanwhile", async () => {
		const [first, second] = await twoFreePorts();
		const { system } = fakeSystem({ mcpPort: vi.fn(() => first) });
		const { sidecar, lifecycle } = wiredToMcp(system);
		const listeningAtSpawn: boolean[] = [];
		const spawn = system.spawnEngine;
		system.spawnEngine = vi.fn((...args: Parameters<SidecarSystem["spawnEngine"]>) => {
			listeningAtSpawn.push(lifecycle.listener() !== null);
			return spawn(...args);
		});
		try {
			await lifecycle.start();
			expect(lifecycle.listener()?.url).toBe(mcpUrl(first));
			vi.mocked(system.mcpPort).mockReturnValue(second);

			await sidecar.start();
			await lifecycle.followEndpoint();
			await lifecycle.start();

			expect(listeningAtSpawn).toEqual([false]);
			expect(lifecycle.listener()?.url).toBe(mcpUrl(second));
			expect(await canBind(first)).toBe(true);
		} finally {
			await lifecycle.stop();
		}
	});

	it("leaves a listener already on the port the spawn guards in place", async () => {
		const [first] = await twoFreePorts();
		const { system } = fakeSystem({ mcpPort: vi.fn(() => first) });
		const { sidecar, lifecycle } = wiredToMcp(system);
		try {
			await sidecar.start();
			await lifecycle.start();
			const listener = lifecycle.listener();

			expect(await restartEngine(sidecar, lifecycle)).toBeNull();

			expect(lifecycle.listener()).toBe(listener);
		} finally {
			await lifecycle.stop();
		}
	});

	it("keeps a switched-off server off through a restart onto another port", async () => {
		const [first, second] = await twoFreePorts();
		const { system } = fakeSystem({ mcpPort: vi.fn(() => first) });
		const { sidecar, lifecycle } = wiredToMcp(system, () => false);
		await sidecar.start();
		await lifecycle.start();

		vi.mocked(system.mcpPort).mockReturnValue(second);
		expect(await restartEngine(sidecar, lifecycle)).toBeNull();

		expect(lifecycle.isActive()).toBe(false);
		expect(await canBind(first)).toBe(true);
		expect(await canBind(second)).toBe(true);
	});

	it("leaves the last word to a switch-off that lands during the restart", async () => {
		const [first, second] = await twoFreePorts();
		const { system } = fakeSystem({ mcpPort: vi.fn(() => first) });
		const { sidecar, lifecycle } = wiredToMcp(system);
		await sidecar.start();
		await lifecycle.start();
		const spawn = system.spawnEngine;
		system.spawnEngine = vi.fn((...args: Parameters<SidecarSystem["spawnEngine"]>) => {
			void lifecycle.stop();
			return spawn(...args);
		});

		vi.mocked(system.mcpPort).mockReturnValue(second);
		expect(await restartEngine(sidecar, lifecycle)).toBeNull();

		expect(lifecycle.isActive()).toBe(false);
		expect(await canBind(second)).toBe(true);
	});

	it("ends a restart that fails before its spawn with the listener on the port the last spawn guards", async () => {
		const [first, second] = await twoFreePorts();
		const { system } = fakeSystem({ mcpPort: vi.fn(() => first) });
		const { sidecar, lifecycle } = wiredToMcp(system);
		try {
			await sidecar.start();
			await lifecycle.start();

			vi.mocked(system.mcpPort).mockReturnValue(second);
			// Another program took the engine's port while it was down.
			vi.mocked(system.isPortFree).mockResolvedValue(false);
			expect(await restartEngine(sidecar, lifecycle)).toBeInstanceOf(EnginePortInUseError);

			expect(sidecar.getMcpPort()).toBe(first);
			expect(lifecycle.listener()?.url).toBe(mcpUrl(first));
		} finally {
			await lifecycle.stop();
		}
	});

	it("ends a restart whose engine dies after the spawn with the listener on the port it was spawned with", async () => {
		const [first, second] = await twoFreePorts();
		const { system, state } = fakeSystem({ mcpPort: vi.fn(() => first) });
		const { sidecar, lifecycle } = wiredToMcp(system);
		try {
			await sidecar.start();
			await lifecycle.start();

			vi.mocked(system.mcpPort).mockReturnValue(second);
			vi.mocked(system.spawnEngine).mockImplementation(() => {
				const child = new FakeChild();
				state.spawned.push(child);
				child.exit(3, null);
				return child as unknown as ChildProcess;
			});
			expect(await restartEngine(sidecar, lifecycle)).toBeInstanceOf(Error);

			expect(sidecar.getMcpPort()).toBe(second);
			expect(lifecycle.listener()?.url).toBe(mcpUrl(second));
			expect(await canBind(first)).toBe(true);
		} finally {
			await lifecycle.stop();
		}
	});
});

/*
 * #2118: another program on the default port used to end the launch. The
 * sidecar now walks a candidate list, and the port it settles on is fixed for
 * its lifetime because the renderer is told it once.
 */
describe("EngineSidecar - choosing a port", () => {
	const FALLBACK = TEST_PORT + 4;
	const CANDIDATES = [TEST_PORT, FALLBACK, FALLBACK + 1];

	/**
	 * Ports as the OS sees them: `foreign` are held by a program that is not a
	 * Vayu engine, `vayu` answer /health as this app's engine, `otherEngine` as
	 * a Vayu engine serving another data directory, and `legacy` as an engine
	 * too old to report one. A spawned engine takes the port its `--port` names,
	 * answers with the data directory of the sidecar that spawned it, and lets
	 * the port go when it exits.
	 */
	function ports(
		system: SidecarSystem,
		state: { spawned: FakeChild[] },
		{
			foreign = [],
			vayu = [],
			otherEngine = [],
			legacy = [],
		}: { foreign?: number[]; vayu?: number[]; otherEngine?: number[]; legacy?: number[] }
	) {
		const answering = new Map<number, EngineHealthAnswer>([
			...vayu.map((port) => [port, ourEngine()] as const),
			...otherEngine.map((port) => [port, FOREIGN_ENGINE] as const),
			...legacy.map((port) => [port, { dataDir: null }] as const),
		]);
		const held = new Set([...foreign, ...answering.keys()]);
		system.probeHealth = vi.fn(async (port: number) => answering.get(port) ?? null);
		system.isPortFree = vi.fn(async (port: number) => !held.has(port));
		system.spawnEngine = vi.fn((_binary: string, args: string[]) => {
			const port = Number(args[args.indexOf("--port") + 1]);
			const child = new FakeChild();
			child.once("exit", () => {
				answering.delete(port);
				held.delete(port);
			});
			state.spawned.push(child);
			answering.set(port, ourEngine());
			held.add(port);
			return child as unknown as ChildProcess;
		});
		return { held };
	}

	/** The ports `POST /shutdown` was sent to. */
	function shutdownPorts(system: SidecarSystem): number[] {
		return vi.mocked(system.requestShutdown).mock.calls.map(([port]) => port);
	}

	function spawnedPorts(system: SidecarSystem): number[] {
		return vi
			.mocked(system.spawnEngine)
			.mock.calls.map(([, args]) => Number(args[args.indexOf("--port") + 1]));
	}

	it("runs the engine on the next candidate when another program holds the first", async () => {
		const { system, state } = fakeSystem();
		ports(system, state, { foreign: [TEST_PORT] });
		const onPortFixed = vi.fn();
		const sidecar = new EngineSidecar(CANDIDATES, system, onPortFixed);

		await sidecar.start();

		expect(spawnedPorts(system)).toEqual([FALLBACK]);
		expect(sidecar.getApiUrl()).toBe(`http://127.0.0.1:${FALLBACK}`);
		expect(onPortFixed.mock.calls).toEqual([[FALLBACK]]);
	});

	/** The engine on `port` leaves when asked, freeing the port and its PID. */
	function leavesWhenAsked(
		system: SidecarSystem,
		state: { alivePids: Set<number> },
		held: Set<number>,
		port: number
	) {
		system.requestShutdown = vi.fn(async (asked: number) => {
			if (asked !== port) return false;
			held.delete(port);
			state.alivePids.delete(ADOPTED_PID);
			return true;
		});
	}

	it("replaces a Vayu engine on a fallback port there, rather than moving", async () => {
		const { system, state } = fakeSystem();
		engineAlreadyRunning(state);
		const { held } = ports(system, state, { foreign: [TEST_PORT], vayu: [FALLBACK] });
		leavesWhenAsked(system, state, held, FALLBACK);
		const onPortFixed = vi.fn();
		const sidecar = new EngineSidecar(CANDIDATES, system, onPortFixed);

		await sidecar.start();

		expect(system.requestShutdown).toHaveBeenCalledWith(FALLBACK);
		expect(spawnedPorts(system)).toEqual([FALLBACK]);
		expect(onPortFixed.mock.calls).toEqual([[FALLBACK]]);
	});

	// Mutation check: walk the candidates in order for a live lock too, and the
	// free default is taken, the orphan waited out there for the whole budget and
	// killed rather than asked to leave.
	it("replaces a crash orphan on its fallback port even once the default is free", async () => {
		const { system, state } = fakeSystem();
		engineAlreadyRunning(state);
		const { held } = ports(system, state, { vayu: [FALLBACK] });
		leavesWhenAsked(system, state, held, FALLBACK);
		const sidecar = new EngineSidecar(CANDIDATES, system);

		await sidecar.start();

		expect(system.killEngineProcess).not.toHaveBeenCalled();
		expect(spawnedPorts(system)).toEqual([FALLBACK]);
		expect(sidecar.getApiUrl()).toBe(`http://127.0.0.1:${FALLBACK}`);
	});

	it("names the first port when every candidate is held, and fixes that one", async () => {
		const { system, state } = fakeSystem();
		ports(system, state, { foreign: CANDIDATES });
		const onPortFixed = vi.fn();
		const sidecar = new EngineSidecar(CANDIDATES, system, onPortFixed);

		const failure = await sidecar.start().catch((error: unknown) => error);

		expect(failure).toBeInstanceOf(EnginePortInUseError);
		expect((failure as Error).message).toBe(
			`Another program is using port ${TEST_PORT}, and the fallback ports are held too. Free port ${TEST_PORT} and press Retry.`
		);
		expect(system.spawnEngine).not.toHaveBeenCalled();
		expect(onPortFixed.mock.calls).toEqual([[TEST_PORT]]);
	});

	it("keeps the port it settled on across a restart, even once the default frees up", async () => {
		const { system, state } = fakeSystem();
		const { held } = ports(system, state, { foreign: [TEST_PORT] });
		const onPortFixed = vi.fn();
		const sidecar = new EngineSidecar(CANDIDATES, system, onPortFixed);
		await sidecar.start();
		held.delete(TEST_PORT);

		await sidecar.restart(0);

		expect(spawnedPorts(system)).toEqual([FALLBACK, FALLBACK]);
		expect(onPortFixed).toHaveBeenCalledOnce();
	});

	it("retries only the port it named, without a timer, and spawns there once it is free", async () => {
		const { system, state } = fakeSystem();
		const { held } = ports(system, state, { foreign: CANDIDATES });
		const sidecar = new EngineSidecar(CANDIDATES, system);
		await expect(sidecar.start()).rejects.toBeInstanceOf(EnginePortInUseError);

		// A fallback coming free is no help: the renderer was told the first.
		held.delete(FALLBACK);
		const retry = await sidecar.restart().catch((error: unknown) => error);
		// Thrown as written, not wrapped in the restart's generic sentence, and
		// not retried on the backoff timer.
		expect(retry).toBeInstanceOf(EnginePortInUseError);
		expect((retry as Error).message).toBe(
			`Another program is using port ${TEST_PORT}. Quit it and press Retry.`
		);
		const sleeps = vi.mocked(system.sleep).mock.calls.map(([ms]) => ms);
		expect(sleeps).not.toContain(ENGINE_RESTART_BASE_DELAY_MS);

		held.delete(TEST_PORT);
		await sidecar.restart(0);
		expect(spawnedPorts(system)).toEqual([TEST_PORT]);
	});

	/*
	 * #3328: only an engine serving this app's data directory is taken over. A
	 * Vayu engine serving another's (a daemon run from a terminal, a second app
	 * instance on another profile) holds its port like any other program.
	 * Mutation check: have `identify` answer "ours" for every engine, the old
	 * takeover on any answer, and each case here reds on a `/shutdown` sent to
	 * the other engine's port.
	 */
	describe("a Vayu engine serving another data directory", () => {
		it("is skipped, never sent /shutdown, and the next free candidate is used", async () => {
			const { system, state } = fakeSystem();
			ports(system, state, { otherEngine: [TEST_PORT] });
			const onPortFixed = vi.fn();
			const sidecar = new EngineSidecar(CANDIDATES, system, onPortFixed);

			await sidecar.start();

			expect(shutdownPorts(system)).toEqual([]);
			expect(system.killEngineProcess).not.toHaveBeenCalled();
			expect(spawnedPorts(system)).toEqual([FALLBACK]);
			expect(onPortFixed.mock.calls).toEqual([[FALLBACK]]);
		});

		it("does not shadow our crash orphan on a later candidate", async () => {
			const { system, state } = fakeSystem();
			engineAlreadyRunning(state);
			const { held } = ports(system, state, { otherEngine: [TEST_PORT], vayu: [FALLBACK] });
			leavesWhenAsked(system, state, held, FALLBACK);
			const sidecar = new EngineSidecar(CANDIDATES, system);

			await sidecar.start();

			expect(shutdownPorts(system)).toEqual([FALLBACK]);
			expect(spawnedPorts(system)).toEqual([FALLBACK]);
		});

		it("is not where our silent locked engine is waited for", async () => {
			const { system, state } = fakeSystem();
			engineAlreadyRunning(state);
			ports(system, state, { otherEngine: [TEST_PORT] });
			const sidecar = new EngineSidecar(CANDIDATES, system);

			await sidecar.start();

			// Ours never answered: it was waited out on the first free candidate
			// and killed by its lock PID, and the other engine was left alone.
			expect(shutdownPorts(system)).toEqual([]);
			expect(system.killEngineProcess).toHaveBeenCalledWith(ADOPTED_PID);
			expect(spawnedPorts(system)).toEqual([FALLBACK]);
		});

		it("ends the wait for our locked engine only when ours answers", async () => {
			const { system, state } = fakeSystem();
			engineAlreadyRunning(state);
			// Free when the port is chosen; another profile's engine takes it
			// during the wait for ours.
			const { held } = ports(system, state, {});
			let chosen = false;
			system.probeHealth = vi.fn(async () => {
				if (!chosen) {
					chosen = true;
					return null;
				}
				held.add(TEST_PORT);
				return FOREIGN_ENGINE;
			});
			const sidecar = new EngineSidecar([TEST_PORT], system);

			await expect(sidecar.start()).rejects.toThrow(
				`Another Vayu engine is using port ${TEST_PORT}. Quit it and press Retry.`
			);
			expect(shutdownPorts(system)).toEqual([]);
			expect(system.spawnEngine).not.toHaveBeenCalled();
		});

		it("on every candidate is named in the error, and Retry names it alone", async () => {
			const { system, state } = fakeSystem();
			ports(system, state, { otherEngine: CANDIDATES });
			const sidecar = new EngineSidecar(CANDIDATES, system);

			const failure = await sidecar.start().catch((error: unknown) => error);
			const retry = await sidecar.restart(0).catch((error: unknown) => error);

			expect(failure).toBeInstanceOf(EnginePortInUseError);
			expect((failure as Error).message).toBe(
				`Another Vayu engine is using port ${TEST_PORT}, and the fallback ports are held too. Free port ${TEST_PORT} and press Retry.`
			);
			expect(retry).toBeInstanceOf(EnginePortInUseError);
			expect((retry as Error).message).toBe(
				`Another Vayu engine is using port ${TEST_PORT}. Quit it and press Retry.`
			);
			expect(shutdownPorts(system)).toEqual([]);
			expect(system.spawnEngine).not.toHaveBeenCalled();
		});

		it("on every candidate is named in the error with a live lock too", async () => {
			const { system, state } = fakeSystem();
			engineAlreadyRunning(state);
			ports(system, state, { otherEngine: CANDIDATES });
			const sidecar = new EngineSidecar(CANDIDATES, system);

			await expect(sidecar.start()).rejects.toThrow(/^Another Vayu engine is using port/);
			expect(shutdownPorts(system)).toEqual([]);
			expect(system.killEngineProcess).not.toHaveBeenCalled();
		});

		// The error names the port the user is told to free, so it names what
		// holds that one, whatever holds the fallbacks.
		it.each([
			["Another program", { foreign: [TEST_PORT], otherEngine: [FALLBACK, FALLBACK + 1] }],
			[
				"Another Vayu engine",
				{ otherEngine: [TEST_PORT], foreign: [FALLBACK, FALLBACK + 1] },
			],
		])("says %s when that holds the first of several held candidates", async (holder, held) => {
			const { system, state } = fakeSystem();
			ports(system, state, held);
			const sidecar = new EngineSidecar(CANDIDATES, system);

			const failure = await sidecar.start().catch((error: unknown) => error);

			expect((failure as Error).message).toMatch(
				new RegExp(`^${holder} is using port ${TEST_PORT},`)
			);
			expect(shutdownPorts(system)).toEqual([]);
		});

		it("lets two instances with separate data directories run side by side", async () => {
			const { system, state } = fakeSystem();
			ports(system, state, {});
			const first = new EngineSidecar(CANDIDATES, system);
			await first.start();
			// The second instance's profile, inside the first's so the cleanup
			// removes both.
			fake.userData = join(fake.userData, "second-profile");
			const second = new EngineSidecar(CANDIDATES, system);

			await second.start();

			expect(spawnedPorts(system)).toEqual([TEST_PORT, FALLBACK]);
			expect(shutdownPorts(system)).toEqual([]);
			expect(first.isRunning()).toBe(true);
			expect(second.isRunning()).toBe(true);
		});
	});

	/*
	 * An engine older than #3328 reports no data directory, and nothing ties it
	 * to this app: a live lock proves our engine exists, not that this one is
	 * it. Mutation check: read a missing `dataDir` as ours (`health.dataDir ===
	 * null || isSameDataDirectory(...)`) and each case reds on a `/shutdown`
	 * sent to the legacy engine's port.
	 */
	describe("an engine that reports no data directory", () => {
		it("is left alone when no live lock names our engine", async () => {
			const { system, state } = fakeSystem();
			ports(system, state, { legacy: [TEST_PORT] });
			const sidecar = new EngineSidecar(CANDIDATES, system);

			await sidecar.start();

			expect(shutdownPorts(system)).toEqual([]);
			expect(system.killEngineProcess).not.toHaveBeenCalled();
			expect(spawnedPorts(system)).toEqual([FALLBACK]);
		});

		it("is left alone when a live lock names our engine, which is waited for instead", async () => {
			const { system, state } = fakeSystem();
			engineAlreadyRunning(state);
			ports(system, state, { legacy: [TEST_PORT] });
			const sidecar = new EngineSidecar(CANDIDATES, system);

			await sidecar.start();

			// Ours never answered: it was waited out on the first free candidate and
			// killed by its lock PID, and the legacy engine was never asked to leave.
			expect(shutdownPorts(system)).toEqual([]);
			expect(system.killEngineProcess).toHaveBeenCalledWith(ADOPTED_PID);
			expect(spawnedPorts(system)).toEqual([FALLBACK]);
		});

		it("on every candidate is named in the error, with and without a live lock", async () => {
			for (const locked of [false, true]) {
				const { system, state } = fakeSystem();
				if (locked) engineAlreadyRunning(state);
				ports(system, state, { legacy: CANDIDATES });
				const sidecar = new EngineSidecar(CANDIDATES, system);

				await expect(sidecar.start()).rejects.toThrow(/^Another Vayu engine is using port/);
				expect(shutdownPorts(system)).toEqual([]);
				expect(system.spawnEngine).not.toHaveBeenCalled();
			}
		});
	});

	it("refuses an empty candidate list", () => {
		const { system } = fakeSystem();
		expect(() => new EngineSidecar([], system)).toThrow(/at least one candidate/);
	});
});

describe("EngineSidecar - spawned engine", () => {
	const realPlatform = process.platform;
	afterEach(() => stubPlatform(realPlatform));

	it("spawns when nothing is on the port", async () => {
		const { system } = fakeSystem();
		const sidecar = new EngineSidecar([TEST_PORT], system);

		await sidecar.start();

		expect(system.spawnEngine).toHaveBeenCalledOnce();
		expect(vi.mocked(system.spawnEngine).mock.calls[0][1]).toContain(String(TEST_PORT));
		expect(sidecar.isRunning()).toBe(true);
	});

	/*
	 * #1558: the engine's own `engine_<stamp>.log` is the record now, so the
	 * app no longer needs the engine's console text at `-v 1` in production -
	 * only dev, where a developer is watching a terminal, keeps `2`. `isDev`
	 * is read once at module load, so this pins the mapping against whatever
	 * `NODE_ENV` this test run actually has rather than asserting a literal
	 * that would silently stop testing anything under a different one.
	 */
	it("passes --verbose 0 outside development, 2 in it", async () => {
		const { system } = fakeSystem();
		const sidecar = new EngineSidecar([TEST_PORT], system);

		await sidecar.start();

		const args = vi.mocked(system.spawnEngine).mock.calls[0][1];
		const verboseAt = args.indexOf("--verbose");
		expect(verboseAt).toBeGreaterThan(-1);
		expect(args[verboseAt + 1]).toBe(process.env.NODE_ENV === "development" ? "2" : "0");
	});

	it("stops what it spawned with SIGTERM off Windows", async () => {
		stubPlatform("linux");
		const { system, state } = fakeSystem();
		const sidecar = new EngineSidecar([TEST_PORT], system);
		await sidecar.start();

		await sidecar.stop();

		expect(state.spawned[0].signals).toContain("SIGTERM");
		expect(sidecar.isRunning()).toBe(false);
	});

	it("stops what it spawned on Windows, where the HTTP shutdown is the only graceful path", async () => {
		stubPlatform("win32");
		const { system, state } = fakeSystem();
		// A real engine exits once it has accepted POST /shutdown.
		(system.requestShutdown as ReturnType<typeof vi.fn>).mockImplementation(async () => {
			state.spawned[0]?.exit();
			state.healthy = false;
			return true;
		});
		const sidecar = new EngineSidecar([TEST_PORT], system);
		await sidecar.start();

		await sidecar.stop();

		// SIGTERM is not a request on Windows, it is an immediate kill - so the
		// stop path must not reach for one, and must not sit out the grace period
		// waiting for an engine that already left.
		expect(state.spawned[0].signals).toEqual([]);
		expect(sidecar.isRunning()).toBe(false);
	});

	it("force-kills a spawned engine that ignores the graceful shutdown", async () => {
		stubPlatform("linux");
		const { system, state } = fakeSystem();
		const sidecar = new EngineSidecar([TEST_PORT], system);
		await sidecar.start();
		state.spawned[0].ignoresSigterm = true;

		await sidecar.stop();

		expect(state.spawned[0].signals).toEqual(["SIGTERM", "SIGKILL"]);
		expect(sidecar.isRunning()).toBe(false);
	});
});

describe("EngineSidecar - an engine that dies at spawn", () => {
	/** Spawns a child that leaves the way `die` says, instead of coming up. */
	function spawnsAndDies(
		state: { spawned: FakeChild[] },
		system: SidecarSystem,
		die: (child: FakeChild) => void
	) {
		(system.spawnEngine as ReturnType<typeof vi.fn>).mockImplementation(() => {
			const child = new FakeChild();
			state.spawned.push(child);
			die(child);
			return child as unknown as ChildProcess;
		});
	}

	it("fails at the exit instead of polling out the 45-second ceiling", async () => {
		const { system, state } = fakeSystem();
		// The outcome sidecar.ts calls expected: the engine could not take its own
		// lock, so it is gone milliseconds after the spawn.
		spawnsAndDies(state, system, (child) => child.exit(3, null));
		const sidecar = new EngineSidecar([TEST_PORT], system);

		await expect(sidecar.start()).rejects.toThrow(/exit code 3/);

		// The point of the fix, and what a revert breaks: without consulting the
		// child, the loop runs all 90 attempts before saying anything - 45 real
		// seconds with no window on screen. Two probes are the pre-spawn adoption
		// check and the loop's first pass.
		expect(vi.mocked(system.probeHealth).mock.calls.length).toBeLessThanOrEqual(3);
		expect(sidecar.isRunning()).toBe(false);
	});

	it("names the signal and the engine's last words", async () => {
		const { system, state } = fakeSystem();
		spawnsAndDies(state, system, (child) => {
			child.say("error while loading shared libraries: libssl.so.3");
			child.exit(null, "SIGABRT");
		});
		const sidecar = new EngineSidecar([TEST_PORT], system);

		// The stderr line is the whole diagnosis; an exit status alone sends the
		// user to the logs for it.
		await expect(sidecar.start()).rejects.toThrow(/libssl\.so\.3/);
		await expect(sidecar.start()).rejects.toThrow(/signal SIGABRT/);
	});

	// #1558: the stderr tail is still collected for the failure message above -
	// that assertion reds on its own if the collection ever breaks - but the
	// line itself must not also be re-printed; the engine's own file is that
	// record now. Mutation check: restore the `console.error` call this issue
	// removed from the stderr `"data"` handler and this reds.
	it("drains stdout and stderr without printing either", async () => {
		const log = vi.spyOn(console, "log").mockImplementation(() => {});
		const error = vi.spyOn(console, "error").mockImplementation(() => {});
		const { system, state } = fakeSystem();
		const sidecar = new EngineSidecar([TEST_PORT], system);
		await sidecar.start();

		state.spawned[0].stdout.emit("data", "engine startup line\n");
		state.spawned[0].stderr.emit("data", "a debug line\n");

		expect(log).not.toHaveBeenCalled();
		expect(error).not.toHaveBeenCalled();
		log.mockRestore();
		error.mockRestore();
	});

	it("reports a spawn that never produced a process at all", async () => {
		const { system, state } = fakeSystem();
		spawnsAndDies(state, system, (child) => {
			queueMicrotask(() => child.emit("error", new Error("spawn EACCES")));
		});
		const sidecar = new EngineSidecar([TEST_PORT], system);

		await expect(sidecar.start()).rejects.toThrow(/EACCES/);
		expect(sidecar.isRunning()).toBe(false);
	});

	it("still waits out the ceiling for an engine that is merely slow", async () => {
		const { system, state } = fakeSystem();
		// Spawns, stays alive, never answers: the loop has nothing to shortcut on
		// and must not mistake "not ready yet" for "dead".
		spawnsAndDies(state, system, () => {});
		const sidecar = new EngineSidecar([TEST_PORT], system);

		await expect(sidecar.start()).rejects.toThrow(EngineNotReadyError);
		// The early exit must not have shortened the wait for a live engine.
		expect(vi.mocked(system.probeHealth).mock.calls.length).toBeGreaterThan(50);
	});

	it("separates a slow engine from a dead one by error type, not by message", async () => {
		// The launch path branches on this distinction to decide whether to quit,
		// so the two failures must not be one type: a dead engine is fatal, a slow
		// one is the renderer's problem and the app stays up (see main.ts).
		const slow = fakeSystem();
		spawnsAndDies(slow.state, slow.system, () => {});
		await expect(new EngineSidecar([TEST_PORT], slow.system).start()).rejects.toBeInstanceOf(
			EngineNotReadyError
		);

		const dead = fakeSystem();
		spawnsAndDies(dead.state, dead.system, (child) => {
			queueMicrotask(() => child.emit("exit", 127, null));
		});
		await expect(
			new EngineSidecar([TEST_PORT], dead.system).start()
		).rejects.not.toBeInstanceOf(EngineNotReadyError);
	});

	it("ramps the health poll so a fast engine is not held for a full quantum", async () => {
		const { system, state } = fakeSystem();
		spawnsAndDies(state, system, () => {});
		// The engine comes up during the first gap between probes. The probe
		// before it cannot succeed - nothing is listening microseconds after
		// spawn() returns - which is exactly why a flat interval made its own
		// length the floor on every healthy launch.
		vi.mocked(system.sleep).mockImplementation(async () => {
			state.healthy = true;
		});

		await new EngineSidecar([TEST_PORT], system).start();

		// The one sleep it paid is the ramp's first step, not the 500ms ceiling.
		// Revert the ramp and this reads 500.
		expect(vi.mocked(system.sleep).mock.calls).toEqual([
			[ENGINE_HEALTH_POLL_INITIAL_INTERVAL_MS],
		]);
		expect(ENGINE_HEALTH_POLL_INITIAL_INTERVAL_MS).toBeLessThan(
			ENGINE_HEALTH_POLL_MAX_INTERVAL_MS
		);
	});

	it("doubles the poll interval up to the ceiling and spends the whole budget", async () => {
		const { system, state } = fakeSystem();
		spawnsAndDies(state, system, () => {});
		const sidecar = new EngineSidecar([TEST_PORT], system);
		// The budget's sleeps, before the watch on the slow engine adds its own.
		let slept: number[] = [];
		sidecar.onLifecycle((lifecycle) => {
			if (lifecycle.kind === "slow") {
				slept = vi.mocked(system.sleep).mock.calls.map(([ms]) => ms);
			}
		});

		await expect(sidecar.start()).rejects.toBeInstanceOf(EngineNotReadyError);

		expect(slept.slice(0, 4)).toEqual([50, 100, 200, 400]);
		expect(slept.every((ms) => ms <= ENGINE_HEALTH_POLL_MAX_INTERVAL_MS)).toBe(true);
		expect(slept[slept.length - 1]).toBe(ENGINE_HEALTH_POLL_MAX_INTERVAL_MS);
		// The ceiling the engine's own startup housekeeping is priced against is
		// unchanged by the ramp: it is a budget of waiting, not an attempt count.
		const total = slept.reduce((sum, ms) => sum + ms, 0);
		expect(total).toBeGreaterThanOrEqual(ENGINE_HEALTH_POLL_BUDGET_MS);
		expect(total).toBeLessThan(
			ENGINE_HEALTH_POLL_BUDGET_MS + ENGINE_HEALTH_POLL_MAX_INTERVAL_MS
		);
	});
});

describe("EngineSidecar - the missing-binary message", () => {
	function removeBinaries() {
		for (const name of ["vayu-engine", "vayu-engine.exe"]) {
			rmSync(join(fake.userData, "bin", name), { force: true });
		}
	}

	it("points at the build entry point that exists", async () => {
		const { system } = fakeSystem();
		removeBinaries();
		const sidecar = new EngineSidecar([TEST_PORT], system);

		// Read exactly once by a user, at the moment nothing works, so every line
		// of it has to lead somewhere real.
		await expect(sidecar.start()).rejects.toThrow(/python build\.py -e/);
		await expect(sidecar.start()).rejects.toThrow(/docs\/building\.md/);
		expect(system.spawnEngine).not.toHaveBeenCalled();
	});

	it("leaves no reference to the build-script directory the repo does not have", () => {
		const here = dirname(fileURLToPath(import.meta.url));
		const sources = readdirSync(here, { recursive: true, withFileTypes: true })
			.filter((entry) => entry.isFile() && /\.tsx?$/.test(entry.name))
			// This file spells the dead path in the assertion below, so scanning it
			// would flag the guard itself.
			.filter((entry) => entry.name !== "sidecar.test.ts")
			.map((entry) => readFileSync(join(entry.parentPath, entry.name), "utf8"));

		// Without this the scan below passes on an empty list - the failure mode
		// CLAUDE.md records a source guard sitting in for weeks.
		expect(sources.length).toBeGreaterThan(10);
		expect(sources.join("").length).toBeGreaterThan(10_000);

		const deadPath = ["scripts", "build", ""].join("/");
		expect(sources.filter((source) => source.includes(deadPath))).toEqual([]);
	});
});

describe("EngineSidecar - restart racing quit", () => {
	it("does not spawn an engine when quit lands in the stop-to-spawn gap", async () => {
		const { system } = fakeSystem();
		const sidecar = new EngineSidecar([TEST_PORT], system);
		await sidecar.start();

		// The port-release pause is the gap: the old engine is down and the new one
		// is not spawned yet. A quit arriving here used to leave a fresh engine
		// nothing would ever kill.
		let quitting: Promise<void> | null = null;
		vi.mocked(system.sleep).mockImplementation(async (ms: number) => {
			if (ms === ENGINE_PORT_RELEASE_DELAY_MS && !quitting) {
				quitting = sidecar.shutdown();
			}
		});

		await expect(sidecar.restart(0)).rejects.toThrow(/shutting down/i);
		await quitting;

		// The first start's spawn, and nothing after it.
		expect(system.spawnEngine).toHaveBeenCalledOnce();
		expect(sidecar.isRunning()).toBe(false);
	});

	it("refuses to restart once the app is shutting down", async () => {
		const { system } = fakeSystem();
		const sidecar = new EngineSidecar([TEST_PORT], system);
		await sidecar.start();

		await sidecar.shutdown();

		await expect(sidecar.restart(0)).rejects.toThrow(/shutting down/i);
		expect(system.spawnEngine).toHaveBeenCalledOnce();
	});
});

/*
 * #3336: one lifecycle, changed in one place and published, and one queue that
 * start, stop, restart and shutdown share. Each case names its mutation check.
 */
describe("EngineSidecar - lifecycle", () => {
	function recordLifecycle(sidecar: EngineSidecar): EngineLifecycle["kind"][] {
		const kinds: EngineLifecycle["kind"][] = [];
		sidecar.onLifecycle((lifecycle) => kinds.push(lifecycle.kind));
		return kinds;
	}

	/** Settles the first time the lifecycle enters `kind`. */
	function lifecycleReaches(
		sidecar: EngineSidecar,
		kind: EngineLifecycle["kind"]
	): Promise<EngineLifecycle> {
		return new Promise((resolve) => {
			const unsubscribe = sidecar.onLifecycle((lifecycle) => {
				if (lifecycle.kind !== kind) return;
				unsubscribe();
				resolve(lifecycle);
			});
		});
	}

	it("walks from idle through the port choice and the spawn to ready", async () => {
		const { system } = fakeSystem();
		const sidecar = new EngineSidecar([TEST_PORT], system);
		expect(sidecar.getLifecycle()).toEqual({ kind: "idle" });
		const kinds = recordLifecycle(sidecar);

		await sidecar.start();

		expect(kinds).toEqual(["choosingPort", "spawning", "ready"]);
		expect(sidecar.getLifecycle()).toEqual({ kind: "ready" });
	});

	// Mutation check: return a fresh `enqueue` from every `restart()` call
	// instead of the pending one, and three engines are spawned.
	it("joins a restart requested while one is running, and spawns one engine for both", async () => {
		const { system } = fakeSystem();
		const sidecar = new EngineSidecar([TEST_PORT], system);
		await sidecar.start();

		const first = sidecar.restart(0);
		const second = sidecar.restart(0);
		await Promise.all([first, second]);

		expect(second).toBe(first);
		// The first start's, and one for the two restarts.
		expect(system.spawnEngine).toHaveBeenCalledTimes(2);
		expect(sidecar.isRunning()).toBe(true);
	});

	// Mutation check: have `start()` and `restart()` call `runStart` /
	// `runRestart` directly rather than through `enqueue`, and the restart stops
	// the child the first start is polling, which rejects that start.
	it("lets the first start finish when a restart arrives during its health poll", async () => {
		const { system, state } = fakeSystem();
		const sidecar = new EngineSidecar([TEST_PORT], system);
		// The first engine misses its first probe, so the start is mid-poll when
		// the restart is asked for.
		let missedOnce = false;
		vi.mocked(system.probeHealth).mockImplementation(async () => {
			if (state.spawned.length === 1 && !missedOnce) {
				missedOnce = true;
				return null;
			}
			return state.healthy ? ourEngine() : null;
		});
		// A real engine leaves once it has accepted POST /shutdown.
		vi.mocked(system.requestShutdown).mockImplementation(async () => {
			state.spawned[state.spawned.length - 1]?.exit();
			return true;
		});
		// A macrotask turn per sleep: a restart running beside the start, rather
		// than after it, has stopped the child by the start's next probe.
		let restarting: Promise<void> | undefined;
		vi.mocked(system.sleep).mockImplementation(async () => {
			restarting ??= sidecar.restart(0);
			await new Promise((resolve) => setImmediate(resolve));
		});

		await expect(sidecar.start()).resolves.toBeUndefined();
		expect(restarting).toBeDefined();
		await restarting;

		expect(system.spawnEngine).toHaveBeenCalledTimes(2);
		// The restart stopped the first engine, after its start was done.
		expect(system.requestShutdown).toHaveBeenCalledOnce();
		expect(sidecar.getLifecycle()).toEqual({ kind: "ready" });
	});

	// Mutation check: drop the `readyAfterSlowHooks` loop in `transition()` and
	// the hook is never called.
	it("runs the ready-after-slow hook when a slow engine answers", async () => {
		const { system } = fakeSystem();
		let answering = false;
		system.probeHealth = oursWhen(() => answering);
		const sidecar = new EngineSidecar([TEST_PORT], system);
		const onReadyAfterSlow = vi.fn();
		sidecar.onReadyAfterSlow(onReadyAfterSlow);
		const ready = lifecycleReaches(sidecar, "ready");

		await expect(sidecar.start()).rejects.toBeInstanceOf(EngineNotReadyError);
		expect(sidecar.getLifecycle()).toEqual({ kind: "slow" });
		expect(onReadyAfterSlow).not.toHaveBeenCalled();

		answering = true;
		await ready;

		expect(onReadyAfterSlow).toHaveBeenCalledOnce();
		expect(sidecar.isRunning()).toBe(true);
	});

	// Mutation check: drop the `transition(crash)` in `childLeft` and the
	// lifecycle stays `ready` over a dead engine.
	it("publishes a crash, with the exit status and the engine's last words, after ready", async () => {
		const { system, state } = fakeSystem();
		const sidecar = new EngineSidecar([TEST_PORT], system);
		await sidecar.start();
		const kinds = recordLifecycle(sidecar);

		state.spawned[0].stderr.emit("data", "database disk image is malformed\n");
		state.spawned[0].emit("exit", null, "SIGSEGV");

		expect(sidecar.getLifecycle()).toEqual({
			kind: "crashed",
			code: null,
			signal: "SIGSEGV",
			stderrTail: ["database disk image is malformed"],
			error: null,
		});
		expect(kinds).toEqual(["crashed"]);
		expect(sidecar.isRunning()).toBe(false);
	});

	// #3682: the log redaction set blanks a field named `code`, so the exit
	// status is logged as `exitCode`. The record goes through the real logger and
	// its console sink, so the redaction is the real one.
	// Mutation check: log `{ code, signal }` and the line reads `code=<redacted>`.
	it("logs the engine's exit status where redaction leaves it readable", async () => {
		const { system, state } = fakeSystem();
		const sidecar = new EngineSidecar([TEST_PORT], system);
		await sidecar.start();
		appLogger().applyFloor("debug");
		const written: string[] = [];
		vi.spyOn(process.stdout, "write").mockImplementation((chunk) => {
			written.push(String(chunk));
			return true;
		});

		state.spawned[0].emit("exit", 3, null);

		const line = written.find((entry) => entry.includes("Engine exited"));
		expect(line).toContain("exitCode=3");
		expect(line).not.toContain("<redacted>");
	});

	it("publishes a crash for a child error after ready", async () => {
		const { system, state } = fakeSystem();
		const sidecar = new EngineSidecar([TEST_PORT], system);
		await sidecar.start();

		state.spawned[0].emit("error", new Error("read EPIPE"));

		expect(sidecar.getLifecycle()).toMatchObject({ kind: "crashed", error: "read EPIPE" });
		expect(sidecar.isRunning()).toBe(false);
	});

	it("publishes a crash for a slow engine that dies, and stops watching it", async () => {
		const { system, state } = fakeSystem();
		system.probeHealth = vi.fn(async () => null);
		const sidecar = new EngineSidecar([TEST_PORT], system);
		const onReadyAfterSlow = vi.fn();
		sidecar.onReadyAfterSlow(onReadyAfterSlow);
		await expect(sidecar.start()).rejects.toBeInstanceOf(EngineNotReadyError);

		state.spawned[0].emit("exit", 3, null);

		expect(sidecar.getLifecycle()).toMatchObject({ kind: "crashed", code: 3 });
		expect(onReadyAfterSlow).not.toHaveBeenCalled();
	});

	it("publishes a crash for an engine that dies before it answers", async () => {
		const { system, state } = fakeSystem();
		system.probeHealth = vi.fn(async () => null);
		vi.mocked(system.spawnEngine).mockImplementation(() => {
			const child = new FakeChild();
			state.spawned.push(child);
			child.say("cannot open shared object file");
			child.exit(127);
			return child as unknown as ChildProcess;
		});
		const sidecar = new EngineSidecar([TEST_PORT], system);

		await expect(sidecar.start()).rejects.toThrow(/exit code 127/);

		expect(sidecar.getLifecycle()).toEqual({
			kind: "crashed",
			code: 127,
			signal: null,
			stderrTail: ["cannot open shared object file"],
			error: null,
		});
	});

	it("goes back to idle when a start fails before it has a child", async () => {
		const { system } = fakeSystem();
		system.isPortFree = vi.fn(async () => false);
		const sidecar = new EngineSidecar([TEST_PORT], system);

		await expect(sidecar.start()).rejects.toBeInstanceOf(EnginePortInUseError);

		expect(sidecar.getLifecycle()).toEqual({ kind: "idle" });
	});

	// Mutation check: drop the `CHILD_EXPECTED_STATES` test in `childLeft`, so
	// every exit of the current child is a crash, and the stops here publish one.
	it("publishes no crash for a restart or a stop it was asked for", async () => {
		const { system } = fakeSystem();
		const sidecar = new EngineSidecar([TEST_PORT], system);
		await sidecar.start();
		const kinds = recordLifecycle(sidecar);

		await sidecar.restart(0);
		await sidecar.stop();

		expect(kinds).toEqual([
			"replacing",
			"choosingPort",
			"spawning",
			"ready",
			"stopping",
			"stopped",
		]);
	});

	// Mutation check: drop the `this.process !== child` return in `childLeft`
	// and the old engine's exit drops the new one's handle and reads as a crash.
	it("publishes no crash for the previous engine's exit landing after a restart", async () => {
		const { system, state } = fakeSystem();
		const sidecar = new EngineSidecar([TEST_PORT], system);
		await sidecar.start();
		await sidecar.restart(0);

		state.spawned[0].emit("exit", 0, null);

		expect(sidecar.getLifecycle()).toEqual({ kind: "ready" });
		expect(sidecar.isRunning()).toBe(true);
	});

	// Mutation check: drop the `shuttingDown` guard at the top of `transition()`
	// and the start that was already polling publishes `ready` after `stopping`.
	it("leaves stopping only for stopped once the app is quitting", async () => {
		const { system, state } = fakeSystem();
		const sidecar = new EngineSidecar([TEST_PORT], system);
		const kinds = recordLifecycle(sidecar);
		// The quit lands while the start's health probe is out.
		let quitting: Promise<void> | undefined;
		vi.mocked(system.probeHealth).mockImplementation(async () => {
			if (state.spawned.length > 0) quitting ??= sidecar.shutdown();
			return state.healthy ? ourEngine() : null;
		});

		await sidecar.start();
		await quitting;

		expect(kinds).toEqual(["choosingPort", "spawning", "stopping", "stopped"]);
		expect(sidecar.isRunning()).toBe(false);
	});
});

/*
 * What `classifyEngineStartFailure` (engine-start-failure.ts) reads when the
 * first start rejects, to tell a launch that failed from a start a quit or a
 * restart overtook. The caller asks in its own rejection handler, so that is
 * where these read the answer.
 */
describe("EngineSidecar - whether a failed start is the last word", () => {
	/** The start's rejection, with the two facts read the moment it reaches the caller. */
	function startOutcome(sidecar: EngineSidecar) {
		return sidecar.start().then(
			() => null,
			(error: unknown) => ({
				error,
				shuttingDown: sidecar.isShuttingDown(),
				restartPending: sidecar.hasRestartPending(),
			})
		);
	}

	// Mutation check: have `isShuttingDown()` return false and the abort reads
	// as an ordinary failed start.
	it("is overtaken by a quit that lands during the health poll", async () => {
		const { system, state } = fakeSystem();
		const sidecar = new EngineSidecar([TEST_PORT], system);
		let quitting: Promise<void> | undefined;
		system.probeHealth = vi.fn(async () => {
			if (state.spawned.length > 0) quitting ??= sidecar.shutdown();
			return null;
		});

		const outcome = await startOutcome(sidecar);
		await quitting;

		expect(outcome).toMatchObject({ shuttingDown: true, restartPending: false });
		expect(String((outcome?.error as Error).message)).toMatch(/shutting down/);
	});

	// Mutation check: drop `this.pendingRestart = run;` from `restart()`, or have
	// `hasRestartPending()` return false, and the restart reads as absent while
	// it is still waiting behind the failed start.
	it("is overtaken by a restart asked for while the start was polling", async () => {
		const { system, state } = fakeSystem();
		const sidecar = new EngineSidecar([TEST_PORT], system);
		let restarting: Promise<void> | undefined;
		system.probeHealth = vi.fn(async () => {
			if (state.spawned.length !== 1) return state.healthy ? ourEngine() : null;
			if (!restarting) {
				restarting = sidecar.restart(0);
				state.spawned[0].exit(127);
			}
			return null;
		});

		const outcome = await startOutcome(sidecar);
		await restarting;

		expect(outcome).toMatchObject({ shuttingDown: false, restartPending: true });
		expect(String((outcome?.error as Error).message)).toMatch(/exit code 127/);
		// The restart then did what the start could not.
		expect(sidecar.getLifecycle()).toEqual({ kind: "ready" });
		expect(sidecar.hasRestartPending()).toBe(false);
	});

	it("is the last word when nothing overtook it", async () => {
		const { system, state } = fakeSystem();
		vi.mocked(system.spawnEngine).mockImplementation(() => {
			const child = new FakeChild();
			state.spawned.push(child);
			child.exit(127);
			return child as unknown as ChildProcess;
		});
		system.probeHealth = vi.fn(async () => null);
		const sidecar = new EngineSidecar([TEST_PORT], system);

		const outcome = await startOutcome(sidecar);

		expect(outcome).toMatchObject({ shuttingDown: false, restartPending: false });
	});
});

/*
 * #2153: `{"status":"ok"}` is what any service's health route says. The
 * default probes read real sockets, because the fakes above would "pass" a
 * probe that trusts `status` alone.
 */
describe("defaultSidecarSystem - recognising a Vayu engine", () => {
	const VAYU_HEALTH = { status: "ok", version: "0.0.0-test", workers: 8 };
	const servers: Server[] = [];

	/** A listener on a free loopback port answering `GET /health` with `body`. */
	async function serveHealth(body: unknown): Promise<number> {
		const server = createServer((_request, response) => {
			response.setHeader("Content-Type", "application/json");
			response.end(JSON.stringify(body));
		});
		servers.push(server);
		await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
		return (server.address() as AddressInfo).port;
	}

	afterEach(async () => {
		await Promise.all(
			servers.splice(0).map((server) => new Promise((resolve) => server.close(resolve)))
		);
	});

	it.each([
		["status alone", { status: "ok" }],
		["no workers", { status: "ok", version: "0.0.0-test" }],
		["no version", { status: "ok", workers: 8 }],
		["a numeric version", { status: "ok", version: 1, workers: 8 }],
		["a string workers", { status: "ok", version: "0.0.0-test", workers: "8" }],
		["a status other than ok", { ...VAYU_HEALTH, status: "starting" }],
	])("does not take a reply with %s for an engine", async (_name, body) => {
		const port = await serveHealth(body);

		expect(await defaultSidecarSystem.probeHealth(port)).toBeNull();
	});

	it("takes status, a string version and a numeric workers for an engine", async () => {
		const port = await serveHealth(VAYU_HEALTH);

		// No `dataDir`: an engine older than #3328, which the sidecar asks the
		// lock file about.
		expect(await defaultSidecarSystem.probeHealth(port)).toEqual({ dataDir: null });
	});

	it("reads the data directory the engine reports, and only a string one", async () => {
		const reporting = await serveHealth({ ...VAYU_HEALTH, dataDir: "/srv/vayu" });
		const garbled = await serveHealth({ ...VAYU_HEALTH, dataDir: 7 });

		expect(await defaultSidecarSystem.probeHealth(reporting)).toEqual({ dataDir: "/srv/vayu" });
		expect(await defaultSidecarSystem.probeHealth(garbled)).toEqual({ dataDir: null });
	});

	it("skips a marker-less listener as held and replaces the Vayu engine on the next candidate", async () => {
		const foreignPort = await serveHealth({ status: "ok" });
		const enginePort = await serveHealth({ ...VAYU_HEALTH, dataDir: engineDataDirectory() });
		const engineServer = servers[servers.length - 1];
		const { system, state } = fakeSystem({
			// The real probe until this test's own engine exists, which has no
			// socket to answer on.
			probeHealth: async (port: number) =>
				state.spawned.length > 0
					? ourEngine()
					: await defaultSidecarSystem.probeHealth(port),
			isPortFree: defaultSidecarSystem.isPortFree,
			requestShutdown: vi.fn(async () => {
				engineServer.closeAllConnections();
				await new Promise((resolve) => engineServer.close(resolve));
				return true;
			}),
		});
		const sidecar = new EngineSidecar([foreignPort, enginePort], system);

		await sidecar.start();

		expect(sidecar.getApiUrl()).toBe(`http://127.0.0.1:${enginePort}`);
		expect(vi.mocked(system.requestShutdown).mock.calls).toEqual([[enginePort]]);
		expect(system.spawnEngine).toHaveBeenCalledOnce();
	});

	it("never shuts down a marker-less listener, even when it is the only candidate", async () => {
		const foreignPort = await serveHealth({ status: "ok" });
		const { system } = fakeSystem({
			probeHealth: defaultSidecarSystem.probeHealth,
			isPortFree: defaultSidecarSystem.isPortFree,
		});
		const sidecar = new EngineSidecar([foreignPort], system);

		await expect(sidecar.start()).rejects.toBeInstanceOf(EnginePortInUseError);

		expect(system.requestShutdown).not.toHaveBeenCalled();
		expect(system.spawnEngine).not.toHaveBeenCalled();
	});

	// #3328, over a real socket: the fakes above would "pass" a probe that
	// dropped `dataDir` on the way to the sidecar.
	it("never shuts down a Vayu engine serving another data directory", async () => {
		const otherPort = await serveHealth({ ...VAYU_HEALTH, ...FOREIGN_ENGINE });
		const { system } = fakeSystem({
			probeHealth: defaultSidecarSystem.probeHealth,
			isPortFree: defaultSidecarSystem.isPortFree,
		});
		const sidecar = new EngineSidecar([otherPort], system);

		await expect(sidecar.start()).rejects.toThrow(
			`Another Vayu engine is using port ${otherPort}. Quit it and press Retry.`
		);

		expect(system.requestShutdown).not.toHaveBeenCalled();
		expect(system.spawnEngine).not.toHaveBeenCalled();
	});
});

/*
 * #3328: the data directory an engine reports is compared after resolving
 * both sides, with case folded on Windows only. The platform is stubbed, so
 * both branches run on every runner. Mutation check: fold case on every
 * platform and the posix case reds; drop the fold and the win32 case reds.
 */
describe("isSameDataDirectory", () => {
	const realPlatform = process.platform;
	afterEach(() => stubPlatform(realPlatform));

	it("ignores case and separator style on win32", () => {
		stubPlatform("win32");

		expect(
			isSameDataDirectory(
				"c:\\Users\\Me\\AppData\\Roaming\\Vayu",
				"C:/users/me/appdata/roaming/vayu/"
			)
		).toBe(true);
		expect(isSameDataDirectory("C:\\Users\\Me\\Vayu", "C:\\Users\\Me\\Vayu-test")).toBe(false);
	});

	it("keeps case on posix, and ignores a trailing separator and dot segments", () => {
		stubPlatform("linux");

		expect(isSameDataDirectory("/home/me/.config/Vayu", "/home/me/.config/./Vayu/")).toBe(true);
		expect(isSameDataDirectory("/home/me/.config/vayu", "/home/me/.config/Vayu")).toBe(false);
	});

	it("keeps case on darwin", () => {
		stubPlatform("darwin");

		expect(
			isSameDataDirectory(
				"/Users/me/Library/Application Support/vayu",
				"/Users/me/Library/Application Support/Vayu"
			)
		).toBe(false);
	});
});
