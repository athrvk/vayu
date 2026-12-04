/**
 * Copyright (c) 2026 Atharva Kusumbia
 *
 * This source code is licensed under the Apache 2.0 license found in the
 * LICENSE file in the "app" directory of this source tree.
 */

// The hooks that are not queries; server data is read through `@/queries`.
export { useEngine } from "./useEngine";
export { useSaveManager } from "./useSaveManager";
export { useEntityDraft } from "./useEntityDraft";
export { useDraftSaveContext } from "./useDraftSaveContext";
export { useVariableResolver } from "./useVariableResolver";
export { useVariableWriter } from "./useVariableWriter";
export { useActiveEnvironmentGuard } from "./useActiveEnvironmentGuard";
export { useVariableCompletionProvider } from "./useVariableCompletionProvider";
export { useDataContract } from "./useDataContract";
export { useDeclaredDataFile, type DeclaredDataFileState } from "./useDeclaredDataFile";
export { useDataContractWriter, type DataContractWriter } from "./useDataContractWriter";
export {
	useColumnAudit,
	type ColumnAuditRequest,
	type ColumnAuditResult,
	type ColumnAuditSubject,
} from "./useColumnAudit";
export { useElectronTheme } from "./useElectronTheme";
export { useOverflowTitle } from "./useOverflowTitle";
export { usePrefersReducedMotion } from "./usePrefersReducedMotion";
export { useCopy } from "./useCopy";
export { useAnnouncement, type Announcement } from "./useAnnouncement";
export { useInlineRename, type UseInlineRenameOptions, type InlineRename } from "./useInlineRename";
