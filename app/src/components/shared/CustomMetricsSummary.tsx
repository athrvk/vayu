/**
 * Copyright (c) 2026 Atharva Kusumbia
 *
 * This source code is licensed under the Apache 2.0 license found in the
 * LICENSE file in the "app" directory of this source tree.
 */

/**
 * A run's custom trends, counters and rates: what a `metric.record` element or `pm.metrics.trend` /
 * `.counter` / `.rate` call tracked, under the script's name (#1500). Unlike
 * {@link ThresholdVerdict} nothing is judged: just what the run measured. Silent when the run
 * recorded none (an absent card, not an empty one, for runs that never called `pm.metrics` and
 * reports from engines predating it). Hosted by the load detail's Overview, which is also the
 * dashboard's view of a finished run (#2220), and by a collection run's tab (`ScenarioRunView`),
 * where no step card carries the figure: a `metric.record` step reports `ok` and no value.
 */

import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui";
import { formatWholeOrTwoDecimals } from "@/lib/format-number";
import { pluralize } from "@/modules/dashboard/utils/format";
import type { RunReport } from "@/types/domain";

export interface CustomMetricsSummaryProps {
	customMetrics: RunReport["customMetrics"];
	className?: string;
}

export function CustomMetricsSummary({ customMetrics, className }: CustomMetricsSummaryProps) {
	const entries = customMetrics
		? Object.entries(customMetrics).sort(([a], [b]) => a.localeCompare(b))
		: [];
	if (entries.length === 0) return null;

	return (
		<Card className={className}>
			<CardHeader>
				<CardTitle>Custom metrics</CardTitle>
			</CardHeader>
			<CardContent>
				<ul className="space-y-1.5">
					{entries.map(([name, metric]) => {
						let detail: string;
						let value: string;

						switch (metric.type) {
							case "trend":
								detail = `${metric.count} ${pluralize(metric.count, "sample")}`;
								value = [
									`p50 ${formatWholeOrTwoDecimals(metric.p50 ?? 0)}`,
									`p95 ${formatWholeOrTwoDecimals(metric.p95 ?? 0)}`,
									`p99 ${formatWholeOrTwoDecimals(metric.p99 ?? 0)}`,
								].join(" / ");
								break;
							case "rate":
								detail = `${metric.count} recorded`;
								value = `${formatWholeOrTwoDecimals(metric.value ?? 0)}%`;
								break;
							case "counter":
							default:
								detail = `${metric.count} recorded`;
								value = formatWholeOrTwoDecimals(metric.value ?? 0);
								break;
						}

						return (
							<li
								key={name}
								className="flex items-baseline justify-between gap-3 text-sm"
							>
								<span className="text-muted-foreground">
									<span className="font-mono">{name}</span>
									<span className="ml-1.5 text-xs">({detail})</span>
								</span>
								<span className="font-mono font-medium">{value}</span>
							</li>
						);
					})}
				</ul>
			</CardContent>
		</Card>
	);
}
