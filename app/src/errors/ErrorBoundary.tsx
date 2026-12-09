/**
 * Copyright (c) 2026 Atharva Kusumbia
 *
 * This source code is licensed under the Apache 2.0 license found in the
 * LICENSE file in the "app" directory of this source tree.
 */

/**
 * Catches a render error in the tree below it, logs it, and shows a fallback. With a `region` the
 * fallback is an `ErrorState` that fills the pane it replaces, so the rest of the window stays
 * mounted; without one it is the window-sized report the root mount shows.
 */

import { Component, ErrorInfo, ReactNode } from "react";
import { AlertCircle, RefreshCw, Home, Copy, Check } from "lucide-react";
import { ErrorState } from "@/components/shared/ErrorState";
import { Button, Card, CardContent, CardHeader, CardTitle } from "@/components/ui";
import { reloadApp } from "@/lib/reload-app";
import { logError } from "./error-logger";

/**
 * The main process replaces a record's whole `fields` with `{ truncated: true }` past 4000
 * serialised characters (`electron/log-ipc.ts`), and a deep component stack alone can reach that,
 * taking severity and component with it.
 */
const COMPONENT_STACK_LOG_CHARS = 2000;

/** How long "Copied" shows before the button offers the copy again. */
const COPIED_LABEL_MS = 2000;

// From package.json, injected by Vite (vite.config.ts `define`).
const APP_VERSION = typeof __VAYU_VERSION__ !== "undefined" ? __VAYU_VERSION__ : "0.1.1";

/** Electron and Chrome versions, read from the user agent. */
function getElectronInfo(): { electron: string; chrome: string } {
	const ua = navigator.userAgent;
	const electronMatch = ua.match(/Electron\/(\d+\.\d+\.\d+)/);
	const chromeMatch = ua.match(/Chrome\/(\d+\.\d+\.\d+\.\d+)/);
	return {
		electron: electronMatch?.[1] ?? "N/A",
		chrome: chromeMatch?.[1] ?? "N/A",
	};
}

interface Props {
	children: ReactNode;
	/**
	 * Names the part of the window this boundary covers, as a lowercase noun ("console"): it is
	 * logged as a field and reads in the fallback's title ("Couldn't render the console"). Its
	 * presence selects the in-place fallback over the window-sized one.
	 */
	region?: string;
	/** `pane` fills the region it replaces; `inline` is a one-line strip. Needs `region`. */
	variant?: "pane" | "inline";
	/**
	 * Clears a held error when the value changes. A React `key` on the boundary would remount
	 * healthy children on every change, which loses their state (`shell-tab-identity.test.tsx`).
	 */
	resetKey?: unknown;
	/**
	 * Adds "Reload app" to a pane fallback. For a boundary around a `React.lazy` surface: a chunk
	 * that failed to load is a cached rejection, so "Try again" re-throws it until the window
	 * reloads. Not for the inline strip, which has no room for it.
	 */
	reloadable?: boolean;
	onError?: (error: Error, errorInfo: ErrorInfo) => void;
}

interface State {
	hasError: boolean;
	error: Error | null;
	errorInfo: ErrorInfo | null;
	copied: boolean;
	/** A reload is waiting on its flush or on the user's answer; the pressed button shows it. */
	reloading: boolean;
}

export class ErrorBoundary extends Component<Props, State> {
	/** The pending reset of the "Copied" label, cleared on unmount so it never sets state after. */
	private copiedTimer: ReturnType<typeof setTimeout> | undefined;

	constructor(props: Props) {
		super(props);
		this.state = {
			hasError: false,
			error: null,
			errorInfo: null,
			copied: false,
			reloading: false,
		};
	}

	static getDerivedStateFromError(error: Error): Partial<State> {
		return {
			hasError: true,
			error,
		};
	}

	componentDidCatch(error: Error, errorInfo: ErrorInfo) {
		this.setState({ errorInfo });

		logError(error, "high", {
			component: "boundary",
			region: this.props.region,
			action: "componentDidCatch",
			metadata: {
				componentStack: errorInfo.componentStack?.slice(0, COMPONENT_STACK_LOG_CHARS),
			},
		});

		if (this.props.onError) {
			this.props.onError(error, errorInfo);
		}
	}

	componentWillUnmount() {
		clearTimeout(this.copiedTimer);
	}

	componentDidUpdate(prevProps: Props, prevState: State) {
		// `prevState.hasError` keeps the commit that first shows the error from clearing it: a key
		// that changed in the same render as the throw is not a reason to retry.
		if (prevState.hasError && !Object.is(prevProps.resetKey, this.props.resetKey)) {
			this.handleReset();
		}
	}

	handleReset = () => {
		this.setState({
			hasError: false,
			error: null,
			errorInfo: null,
			copied: false,
		});
	};

	handleReload = async () => {
		this.setState({ reloading: true });
		// A reload that goes ahead replaces the window, so only a refusal has a button to give back.
		if (!(await reloadApp())) this.setState({ reloading: false });
	};

