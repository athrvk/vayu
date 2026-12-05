/**
 * Copyright (c) 2026 Atharva Kusumbia
 *
 * This source code is licensed under the Apache 2.0 license found in the
 * LICENSE file in the "app" directory of this source tree.
 */

/**
 * The `TextInput` the `OAuth2Form` suites render it with. The form takes its
 * input from the host (`AuthFields` in the app), so a suite that mounts the form
 * on its own supplies one; secret fields get the masked input and its reveal
 * toggle, as they do in the app.
 */

import { Input, SecretInput } from "@/components/ui";
import type { OAuth2TextInput } from "./types";

export const PlainTextInput: OAuth2TextInput = ({
	id,
	describedBy,
	value,
	onChange,
	placeholder,
	type,
}) =>
	type === "password" ? (
		<SecretInput
			id={id}
			aria-describedby={describedBy}
			value={value}
			onChange={onChange}
			placeholder={placeholder}
		/>
	) : (
		<Input
			id={id}
			aria-describedby={describedBy}
			value={value}
			onChange={(e) => onChange(e.target.value)}
			placeholder={placeholder}
			type="text"
			className="font-mono text-sm"
		/>
	);
