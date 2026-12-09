/**
 * Copyright (c) 2026 Atharva Kusumbia
 *
 * This source code is licensed under the Apache 2.0 license found in the
 * LICENSE file in the "app" directory of this source tree.
 */

/**
 * What this run was asked to do: its mode, its target and its caps, read from the run's stored
 * `configSnapshot` (the sanitized copy of the body that started it), so it says what ran, not what
 * the request holds now.
 *
 * On a load run this restates part of the load-test pane's config strip, deliberately: a *design*
 * run has no config view anywhere, and a bar that changed shape between the two kinds of run tab
 * would be the worse answer. Names come from `loadTestModeLabel` / `formatConcurrency`, the strip's
 * helpers, so the two cannot word one run differently.
 *
 * A **collection run** states its work in a `scenario` block instead of a mode and a target, with
 * every load-test key above absent from its snapshot bar the stream caps: read the load way it shows
 * no rows and says "No configuration was recorded" of a run that recorded plenty. Its rows come from
 * that block, and the step list stays in `ScenarioRunView`: this is what was asked for, not what
 * happened.
 */

import { useRunQuery } from "@/queries";
import {
	CONCURRENCY_LABEL,
	loadTestModeLabel,
	formatConcurrency,
} from "@/constants/load-test-modes";
import { HTTP_VERSIONS, isHttpVersion } from "@/constants/request";
import { LOAD_TEST_DEFAULTS } from "@/constants/load-test";
import { formatNumber } from "@/lib/format-number";
import { formatStreamCaps } from "@/lib/stream-caps";
import { dataFileDisplayName } from "@/lib/run-data-file";
import { SectionEmpty, SectionLoading } from "./Section";
import { scenarioFromSnapshot, scenarioOfSnapshot } from "./run-scenario";
import type { Run } from "@/types";
import type { ContextBarSectionProps } from "./types";
import type { ReactNode } from "react";

function Row({ label, children }: { label: string; children: ReactNode }) {
	return (
		<div className="flex items-baseline justify-between gap-2">
			<span className="text-label text-muted-foreground shrink-0">{label}</span>
			<span className="text-xs font-mono text-foreground truncate">{children}</span>
		</div>
	);
}

/**
 * What bounded each stream (#4235), stamped beside every other key of the snapshot, so a collection
 * run's `scenario` block does not hide it. Absent on a run that did not stream and on one stored
 * before the engine stamped the resolved caps: the row is left out rather than guessed.
 */
function streamCapsRowOf(config: Run["configSnapshot"]): ReactNode {
	const caps = formatStreamCaps(config?.maxStreamDurationMs, config?.maxStreamEvents);
	if (caps.length === 0) return null;
	return (
		<Row key="stream-caps" label="Stream caps">
			{caps.join(" / ")}
		</Row>
	);
}

export function RunConfigSection({ tab }: ContextBarSectionProps) {
	const { data: run, isLoading } = useRunQuery(tab.entityId);

	if (isLoading && !run) return <SectionLoading />;
	if (!run) return <SectionEmpty>This run is no longer available</SectionEmpty>;

	const config = run.configSnapshot;
	const scenario = scenarioFromSnapshot(run);

	if (scenario) {
		const rows: ReactNode[] = [
			<Row key="mode" label="Mode">
				Collection run
			</Row>,
		];
		if (scenario.steps) {
			rows.push(
				<Row key="steps" label="Steps">
					{scenario.steps.length}
				</Row>
			);
		}
		if (scenario.iterations != null) {
			rows.push(
				<Row key="iterations" label="Iterations">
					{scenario.iterations}
				</Row>
			);
		}
		// Both values, not just the true one: whether the run descended into
		// nested collections is what decides which requests were in it, so "No" is as
		// much of an answer as "Yes" and a missing row would read as neither.
		if (scenario.recursive != null) {
			rows.push(
				<Row key="recursive" label="Nested collections">
					{scenario.recursive ? "Included" : "Excluded"}
				</Row>
			);
		}
		// The file's display name (#2051), never its path, and how it was read
		// (#2540); absent for a run that bound none and for one recorded before
		// the field.
		if (scenario.dataFileName) {
			rows.push(
				<Row key="data-file" label="Data file">
					{dataFileDisplayName(scenario.dataFileName, scenario.dataFileCastNumbers)}
				</Row>
			);
		}
		const streamCapsRow = streamCapsRowOf(config);
		if (streamCapsRow) rows.push(streamCapsRow);
		return <div className="space-y-1">{rows}</div>;
	}

	// A design run's snapshot carries no `mode` key - there is no strategy to
	// record for one send. Naming it here rather than leaving the row out keeps
	// the section from reading as "nothing was recorded" on every design run.
	// A scenario *load* run is `type: "load"` with the manifest in its snapshot;
	// its `iterations` count passes over the sequence.
	const mode =
		run.type === "design"
			? "Single send"
			: loadTestModeLabel(
					config?.mode,
					scenarioOfSnapshot(config) ? "collection" : undefined
				);
	const protocol = isHttpVersion(config?.httpVersion)
		? HTTP_VERSIONS.find((v) => v.value === config.httpVersion)?.label
		: undefined;

	const rows: ReactNode[] = [];
	if (mode)
		rows.push(
			<Row key="mode" label="Mode">
				{mode}
			</Row>
		);
	if (config?.duration)
		rows.push(
			<Row key="duration" label="Duration">
				{config.duration}
			</Row>
		);
	if (config?.targetRps != null && config.targetRps > 0) {
		rows.push(
			<Row key="rps" label="Target RPS">
				{config.targetRps}
			</Row>
		);
	}
	if (config?.concurrency != null && config.concurrency > 0) {
		rows.push(
			<Row key="concurrency" label={CONCURRENCY_LABEL}>
				{config.concurrency}
			</Row>
		);
	}
	if (config?.iterations != null && config.iterations > 0) {
		rows.push(
			<Row key="iterations" label="Iterations">
				{config.iterations}
			</Row>
		);
	}
	if (config?.rampUpDuration) {
		rows.push(
			<Row key="ramp" label="Ramp">
				{config.rampUpDuration}
			</Row>
		);
	}
	if (config?.startConcurrency != null && config.startConcurrency > 0) {
		rows.push(
			<Row key="start" label="Starting at">
				{formatConcurrency(config.startConcurrency)}
			</Row>
		);
	}
	// Shown only when on: off is what an absent key means, and every run before
	// the option read as off (#3782). The cap is the engine's default when the
	// run named none.
	if (config?.retryAfterBackoff === true) {
		rows.push(
			<Row key="retry-after" label="Retry-After">
				{`Up to ${formatNumber(config.retryAfterMaxMs ?? LOAD_TEST_DEFAULTS.RETRY_AFTER_MAX_MS)} ms`}
			</Row>
		);
	}
	const streamCapsRow = streamCapsRowOf(config);
	if (streamCapsRow) rows.push(streamCapsRow);
	// The protocol the run *asked for*. The negotiated one is per exchange and
	// has no single value across a load run - see `LoadTestDetail`.
	if (protocol)
		rows.push(
			<Row key="protocol" label="Protocol">
				{protocol}
			</Row>
		);

	if (rows.length === 0) {
		return <SectionEmpty>No configuration was recorded for this run</SectionEmpty>;
	}

	return <div className="space-y-1">{rows}</div>;
}
