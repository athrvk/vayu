/**
 * Copyright (c) 2026 Atharva Kusumbia
 *
 * This source code is licensed under the Apache 2.0 license found in the
 * LICENSE file in the "app" directory of this source tree.
 */

import { Card, CardContent, CardHeader, CardTitle, InfoChip } from "@/components/ui";
import type { RunReport } from "@/types";
import { TOOLTIPS } from "../tooltips";
import { StreamMetrics } from "./StreamMetrics";

/**
 * The "Stream events" card around {@link StreamMetrics}, shared by the two views of a finished run
 * that can have streamed: the load detail's Performance tab and a collection run's tab
 * (`ScenarioRunView`). One component, so a fix to the card reaches both hosts.
 *
 * Streaming runs only. Its first-event row is not the First byte row of the latency cards, which
 * ends at the response headers; absent for every run that did not stream, as the engine omits the
 * section rather than write zeros. The card gates itself on `report.stream`, so a host mounts it
 * unconditionally.
 */
export function StreamEventsCard({ report }: { report: RunReport | null | undefined }) {
	if (!report?.stream) {
		return null;
	}

	return (
		<Card className="enter-fade">
			<CardHeader>
				<CardTitle>
					Stream events
					<InfoChip tip={TOOLTIPS.streamEvents} />
				</CardTitle>
			</CardHeader>
			<CardContent>
				<StreamMetrics report={report} />
			</CardContent>
		</Card>
	);
}
