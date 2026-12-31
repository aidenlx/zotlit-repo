import { sep } from "node:path";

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
  readonly insteadOfImportant: string;
  readonly insteadOfLowerCase: string;
  readonly insteadOfHostRead: string;
  readonly insteadOfSleep: string;
  readonly insteadOfServiceCast: string;
  readonly insteadOfHookString: string;
  readonly completionSignal: string;
  readonly errnoTest: string;
  readonly insteadOfGroup: string;
  readonly insteadOfDynamicPattern: string;
  readonly insteadOfCannotFail: string;
  readonly insteadOfArkregex: string;
  readonly typedFake: string;
};

export type HostWriting = PackageWriting & {
  readonly insteadOfLocalStorage: string;
  readonly insteadOfApp: string;
  readonly insteadOfNavigator: string;
  readonly insteadOfStaticStyle: string;
  readonly insteadOfNoticeMock: string;
  readonly insteadOfConfigFolder: string;
  readonly insteadOfDetectedLanguage: string;
  readonly languageEdit?: string;
  readonly insteadOfTextInputSuggest: string;
  readonly insteadOfFetch: string;
  readonly insteadOfLocalLogger: string;
};

export const ancestorVariant = (prefix: string): string =>
  `${prefix}:[:where(.${prefix}-owner):has(…)_&]:…`;

export const outrankWithClass = (prefix: string): string =>
  `outrank the other rule with a ${prefix}- class on ZotLit's own element`;

const skin = (prefix: "zt" | "zpr") => ({
  utilities: `${prefix}: utilities`,
  insteadOfAncestorHas: `Name the ancestor in an arbitrary variant, ${ancestorVariant(prefix)}, or read a state the owner sets, such as group-data-*:`,
  insteadOfHasAttribute: `read it with ${prefix}:data-*:`,
  insteadOfImportant: outrankWithClass(prefix),
});

const patterns = {
  insteadOfGroup:
    "build the pattern with regex(...) from @zotlit/config/regex, which types the group",
  insteadOfDynamicPattern:
    "Build the pattern with regex(...) from @zotlit/config/regex, and put a const fragment or RegExp.escape(text) in each hole of its template. Only a pattern that is dynamic on purpose (one that a user wrote, or constant data that must stay unescaped) goes through dynamicRegExp(reason, source, flags), with its reason",
  insteadOfArkregex:
    "Import regex from @zotlit/config/regex: it wraps arkregex and accepts only a const fragment or RegExp.escape(text) in each hole of a pattern",
};

const coveredBottom = (inCode: string) =>
  `Use --zotlit-covered-bottom for an element over a pane, --zotlit-view-padding-bottom for the end of a scroll box, --zotlit-window-covered-bottom for an element placed against the window, and ${inCode} in code`;

const hostFreeWriting: PackageWriting = {
  ...patterns,
  utilities: "the utility classes of the package",
  insteadOfAncestorHas:
    "Show the state as a data-* attribute of the element, and style that",
  insteadOfHasAttribute: "style that attribute",
  controlGuide: "see the AGENTS.md of the package",
  insteadOfJsxTitle: "Write aria-label",
  insteadOfDomTitle: "Set aria-label",
  insteadOfRawInset:
    "Leave the room at the lower edge to the host, and take a height that the code needs as a parameter",
  insteadOfHtmlPopover: "Let the host open the menu or the pop-over",
  insteadOfRegistryMake:
    "Take the registry, or the value that it holds, from the host as a parameter",
  insteadOfAppStylesheet:
    "name only the files of the package, and let the host name its sources",
  insteadOfImportant:
    "outrank the other rule with a class on the element of the package",
  insteadOfLowerCase:
    "Fold both sides of the match with searchFold from @zotlit/shared/search-fold, fold the query once, and mark a highlight with searchRanges",
  insteadOfHostRead:
    "Take what differs between the hosts as a parameter, or as a Context.Service that each host supplies",
  insteadOfSleep:
    "Wait with Effect.sleep in Effect code, or with delay from @zotlit/shared/async in other code",
  insteadOfServiceCast:
    "Build the fake with Tag.of({ … }) or Layer.mock(Tag, { … })",
  insteadOfHookString: "When it has none of these, give it a data attribute",
  completionSignal: "a model, a store or a service",
  errnoTest: 'its `code` ("ENOENT")',
  insteadOfCannotFail: "cannotFail(reason) from @zotlit/shared/cannot-fail",
  typedFake: "`{ … } satisfies Partial<T> as T`",
};

