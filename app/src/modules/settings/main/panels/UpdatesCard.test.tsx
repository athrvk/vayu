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
 * The card's job is to tell the four outcomes apart. Getting that wrong is not
 * cosmetic - reporting "couldn't check" for a development build, or leaving a
 * stale "you're up to date" on screen while a new check runs, both say
 * something untrue about the user's install.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { useToastStore } from "@/stores";
import { useUpdateVerificationStore } from "@/stores/update-verification-store";
import { UpdatesCard } from "./UpdatesCard";

const checkForUpdates = vi.fn();
const openReleasePage = vi.fn();
const quitForUpdate = vi.fn();
const openThirdPartyNotices = vi.fn();

beforeEach(() => {
	checkForUpdates.mockReset();
	openReleasePage.mockReset();
	quitForUpdate.mockReset();
	openThirdPartyNotices.mockReset().mockResolvedValue("");
	useUpdateVerificationStore.setState({ failure: null });
	(window as unknown as { electronAPI: unknown }).electronAPI = {
		checkForUpdates,
		openReleasePage,
		quitForUpdate,
		openThirdPartyNotices,
	};
});

afterEach(() => {
	delete (window as unknown as { electronAPI?: unknown }).electronAPI;
	useToastStore.setState({ toasts: [] });
});

const clickCheck = async () => {
	// The handler is async, so the click has to be flushed inside act or the
	// assertions run against the pre-resolve render.
	await act(async () => {
		fireEvent.click(screen.getByRole("button", { name: /check for updates/i }));
	});
};