	/** The report "Copy error info" puts on the clipboard. */
	generateErrorReport = (): string => {
		const { error, errorInfo } = this.state;
		const timestamp = new Date().toISOString();
		const electronInfo = getElectronInfo();

		const systemInfo = {
			appVersion: APP_VERSION,
			platform: navigator.platform,
			userAgent: navigator.userAgent,
			language: navigator.language,
			url: window.location.href,
			timestamp,
			...electronInfo,
		};

		const sections = [
			"=".repeat(60),
			"VAYU ERROR REPORT",
			"=".repeat(60),
			"",
			"## Timestamp",
			timestamp,
			"",
			"## App Version",
			APP_VERSION,
			"",
			"## Environment",
			`Platform: ${systemInfo.platform}`,
			`Language: ${systemInfo.language}`,
			`URL: ${systemInfo.url}`,
			`Electron: ${systemInfo.electron}`,
			`Chrome: ${systemInfo.chrome}`,
			"",
			"## User Agent",
			systemInfo.userAgent,
			"",
			"## Error Message",
			error?.message ?? "Unknown error",
			"",
			"## Error Name",
			error?.name ?? "Error",
			"",
			"## Stack Trace",
			error?.stack ?? "No stack trace available",
			"",
			"## Component Stack",
			errorInfo?.componentStack?.trim() ?? "No component stack available",
			"",
			"=".repeat(60),
		];

		return sections.join("\n");
	};

	handleCopyError = async () => {
		if (this.state.copied) return;
		const errorReport = this.generateErrorReport();

		try {
			await navigator.clipboard.writeText(errorReport);
			this.setState({ copied: true });

			clearTimeout(this.copiedTimer);
			this.copiedTimer = setTimeout(() => {
				this.setState({ copied: false });
			}, COPIED_LABEL_MS);
		} catch (err) {
			console.error("Failed to copy error report:", err);
		}
	};

	private renderCopyLabel() {
		return this.state.copied ? (
			<>
				<Check className="size-icon text-status-success-text" />
				Copied
			</>
		) : (
			<>
				<Copy className="size-icon" />
				Copy error info
			</>
		);
	}

	private renderCopyButton(inline: boolean) {
		return (
			<Button
				variant={inline ? "link" : "outline"}
				size="sm"
				onClick={this.handleCopyError}
				unavailable={this.state.copied}
				className={inline ? "h-auto p-0" : undefined}
			>
				{this.renderCopyLabel()}
			</Button>
		);
	}

	private renderPanelFallback(region: string) {
		const title = `Couldn't render the ${region}`;
		const message = this.state.error?.message || "No error details available.";
		if (this.props.variant === "inline") return this.renderStripFallback(title, message);
		return (
			<ErrorState
				title={title}
				detail={message}
				onRetry={this.handleReset}
				action={
					<>
						{this.renderCopyButton(false)}
						{this.props.reloadable && (
							<Button
								variant="outline"
								size="sm"
								onClick={this.handleReload}
								unavailable={this.state.reloading}
							>
								Reload app
							</Button>
						)}
					</>
				}
			/>
		);
	}

	/**
	 * The inline `ErrorState` drops `detail` and keeps its title and buttons on one non-wrapping
	 * row, so the message sits under it in a block of its own. The row wraps (a strip is 220px
	 * wide at its narrowest) and the message breaks and clamps rather than widening the strip.
	 */
	private renderStripFallback(title: string, message: string) {
		return (
			<div className="flex min-w-0 flex-col gap-1 p-3 text-center">
				<ErrorState
					variant="inline"
					title={title}
					onRetry={this.handleReset}
					action={this.renderCopyButton(true)}
					className="flex-wrap gap-x-2 gap-y-1 p-0 text-xs"
				/>
				<p className="m-0 line-clamp-4 break-words font-mono text-xs text-muted-foreground">
					{message}
				</p>
			</div>
		);
	}

	private renderWindowFallback() {
		const { copied } = this.state;
		return (
			<div className="flex items-center justify-center min-h-screen p-4 bg-background">
				<Card className="w-full max-w-lg">
					<CardHeader>
						<div className="flex items-center justify-between">
							<div className="flex items-center gap-3">
								<AlertCircle className="w-6 h-6 text-destructive-text" />
								<CardTitle as="h1">Couldn&apos;t render this view</CardTitle>
							</div>
							<span className="text-xs text-muted-foreground">v{APP_VERSION}</span>
						</div>
					</CardHeader>
					<CardContent className="space-y-4">
						<p className="text-sm text-muted-foreground">
							{this.state.error?.message || "No error details available."}
						</p>

						{this.state.error?.stack && (
							<details className="text-xs">
								<summary className="cursor-pointer text-muted-foreground mb-2">
									Error details{" "}
									{process.env.NODE_ENV === "development" && "(dev only)"}
								</summary>
								<pre className="p-3 bg-muted overflow-auto max-h-48 text-muted-foreground whitespace-pre-wrap break-words">
									{this.state.error.stack}
								</pre>
							</details>
						)}

						<div className="flex gap-2">
							<Button
								variant="outline"
								onClick={this.handleCopyError}
								className="flex-1"
								unavailable={copied}
							>
								{this.renderCopyLabel()}
							</Button>
						</div>

						<div className="flex gap-2">
							<Button variant="outline" onClick={this.handleReset} className="flex-1">
								<RefreshCw className="size-icon" />
								Try again
							</Button>
							<Button
								variant="default"
								onClick={this.handleReload}
								unavailable={this.state.reloading}
								className="flex-1"
							>
								<Home className="size-icon" />
								Reload app
							</Button>
						</div>

						<p className="text-xs text-muted-foreground text-center">
							If this issue persists, copy the error info and report it.
						</p>
					</CardContent>
				</Card>
			</div>
		);
	}

	render() {
		if (!this.state.hasError) return this.props.children;
		if (this.props.region) return this.renderPanelFallback(this.props.region);
		return this.renderWindowFallback();
	}
}
