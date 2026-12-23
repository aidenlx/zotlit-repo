/** Page code, a function of a selector: its matches in the page and in each window that Obsidian opened. */
export const QUERY_ALL_WINDOWS = `(selector) => [...new Set([
  document,
  activeDocument,
  app.setting.modalEl.ownerDocument,
  app.workspace.leftSplit.containerEl.ownerDocument,
  app.workspace.rightSplit.containerEl.ownerDocument,
])].flatMap((page) => [...page.querySelectorAll(selector)])`;
