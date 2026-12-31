export type PackageWriting = {
  readonly utilities: string;
  readonly insteadOfAncestorHas: string;
  readonly insteadOfHasAttribute: string;
  readonly wrapperFolder?: string;
  readonly controlGuide: string;
  readonly insteadOfJsxTitle: string;
  readonly insteadOfDomTitle: string;
  readonly insteadOfRawInset: string;
};

const skin = (prefix: "zt" | "zpr") => ({
  utilities: `${prefix}: utilities`,
  insteadOfAncestorHas: `Name the ancestor in an arbitrary variant, ${prefix}:[:where(.${prefix}-owner):has(…)_&]:…, or read a state the owner sets, such as group-data-*:`,
  insteadOfHasAttribute: `read it with ${prefix}:data-*:`,
});

const coveredBottom = (inCode: string) =>
  `Use --zotlit-covered-bottom for an element over a pane, --zotlit-view-padding-bottom for the end of a scroll box, --zotlit-window-covered-bottom for an element placed against the window, and ${inCode} in code`;

const pluginWriting: PackageWriting = {
  ...skin("zt"),
  wrapperFolder: "packages/obsidian-kit/src/components/obsidian/",
  controlGuide: "see the obsidian-css skill",
  insteadOfJsxTitle:
    "Spread tooltipAttrs(text) from @zotlit/obsidian-kit/utils.ts",
  insteadOfDomTitle: "Call setTooltip(el, text) from obsidian",
  insteadOfRawInset: `${coveredBottom("keyboardHeight(doc)")} (see the obsidian-css skill)`,
};

export const readerWriting: PackageWriting = {
  ...skin("zpr"),
  wrapperFolder: "packages/pdf-reader/src/core/chrome/native/",
  controlGuide: '"Choose a control" in packages/pdf-reader/DESIGN.md',
  insteadOfJsxTitle: "Write aria-label",
  insteadOfDomTitle: "Set aria-label",
  insteadOfRawInset: `${coveredBottom("ReaderHost.lowerEdge (src/core/host.ts)")} ("Touch on a phone" in packages/pdf-reader/DESIGN.md)`,
};

const headlessTooltip =
  "Take aria-label from the props of the part, and leave the tooltip to the skin of the plugin,";

export const headlessWriting: PackageWriting = {
  utilities: "the className from the props of the part",
  insteadOfAncestorHas:
    "Show the state as a data-* attribute, which the skin reads",
  insteadOfHasAttribute: "let the skin read it",
  controlGuide: "see packages/ui/AGENTS.md",
  insteadOfJsxTitle: headlessTooltip,
  insteadOfDomTitle: headlessTooltip,
  insteadOfRawInset:
    "Leave the room at the lower edge to the skin of the plugin, and take a height that the code needs from the props of the part (see packages/ui/AGENTS.md)",
};

export function writingOf(config: {
  readonly settings?: object;
}): PackageWriting {
  const { zotlit } = (config.settings ?? {}) as { zotlit?: PackageWriting };
  return zotlit ?? pluginWriting;
}