describe("UpdatesCard", () => {
	it("reports being up to date", async () => {
		checkForUpdates.mockResolvedValue({ status: "up-to-date", version: "0.9.0" });
		render(<UpdatesCard />);
		await clickCheck();
		expect(await screen.findByText(/up to date/i)).toBeInTheDocument();
	});

	it("offers the release notes when an update exists", async () => {
		checkForUpdates.mockResolvedValue({
			status: "available",
			version: "1.0.0",
			strategy: "notify",
			releaseUrl: "https://example.test/v1.0.0",
		});
		render(<UpdatesCard />);
		await clickCheck();
		fireEvent.click(await screen.findByRole("button", { name: /release notes/i }));
		expect(openReleasePage).toHaveBeenCalledWith();
	});

	it("offers the install command only when the platform needs one", async () => {
		// macOS is ad-hoc signed and updates out-of-band, so it gets a command
		// to copy. Every other platform would be told to run a script it does
		// not need.
		checkForUpdates.mockResolvedValue({
			status: "available",
			version: "1.0.0",
			strategy: "silent",
			releaseUrl: "u",
		});
		const { unmount } = render(<UpdatesCard />);
		await clickCheck();
		expect(await screen.findByText(/is available/)).toBeInTheDocument();
		expect(screen.queryByRole("button", { name: /install command/i })).toBeNull();
		unmount();

		checkForUpdates.mockResolvedValue({
			status: "available",
			version: "1.0.0",
			strategy: "notify",
			releaseUrl: "u",
			installCommand: "curl … | bash",
		});
		render(<UpdatesCard />);
		await clickCheck();
		expect(await screen.findByRole("button", { name: /install command/i })).toBeInTheDocument();
	});

	it("offers to quit, since the copied command cannot replace a running app", async () => {
		// Copying the command is only half of it - the installer aborts rather
		// than delete a bundle whose processes are live. Quitting from here also
		// avoids the Automation consent prompt the script's own quit hits.
		checkForUpdates.mockResolvedValue({
			status: "available",
			version: "1.0.0",
			strategy: "notify",
			releaseUrl: "u",
			installCommand: "curl … | bash",
		});
		render(<UpdatesCard />);
		await clickCheck();
		fireEvent.click(await screen.findByRole("button", { name: /quit to update/i }));
		expect(quitForUpdate).toHaveBeenCalled();
	});

	it("does not offer to quit on a platform that installs its own update", async () => {
		// The silent path restarts into the update by itself; a quit button
		// there would just close the app for no reason.
		checkForUpdates.mockResolvedValue({
			status: "available",
			version: "1.0.0",
			strategy: "silent",
			releaseUrl: "u",
		});
		render(<UpdatesCard />);
		await clickCheck();
		expect(await screen.findByText(/is available/)).toBeInTheDocument();
		expect(screen.queryByRole("button", { name: /quit to update/i })).toBeNull();
	});

	it("does not call an unavailable build an error", async () => {
		checkForUpdates.mockResolvedValue({
			status: "unavailable",
			detail: "Update checks only run in packaged builds of Vayu.",
		});
		render(<UpdatesCard />);
		await clickCheck();
		expect(await screen.findByText(/only run in packaged builds/i)).toBeInTheDocument();
		expect(screen.queryByText(/couldn't check/i)).toBeNull();
	});

	it("shows the reason a check failed", async () => {
		checkForUpdates.mockResolvedValue({ status: "error", message: "getaddrinfo ENOTFOUND" });
		render(<UpdatesCard />);
		await clickCheck();
		expect(await screen.findByText(/getaddrinfo ENOTFOUND/)).toBeInTheDocument();
	});

	it("surfaces a rejected invoke rather than staying silent", async () => {
		// If the IPC channel is missing the promise rejects; without a catch the
		// button would spin forever with no explanation.
		checkForUpdates.mockRejectedValue(new Error("No handler registered"));
		render(<UpdatesCard />);
		await clickCheck();
		expect(await screen.findByText(/No handler registered/)).toBeInTheDocument();
	});

	it("clears the previous answer before the next check replies", async () => {
		checkForUpdates.mockResolvedValue({ status: "up-to-date", version: "0.9.0" });
		render(<UpdatesCard />);
		await clickCheck();
		expect(await screen.findByText(/up to date/i)).toBeInTheDocument();

		let release!: () => void;
		checkForUpdates.mockReturnValue(
			new Promise((resolve) => {
				release = () => resolve({ status: "error", message: "boom" });
			})
		);
		await clickCheck();
		// Mid-flight: the old answer must be gone, not still asserting the app
		// is current.
		expect(screen.queryByText(/up to date/i)).toBeNull();
		expect(screen.getByText(/Checking/)).toBeInTheDocument();
		release();
		await waitFor(() => expect(screen.getByText(/boom/)).toBeInTheDocument());
	});

	it("keeps the button focusable while a check runs, and a second press asks nothing (#4226)", async () => {
		let release!: () => void;
		checkForUpdates.mockReturnValue(
			new Promise((resolve) => {
				release = () => resolve({ status: "up-to-date", version: "0.9.0" });
			})
		);
		render(<UpdatesCard />);
		await clickCheck();

		const button = screen.getByRole("button", { name: /check for updates/i });
		expect(button).toHaveAttribute("aria-disabled", "true");
		expect(button).not.toBeDisabled();
		await clickCheck();
		expect(checkForUpdates).toHaveBeenCalledTimes(1);

		release();
		expect(await screen.findByText(/up to date/i)).toBeInTheDocument();
		expect(button).not.toHaveAttribute("aria-disabled");
	});

	it("says so when running outside the desktop app", async () => {
		delete (window as unknown as { electronAPI?: unknown }).electronAPI;
		render(<UpdatesCard />);
		expect(screen.getByText(/available in the desktop app/i)).toBeInTheDocument();
		expect(screen.getByRole("button", { name: /check for updates/i })).toBeDisabled();
	});

	describe("third-party notices (#2693)", () => {
		const clickNotices = async () => {
			await act(async () => {
				fireEvent.click(screen.getByRole("button", { name: "Third-party notices" }));
			});
		};

		it("asks the main process to open the file, and stays silent when it opens", async () => {
			render(<UpdatesCard />);
			await clickNotices();
			expect(openThirdPartyNotices).toHaveBeenCalledExactlyOnceWith();
			expect(useToastStore.getState().toasts).toEqual([]);
		});

		it("toasts the reason when the main process could not open it", async () => {
			openThirdPartyNotices.mockResolvedValue("The notices file is missing.");
			render(<UpdatesCard />);
			await clickNotices();
			await waitFor(() => expect(useToastStore.getState().toasts).toHaveLength(1));
			const [toast] = useToastStore.getState().toasts;
			expect(toast.message).toBe(
				"Couldn't open the third-party notices - The notices file is missing."
			);
			expect(toast.variant).toBe("error");
		});

		it("is absent outside the desktop app, where there is no file to open", () => {
			delete (window as unknown as { electronAPI?: unknown }).electronAPI;
			render(<UpdatesCard />);
			expect(screen.queryByRole("button", { name: /third-party notices/i })).toBeNull();
		});
	});

	describe("a downloaded installer that did not verify (issue #2372)", () => {
		const REASON = "GitHub has no attestation for this installer (HTTP 404).";

		it("shows it on mount, though the event arrived before the panel did", () => {
			useUpdateVerificationStore.getState().setFailure({ version: "1.2.3", reason: REASON });
			render(<UpdatesCard />);
			expect(screen.getByText(/Couldn't verify Vayu 1\.2\.3\./)).toHaveTextContent(REASON);
		});

		it("offers the installer download beside it", () => {
			useUpdateVerificationStore.getState().setFailure({ version: "1.2.3", reason: REASON });
			render(<UpdatesCard />);
			fireEvent.click(screen.getByRole("button", { name: /download installer/i }));
			expect(openReleasePage).toHaveBeenCalledWith();
		});

		it("stays ahead of an older check answer", async () => {
			checkForUpdates.mockResolvedValue({ status: "up-to-date", version: "0.9.0" });
			render(<UpdatesCard />);
			await clickCheck();
			expect(await screen.findByText(/up to date/i)).toBeInTheDocument();

			act(() => {
				useUpdateVerificationStore
					.getState()
					.setFailure({ version: "1.2.3", reason: REASON });
			});
			expect(await screen.findByText(/Couldn't verify/)).toBeInTheDocument();
			expect(screen.queryByText(/up to date/i)).toBeNull();
		});

		it("says nothing when nothing failed", () => {
			render(<UpdatesCard />);
			expect(screen.queryByText(/Couldn't verify/)).toBeNull();
		});
	});
});
