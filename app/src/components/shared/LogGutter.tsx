/**
 * Copyright (c) 2026 Atharva Kusumbia
 *
 * This source code is licensed under the Apache 2.0 license found in the
 * LICENSE file in the "app" directory of this source tree.
 */

import { cn } from "@/lib/utils";

/**
 * The gutter's width, sized from the label and not from the spacing scale: the label is `text-micro`
 * (a rem size) and does not move with the density setting, while every `w-<n>` class is a multiple
 * of `--spacing`, which does. It is wide enough for "DEBUG", the longest label, in the widest
 * fallback face the app can land on, with room left inside the row's gap. A header that labels this
 * column takes the class from here, so the two cannot drift.
 */
export const LOG_GUTTER_WIDTH = "w-[2.5rem] shrink-0";

/**
 * The gutter beside a log line: a word naming the level (or an element message's kind),
 * right-aligned in a column reserved even when blank so the text stays aligned. A span, not an
 * icon: console output is unbounded, and a per-row SVG is the dominant render cost.
 */
export function LogGutter({ label, labelClassName }: { label: string; labelClassName: string }) {
	return (
		<span
			aria-hidden={label === "" ? true : undefined}
			className={cn(
				LOG_GUTTER_WIDTH,
				"select-none text-right text-micro uppercase leading-5 tracking-wide",
				labelClassName
			)}
		>
			{label}
		</span>
	);
}
