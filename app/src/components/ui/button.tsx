/**
 * Copyright (c) 2026 Atharva Kusumbia
 *
 * This source code is licensed under the Apache 2.0 license found in the
 * LICENSE file in the "app" directory of this source tree.
 */

import * as React from "react";
import { Slot } from "@radix-ui/react-slot";
import { type VariantProps } from "class-variance-authority";

import { cn } from "@/lib/utils";
import { buttonVariants } from "./button-variants";

export interface ButtonProps
	extends React.ComponentProps<"button">, VariantProps<typeof buttonVariants> {
	asChild?: boolean;
	/**
	 * Present but not actionable right now: the work its own press started is running, or there
	 * is nothing left for it to do. Renders `aria-disabled="true"` and no `disabled` attribute,
	 * because a control that sets `disabled` on itself while it holds focus throws focus to
	 * `<body>` and does not get it back (#4226). Use plain `disabled` for a control gated by
	 * something else, which nobody is focused on when it changes.
	 *
	 * Click is swallowed here, which also covers Enter and Space (a native button turns both into
	 * a click). With `asChild`, a handler on the child itself still runs: Slot calls the child's
	 * handler before this one.
	 */
	unavailable?: boolean;
}

function swallowClick(event: React.MouseEvent<HTMLElement>) {
	// A disabled button never dispatches a click, so neither it nor an ancestor hears one.
	event.preventDefault();
	event.stopPropagation();
}

function Button({
	className,
	variant,
	size,
	asChild = false,
	unavailable = false,
	...props
}: ButtonProps) {
	const Comp = asChild ? Slot : "button";
	return (
		<Comp
			data-slot="button"
			className={cn(buttonVariants({ variant, size, className }))}
			{...props}
			{...(unavailable && { "aria-disabled": true, onClick: swallowClick })}
		/>
	);
}

export { Button };