export const pluginWriting: HostWriting = {
  ...skin("zt"),
  ...patterns,
  errnoTest: 'isErrno(error, "ENOENT") from @zotlit/plugin-kernel/errno.ts',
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
  insteadOfHostRead:
    "If the hosts can do different things, make it a Context.Service in the `requires` of the service group that reads it, with a Layer in `src/desktop/` and one in `src/mobile/`; copy packages/host-files. If only the layout differs, use `.is-phone` in CSS, useIsPhone() in a component, or Platform.hasPhysicalKeyboard",
  insteadOfLocalStorage:
    "Use DeviceStorage from @zotlit/obsidian-kit/obsidian-device-storage.ts in a service, or `App#saveLocalStorage` / `App#loadLocalStorage`; they keep the data of each vault apart, and the window's localStorage is shared by all vaults. For data that all vaults share, use allVaultsStorage of the same module with a key prefix",
  insteadOfApp: "Instead use the reference provided by your plugin instance",
  insteadOfNavigator: "Use the Platform API instead",
  insteadOfStaticStyle: "Use the `setCssProps` function",
  insteadOfNoticeMock:
    "Move the module behind the Notifier and observe its notices with testNotifier() from @zotlit/obsidian-kit/__fixtures__/notifier.ts",
  insteadOfConfigFolder: "Use `Vault#configDir` to get the current value",
  insteadOfDetectedLanguage: "Use Obsidian's 'getLanguage()'",
  languageEdit:
    'Replace with `getLanguage()` from "obsidian", which returns "en" rather than null when no language is set',
  insteadOfTextInputSuggest:
    "Please use the built-in `AbstractInputSuggest` API instead",
  insteadOfSleep:
    "Use delay from @zotlit/shared/async for a timed wait, or yieldToMain from @zotlit/plugin-kernel/yield-to-main.ts for a macrotask yield without timer clamping",
  insteadOfServiceCast:
    'Build the fake with stubService<Tag["Service"]>("Tag", { … }) from @zotlit/plugin-kernel/__fixtures__/service-stub.ts: it checks each member and names a missing one when read. A package below @zotlit/plugin-kernel builds it with Tag.of({ … }) or Layer.mock(Tag, { … })',
  insteadOfHookString:
    "Read a documented theme hook from themeHook (@zotlit/plugin-kernel/theme-hooks.ts) in place of its string",
  completionSignal: "a model, a store or a service",
  insteadOfCannotFail: "cannotFail(reason) from @zotlit/shared/cannot-fail",
  insteadOfFetch:
    "For ZotLit Cloud, use `layerCloudHttpClient` from `@zotlit/device-grant/transport.ts`. It uses fetch with CORS. For other Obsidian requests, take `HttpClient` from the Layer graph, which each platform provides. In a Worker, use `layerPortHttpClient` from `@zotlit/plugin-kernel/worker/http-port.ts`. It sends them through the window",
  insteadOfLocalLogger:
    "Capture plugin logs with captureLogRecords, forwardLogRecords or capturedLogQueue from @zotlit/plugin-kernel/__fixtures__/log-capture.ts",
  typedFake:
    "stubService<T>(name, { … }) from @zotlit/plugin-kernel/__fixtures__/service-stub.ts",
};

export const readerWriting: HostWriting = {
  ...skin("zpr"),
  wrapperFolder: "packages/pdf-reader/src/core/chrome/native/",
  ...patterns,
  errnoTest: 'its `code` ("ENOENT")',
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
  insteadOfHostRead:
    "If the hosts can do different things, add a member to ReaderHost (src/core/host.ts). If only the layout differs, read ReaderHost.platform",
  insteadOfLocalStorage:
    "Use ReaderHost.storage (src/core/host.ts), which keeps the data of each vault apart; the window's localStorage is shared by all vaults",
  insteadOfApp: "Reach the host through ReaderHost (src/core/host.ts)",
  insteadOfNavigator: "Read ReaderHost.platform (src/core/host.ts) instead",
  insteadOfStaticStyle: "Set a custom property with `style.setProperty`",
  insteadOfNoticeMock:
    "Observe what the reader gives to `report` of its host, which testHost (test/host.ts) records",
  insteadOfConfigFolder:
    "Ask the host for the current value: add a member to ReaderHost (src/core/host.ts)",
  insteadOfDetectedLanguage:
    "Take a text from ReaderHost.t and a date from ReaderHost.dateTime, which follow the language of the host, and for the language itself add a member to ReaderHost (src/core/host.ts),",
  insteadOfTextInputSuggest:
    "Show the list with ReaderHost.popover (src/core/host.ts), with the input as its anchor",
  insteadOfSleep:
    "Wait with Effect.sleep, which the scope of the Effect interrupts, or with setTimeout of the reader's own window",
  insteadOfServiceCast:
    "Build the fake with Tag.of({ … }) or Layer.mock(Tag, { … })",
  insteadOfHookString:
    "Find a part of the reader by its data-zpr-part attribute",
  completionSignal:
    "an atom of makeReaderAtoms (src/core/state/atoms.ts), or a log record with recordWaiter (test/records.ts)",
  insteadOfCannotFail:
    "reportFailure(effect, report) (src/core/internal/scheduler.ts), which gives it to `report` of the host",
  insteadOfFetch:
    "Take the bytes from the `read` of a DocumentSource (src/core/engine/engine.ts): the host that gives the source makes the request",
  insteadOfLocalLogger:
    "Capture the logs of the reader through `log` of its host, with recordWaiter (test/records.ts)",
  typedFake: "a typed factory of the package, such as testHost (test/host.ts)",
};

