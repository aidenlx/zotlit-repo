import "obsidian";

// Maintained ZotLit subset of Obsidian internals. Credit: the Obsidian team.
// Source/version: Obsidian 1.15.1; see README.md for source locations and guards.

declare module "obsidian" {
  interface SettingsModal extends Modal {
    activeTab: SettingTab | null;
    isOpen: boolean;
    getPopoutWindow(): Window | null;
    pageStack: { page: { pagePath?: readonly string[] } }[];
    searchIndex: SettingsSearchIndex;
    openTabById(id: string): SettingTab | null;
    openTab(tab: SettingTab): void;
    removeSettingTab(tab: SettingTab): void;
    navigateToSearchResult(
      group: Pick<SettingsSearchGroup, "tab" | "pagePath">,
      result?: Pick<SettingsSearchResult, "entry">,
    ): void;
    scrollToDefinition(tab: SettingTab, definition: SettingDefinition): void;
    getCurrentPageEl(): HTMLElement | undefined;
  }

  interface SettingsSearchIndex {
    tabs: SettingTab[];
    getEntries(): SettingsSearchEntry[];
    search(query: string): SettingsSearchGroup[];
  }

  interface SettingsSearchEntry {
    tab: SettingTab;
    definition: SettingDefinition;
    page?: SettingDefinitionPage;
    pagePath: string[];
  }

  interface SettingsSearchGroup {
    tab: SettingTab;
    page?: SettingDefinitionPage;
    pagePath: string[];
    tabNameMatch: SearchResult | null;
    results: SettingsSearchResult[];
    bestScore: number;
  }

  interface SettingsSearchResult {
    entry: SettingsSearchEntry;
    nameMatch: SearchResult | null;
    descMatch: SearchResult | null;
    score: number;
    matches: SearchMatches;
  }

  interface SettingDefinitionBase {
    id: string;
  }
  interface SettingDefinitionGroup {
    id: string;
  }
  interface SettingDefinitionPage {
    id: string;
  }

  interface SettingTab {
    id: string;
    name: string;
    getElementForDefinition(
      definition: SettingDefinition,
    ): HTMLElement | undefined;
  }
}
