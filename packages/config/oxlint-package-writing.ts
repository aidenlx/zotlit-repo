export type PackageWriting = {
  readonly utilities: string;
  readonly insteadOfAncestorHas: string;
  readonly insteadOfHasAttribute: string;
  readonly wrapperFolder?: string;
  readonly controlGuide: string;
  readonly insteadOfJsxTitle: string;
  readonly insteadOfDomTitle: string;
  readonly insteadOfRawInset: string;
  readonly insteadOfHtmlPopover: string;
  readonly insteadOfRegistryMake: string;
  readonly insteadOfAppStylesheet: string;
  readonly insteadOfLowerCase: string;
};

export type HostWriting = PackageWriting & {
  readonly insteadOfLocalStorage: string;
  readonly insteadOfMenuAtPointer: string;
  readonly insteadOfNoticeMock: string;
};

export const ancestorVariant = (prefix: string): string =>
  `${prefix}:[:where(.${prefix}-owner):has(…)_&]:…`;

const skin = (prefix: "zt" | "zpr") => ({
  utilities: `${prefix}: utilities`,
  insteadOfAncestorHas: `Name the ancestor in an arbitrary variant, ${ancestorVariant(prefix)}, or read a state the owner sets, such as group-data-*:`,
  insteadOfHasAttribute: `read it with ${prefix}:data-*:`,
});

const coveredBottom = (inCode: string) =>
  `Use --zotlit-covered-bottom for an element over a pane, --zotlit-view-padding-bottom for the end of a scroll box, --zotlit-window-covered-bottom for an element placed against the window, and ${inCode} in code`;

const pluginWriting: HostWriting = {
  ...skin("zt"),
  wrapperFolder: "packages/obsidian-kit/src/components/obsidian/",
  controlGuide: "see the obsidian-css skill",
  insteadOfJsxTitle:
    "Spread tooltipAttrs(text) from @zotlit/obsidian-kit/utils.ts",
  insteadOfDomTitle: "Call setTooltip(el, text) from obsidian",
  insteadOfRawInset: `${coveredBottom("keyboardHeight(doc)")} (see the obsidian-css skill)`,
  insteadOfHtmlPopover:
    "Use the Obsidian Menu or PinnedPopover from @zotlit/obsidian-kit, which stay on the body at the menu layer",
  insteadOfRegistryMake:
    "Make the registry with `makeViewRegistry` (@zotlit/obsidian-kit/view-atoms.ts) for a view, or `makeAtomRegistry` (@zotlit/plugin-kernel/atom-registry.ts) for a registry with no services. Both schedule with `scheduleBrowserTask`, so Effect does not pick `setImmediate` and starve the renderer, and both give a zero idle TTL a 1 ms timeout resolution, so no node timeout is `NaN`",
  insteadOfAppStylesheet:
    "reference the theme of @zotlit/obsidian-kit/theme.css, and let the host name its sources",
  insteadOfLowerCase:
    "Fold both sides of the match with searchFold from @zotlit/shared/search-fold, fold the query once, and mark a highlight with searchRanges. In an Obsidian suggester or modal, match with prepareSimpleSearch or prepareFuzzySearch from obsidian, with no lower case before it",
  insteadOfLocalStorage:
    "Use DeviceStorage from @zotlit/obsidian-kit/obsidian-device-storage.ts in a service, or `App#saveLocalStorage` / `App#loadLocalStorage`; they keep the data of each vault apart, and the window's localStorage is shared by all vaults. For data that all vaults share, use allVaultsStorage of the same module with a key prefix",
  insteadOfMenuAtPointer:
    "Anchor a menu that a click or a key opens under its control with showMenuAtButton, or with showMenuFromGesture when a right-click opens the same menu (@zotlit/obsidian-kit/menu.ts)",
  insteadOfNoticeMock:
    "Move the module behind the Notifier and observe its notices with testNotifier() from @zotlit/obsidian-kit/__fixtures__/notifier.ts",
};

export const readerWriting: HostWriting = {
  ...skin("zpr"),
  wrapperFolder: "packages/pdf-reader/src/core/chrome/native/",
  controlGuide: '"Choose a control" in packages/pdf-reader/DESIGN.md',
  insteadOfJsxTitle: "Write aria-label",
  insteadOfDomTitle: "Set aria-label",
  insteadOfRawInset: `${coveredBottom("ReaderHost.lowerEdge (src/core/host.ts)")} ("Touch on a phone" in packages/pdf-reader/DESIGN.md)`,
  insteadOfHtmlPopover:
    "Open a menu with ReaderHost.menu, a pop-over with ReaderHost.popover or a sheet with ReaderHost.sheet (src/core/host.ts), which stay on the body at the menu layer",
  insteadOfRegistryMake:
    "Use the one registry of the reader, `registry` of makeReaderAtoms (src/core/state/atoms.ts). It schedules with `scheduleBrowserTask`, so Effect does not pick `setImmediate` and starve the renderer",
  insteadOfAppStylesheet:
    "take the variables of the reader's own stylesheets (src/core/styles/), and let the host name its sources",
  insteadOfLowerCase:
    "Search the text of the PDF with FindSession (src/core/find/), and let the plugin or the extension that gives another text match it, with both sides folded",
  insteadOfLocalStorage:
    "Use ReaderHost.storage (src/core/host.ts), or `App#saveLocalStorage` / `App#loadLocalStorage` in src/obsidian/; they keep the data of each vault apart, and the window's localStorage is shared by all vaults",
  insteadOfMenuAtPointer:
    "Anchor a menu that a click or a key opens under its control: give the control, not the event, to ReaderHost.menu (src/core/host.ts)",
  insteadOfNoticeMock:
    "Observe what the reader gives to `report` of its host, which testHost (test/host.ts) records",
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
  insteadOfHtmlPopover:
    "Tell the open state through the props of the part, and let the plugin open its menu or pop-over, which stays on the body at the menu layer",
  insteadOfRegistryMake:
    "Take the value and its change handler from the props of the part, and leave the registry to the plugin",
  insteadOfAppStylesheet: "leave the stylesheet to the skin of the plugin",
  insteadOfLowerCase:
    "Take the matching rows, or a function that matches, from the props of the part: the plugin folds both sides",
};

export function writingOf(config: {
  readonly settings?: object;
}): PackageWriting {
  const { zotlit } = (config.settings ?? {}) as { zotlit?: PackageWriting };
  return zotlit ?? pluginWriting;
}

export const hostWritingOf = writingOf as (
  config: Parameters<typeof writingOf>[0],
) => HostWriting;