/** For src/obsidian/ of the reader, which is plugin code but writes no class of its own. */
const readerAdapterWriting: HostWriting = {
  ...pluginWriting,
  utilities: "the classes of a part in src/core/chrome/",
  insteadOfAncestorHas:
    "Draw the element in src/core/chrome/, where the stylesheet of the reader reads its classes",
  insteadOfHasAttribute: "read it from a class of src/core/chrome/",
  controlGuide: readerWriting.controlGuide,
  insteadOfAppStylesheet: readerWriting.insteadOfAppStylesheet,
  insteadOfImportant: readerWriting.insteadOfImportant,
  insteadOfHostRead:
    "If the hosts can do different things, add an option to registerPdfReader, which the plugin fills for its host. If only the layout differs, use `.is-phone` in CSS",
};

const readerToolWriting: HostWriting = { ...pluginWriting, ...skin("zpr") };

const driverWriting: PackageWriting = {
  ...hostFreeWriting,
  insteadOfLowerCase: "Let the caller match the text, with both sides folded",
  insteadOfHostRead: "Take what differs between the hosts as a parameter",
  insteadOfSleep: "Let the caller wait",
  insteadOfServiceCast:
    "The driver takes no service: give the test a typed value",
  insteadOfGroup: "let the caller read the text",
  insteadOfDynamicPattern:
    "Write the pattern as a literal, or let the caller match the text",
  insteadOfArkregex: "Write the pattern as a RegExp literal",
  insteadOfCannotFail: "a throw, which the caller maps",
};

const companionWriting: PackageWriting &
  Pick<HostWriting, "insteadOfLocalLogger"> = {
  ...hostFreeWriting,
  ...skin("zt"),
  controlGuide: "see apps/zotero/DESIGN.md",
  insteadOfRawInset:
    "Zotero runs only on a computer, where no keyboard covers the window: remove the read",
  insteadOfRegistryMake:
    "Keep the state in a SubscriptionRef of a service, and draw the pane again on its changes, as src/cloud/pane.tsx does",
  insteadOfHostRead:
    "Zotero runs only on a computer: remove a branch for a phone or a tablet, and read any other fact of the host from a service of src/kit, such as ZoteroEnv",
  insteadOfLocalLogger:
    "Capture the logs of the Companion with replaceLogSink from src/kit/log.ts",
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
  insteadOfImportant: "leave the rule to the skin of the plugin",
  insteadOfLowerCase:
    "Take the matching rows, or a function that matches, from the props of the part: the plugin folds both sides",
  insteadOfHostRead:
    "Take what differs between the hosts from the props of the part",
  errnoTest: 'its `code` ("ENOENT")',
  insteadOfGroup:
    "read the text in the plugin, and take the result from the props of the part",
  insteadOfDynamicPattern:
    "Take a function that matches from the props of the part",
  insteadOfArkregex:
    "Read the text in the plugin, and take the result from the props of the part",
  insteadOfSleep:
    "Wait with setTimeout of the window of the part (windowOf in src/window-of.ts), and clear it in the cleanup of the effect",
  insteadOfServiceCast:
    "A part takes no service: give the test its props as typed values",
  insteadOfHookString:
    "Read the state of a part from its data-* attribute (src/states.ts)",
  completionSignal: "a callback in the props of the part",
  insteadOfCannotFail:
    "a catch that gives the failure to the plugin through the props of the part",
  typedFake: "`{ … } satisfies Partial<T> as T`",
};

const headlessToolWriting: PackageWriting = {
  ...headlessWriting,
  ...patterns,
};

interface WritingSettings {
  readonly zotlit?: PackageWriting;
  /** The record of a folder that differs from its package, by its path in the repository. */
  readonly zotlitFolders?: Readonly<Record<string, PackageWriting>>;
  readonly zotlitTests?: PackageWriting;
}

export const readerSettings = {
  zotlit: readerWriting,
  zotlitFolders: {
    "packages/pdf-reader/src/obsidian": readerAdapterWriting,
    "packages/pdf-reader/build": readerToolWriting,
    "packages/pdf-reader/lint": readerToolWriting,
    "packages/pdf-reader/scripts": readerToolWriting,
  },
} satisfies WritingSettings;

export const headlessSettings = {
  zotlit: headlessWriting,
  zotlitFolders: { "packages/ui/lint": headlessToolWriting },
  zotlitTests: headlessToolWriting,
} satisfies WritingSettings;

export const driverSettings = {
  zotlit: driverWriting,
} satisfies WritingSettings;

export const companionSettings = {
  zotlit: companionWriting,
} satisfies WritingSettings;

export function writingOf({
  settings = {},
  filename = "",
}: {
  readonly settings?: object;
  readonly filename?: string;
}): PackageWriting {
  const {
    zotlit = hostFreeWriting,
    zotlitFolders = {},
    zotlitTests = zotlit,
  } = settings as WritingSettings;
  const path = `/${filename.split(sep).join("/")}`;
  const own = Object.entries(zotlitFolders).find(([folder]) =>
    path.includes(`/${folder}/`),
  );
  return own?.[1] ?? (/\.test\.tsx?$/.test(path) ? zotlitTests : zotlit);
}

export const hostWritingOf = writingOf as (
  file: Parameters<typeof writingOf>[0],
) => HostWriting;
