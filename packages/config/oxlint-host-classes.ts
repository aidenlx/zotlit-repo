export const obsidianHostClasses = [
  "pane-empty",
  "internal-link",
  "external-link",
  "is-unresolved",
  "markdown-rendered",
  "markdown-source-view",
  "markdown-preview-view",
  "mod-cm6",
  "cm-s-obsidian",
  "suggestion-content",
  "suggestion-title",
  "suggestion-note",
  "suggestion-highlight",
  "table-drag-target",
  "mod-col",
  "popover",
  "hover-popover",
  "graph-color-button-container",
  "interactive-child",
  "menu",
  "mod-sheet",
  "menu-grabber",
  "suggestion-bg",
  "is-closing",
  "search-input-container",
  "search-input-clear-button",
];

/** Classes of a state of an Obsidian control. A test reads the state itself, so isHostClass leaves them out. */
export const hostStateClasses = new Set([
  "is-active",
  "is-enabled",
  "is-collapsed",
]);

/** Classes of a row of an Obsidian tree. A test finds a row by its role, so isHostClass leaves them out. */
export const hostTreeClasses = new Set([
  "tree-item-self",
  "tree-item-icon",
  "tree-item-inner",
  "tree-item-flair-outer",
  "tree-item-flair",
  "is-clickable",
  "mod-collapsible",
  "collapse-icon",
]);

export function isObsidianClass(name: string): boolean {
  return (
    name === "clickable-icon" ||
    name === "checkbox-container" ||
    name === "mod-cta" ||
    name === "mod-warning" ||
    name.startsWith("setting-item")
  );
}

export const wordClasses = new Set(["dropdown", "slider"]);

export const widgetPrefixes = ["bases-", "metadata-", "multi-select-"];

const ICON_PREFIX = "lucide-";

const CODEMIRROR_PREFIX = "cm-";

export function isHostClass(name: string): boolean {
  return (
    obsidianHostClasses.includes(name) ||
    isObsidianClass(name) ||
    wordClasses.has(name) ||
    widgetPrefixes.some((prefix) => name.startsWith(prefix)) ||
    name.startsWith(CODEMIRROR_PREFIX) ||
    name.startsWith(ICON_PREFIX)
  );
}
