import type {
  WorkbenchDocumentKind,
  WorkbenchProblem,
} from "#core/document/controller.ts";

import * as m from "@zotlit/plugin-messages/messages.ts";

export type WorkbenchTab =
  | "note"
  | "annotation"
  | "properties"
  | "name"
  | "profile"
  | "match"
  | "citation"
  | "partial";

export const TABS: readonly WorkbenchTab[] = [
  "note",
  "properties",
  "annotation",
  "name",
  "match",
  "profile",
];

const PROFILE_FIELDS: readonly string[] = [
  "name",
  "description",
  "version",
  "author",
  "sampleItemType",
  "language",
];

export const isProfileProblem = (
  problem: Pick<WorkbenchProblem, "slice" | "params">,
): boolean =>
  problem.slice === "details" &&
  PROFILE_FIELDS.includes(problem.params?.field ?? "");

const KIND_TABS: Record<WorkbenchDocumentKind, readonly WorkbenchTab[]> = {
  profile: TABS,
  citation: ["citation"],
  partial: ["partial"],
};

export function tabsFor(kind: WorkbenchDocumentKind): readonly WorkbenchTab[] {
  return KIND_TABS[kind];
}

export function enabledTabs(
  tabs: readonly WorkbenchTab[],
  defaultProfile: boolean,
): readonly WorkbenchTab[] {
  return defaultProfile ? tabs.filter((tab) => tab !== "match") : tabs;
}

export function tabDisabled(
  tab: WorkbenchTab,
  options: { readonly editor: boolean; readonly defaultProfile: boolean },
): boolean {
  return !options.editor || (options.defaultProfile && tab === "match");
}

const TAB_LABEL: Record<WorkbenchTab, () => string> = {
  note: m.workbench_tab_note,
  annotation: m.workbench_tab_annotation,
  properties: m.workbench_tab_properties,
  match: m.workbench_tab_match,
  name: m.workbench_tab_name_and_folder,
  profile: m.workbench_tab_profile,
  citation: m.workbench_tab_citation,
  partial: m.workbench_tab_partial,
};

const TAB_LEDE: Record<WorkbenchTab, () => string> = {
  note: m.workbench_note_lede,
  annotation: m.workbench_annotation_lede,
  properties: m.workbench_properties_lede,
  match: m.workbench_match_conditions_desc,
  name: m.workbench_name_lede,
  profile: m.workbench_profile_lede,
  citation: m.workbench_citation_lede,
  partial: m.workbench_partial_lede,
};

const TAB_DOCS: Record<
  WorkbenchTab,
  { readonly label: () => string; readonly path: string }
> = {
  note: {
    label: m.workbench_docs_note,
    path: "/docs/reference/templates/syntax",
  },
  annotation: {
    label: m.workbench_docs_annotation,
    path: "/docs/how-to/customize-template",
  },
  properties: {
    label: m.workbench_docs_properties,
    path: "/docs/how-to/configure-frontmatter-properties",
  },
  match: {
    label: m.workbench_docs_match,
    path: "/docs/how-to/use-different-templates",
  },
  name: {
    label: m.workbench_docs_name,
    path: "/docs/how-to/customize-a-template",
  },
  profile: {
    label: m.workbench_docs_profile,
    path: "/docs/reference/templates/how-templates-work#profiles",
  },
  citation: {
    label: m.workbench_docs_citation,
    path: "/docs/how-to/customize-a-template#citation-text",
  },
  partial: {
    label: m.workbench_docs_partial,
    path: "/docs/how-to/customize-a-template#share-a-partial",
  },
};

export function tabDocs(tab: WorkbenchTab): { label: string; path: string } {
  const { label, path } = TAB_DOCS[tab];
  return { label: label(), path };
}

export function tabLabel(tab: WorkbenchTab): string {
  return TAB_LABEL[tab]();
}

export function tabLede(tab: WorkbenchTab): string {
  return TAB_LEDE[tab]();
}
