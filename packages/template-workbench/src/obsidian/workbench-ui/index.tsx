import "./workbench.css";

export { MatchEditor, MatchPane } from "./match.tsx";
export type { MatchLook } from "./match.look.ts";
export { MatchExpressionInput } from "./match.expression.tsx";
export { filterVocabulary } from "./match.fields.tsx";
export type { FilterDraft, FilterValues } from "./match.fields.tsx";
export { isDatasetFieldKind } from "#core/filter-fields/fields.ts";
export { annotationPath } from "#core/filter-fields/one-annotation.ts";
export type { FilterField } from "#core/filter-fields/fields.ts";
export type { MatchFilter } from "./match.tsx";

export { createWorkbenchEditor, WorkbenchEditorProvider } from "./editor.tsx";
export type { WorkbenchEditorInstance } from "./editor.tsx";
export {
  applyDocumentKindDefaults,
  chooseAnnotation,
  chooseCitation,
  chooseItem,
  choosePartialProfile,
  INITIAL_CHOICES,
  INITIAL_VIEW,
  patchAt,
  pressFieldsAction,
  setAdvanced,
  setPreview,
  setRoot,
  setTab,
} from "./model.ts";
export type {
  TemplateRoot,
  WorkbenchChoices,
  WorkbenchItemChoice,
  WorkbenchItemData,
  WorkbenchItemDataInput,
  WorkbenchModel,
  WorkbenchPreviewSettings,
  WorkbenchViewState,
} from "./model.ts";
export {
  savedPanelWidth,
  clampPreviewHeight,
  INITIAL_PANELS,
  setPanelWidth,
  setPreviewHeight,
  showPreview,
} from "./panel-layout.ts";
export type {
  FieldsDock,
  ViewSize,
  WorkbenchPanel,
  WorkbenchPanels,
} from "./panel-layout.ts";
export { HELP_PAGES } from "./help-pages.ts";
export { ItemRow } from "./item-row.tsx";
export { SidePanels } from "./panels.tsx";
export { fieldsActionAttributes } from "./fields-panel.tsx";
export {
  NO_MATCH_DATA,
  WorkbenchClipboardError,
  WorkbenchHostError,
  WorkbenchHostProvider,
} from "./host.tsx";
export type { WorkbenchRunner } from "#core/language/host-effects.ts";
export type {
  WorkbenchFieldsAction,
  WorkbenchFieldDetailsProps,
  WorkbenchFieldsPopoverProps,
  WorkbenchHost,
  WorkbenchInsertTarget,
  WorkbenchInputSuggestionsRequest,
  WorkbenchLibrary,
  WorkbenchMatchResult,
} from "./host.tsx";
export type { WorkbenchSuggesterOption } from "./suggester.ts";
export {
  diagnosticText,
  renderDiagnosis,
  workbenchDiagnoses,
} from "./problems.ts";
export { ProblemsFooter, useWorkbenchProblems } from "./problems-footer.tsx";
export {
  citationExampleLabel,
  citationVariantLabel,
} from "./citation-preview.ts";
export { partialContextLabel } from "./partial-preview.ts";
export { TabBar, TabPanel } from "./tab-bar.tsx";
export { TABS, tabsFor } from "./tabs.ts";
export { insertionTarget, repairCommands } from "./repair-commands.ts";

export { NotePane } from "./note-pane.tsx";
export { usePartialBoxes } from "./partial-boxes.tsx";
export type { PartialPlaceholderHost } from "./partial-boxes.tsx";
export { SliceEditor } from "./slice-editor.tsx";
export type { WorkbenchMarkdownProps } from "./host.tsx";

export {
  PreviewFilenameLabel,
  previewFilename,
  shownRender,
  ResultBody,
} from "./result-column.tsx";
export type { ResultMode } from "./result-column.tsx";
export { PropertyList } from "./property-list.tsx";

export { NameFolderPane, BUILT_IN_BINDING_DEFAULTS } from "./name-folder.tsx";
export type { NameFolderPaneProps } from "./name-folder.tsx";
export { entryDiagnostics, PropertiesPane } from "./properties-tab.tsx";
export {
  AnnotationPane,
  AnnotationSampleBar,
  annotationOption,
} from "./annotation.tsx";
export type { AnnotationChoice } from "./annotation.tsx";
export { annotationSamples } from "./annotation-samples.ts";

export type {
  FieldInsertionContext,
  FieldInsertOptions,
} from "./field-insertion.ts";
export { explorerSectionIds, visibleSectionIds } from "./explorer-sections.ts";
export { DataExplorer } from "./data-explorer.tsx";
export type {
  DataExplorerProps,
  ExplorerPresentation,
} from "./data-explorer.tsx";

export { WorkbenchDiagnosticsProvider } from "./source-diagnostics.tsx";
