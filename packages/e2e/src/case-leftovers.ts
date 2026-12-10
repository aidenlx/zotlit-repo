import { obRun } from "./obsidian-cli.ts";

export interface VaultState {
  tabs: string[];
  /** The creation time of each file, by path. */
  files: Record<string, number>;
}

export async function vaultState(vaultId: string): Promise<VaultState> {
  return obRun(
    vaultId,
    ({ app, page }) => ({
      tabs: page.openTabs().map(({ name }) => name),
      files: Object.fromEntries(
        app.vault.getFiles().map(({ path, stat }) => [path, stat.ctime]),
      ),
    }),
    undefined,
  );
}

/**
 * Closes the tabs and, unless `keepFiles`, deletes the files that `found` does
 * not have. A file of `found` that the case moved keeps its creation time, so a
 * file with the creation time of any file of `found` stays.
 *
 * @returns the paths it deleted, and each tab and file that still stands.
 */
export async function takeBack(
  vaultId: string,
  found: VaultState,
  { keepFiles }: { keepFiles: boolean },
): Promise<{ deleted: string[]; standing: string[] }> {
  return obRun(
    vaultId,
    async ({ app, page }, { tabs, files, keepFiles }) => {
      const extraTabs = () => {
        const unmatched = [...tabs];
        return page.openTabs().filter(({ name }) => {
          const index = unmatched.indexOf(name);
          if (index >= 0) unmatched.splice(index, 1);
          return index < 0;
        });
      };
      const known = new Set(Object.values(files));
      const newFiles = () =>
        keepFiles
          ? []
          : app.vault
              .getFiles()
              .filter(
                ({ path, stat }) =>
                  !Object.hasOwn(files, path) && !known.has(stat.ctime),
              );
      const asked = new Set<import("obsidian").TFile>();
      await page
        .until(
          "extra tabs and new files go",
          () => {
            const open = extraTabs();
            for (const { leaf } of open) leaf.detach();
            if (open.length > 0) return false;
            const left = newFiles();
            for (const file of left) {
              if (asked.has(file)) continue;
              asked.add(file);
              app.vault.delete(file).catch(console.error);
            }
            return left.length === 0;
          },
          5000,
        )
        .catch(console.error);
      return {
        deleted: [...asked]
          .map(({ path }) => path)
          .filter((path) => !app.vault.getFileByPath(path)),
        standing: [
          ...extraTabs().map(({ name }) => `tab: ${name}`),
          ...newFiles().map(({ path }) => `file: ${path}`),
        ],
      };
    },
    { ...found, keepFiles },
  );
}

export async function leftOpen(vaultId: string): Promise<string[]> {
  return obRun(
    vaultId,
    async ({ app, page }) => {
      const { until } = page;
      const docs = () => [
        document,
        ...(
          app.workspace as import("obsidian").Workspace & {
            floatingSplit: { children: { win: Window }[] };
          }
        ).floatingSplit.children.map((split) => split.win.document),
      ];
      const notices = () =>
        docs().flatMap((doc) => [
          ...doc.querySelectorAll<HTMLElement>(".notice"),
        ]);
      for (const notice of notices()) notice.click();
      await until("notices hide", () => notices().length === 0, 2000);
      const open = () =>
        docs().flatMap((doc) => [
          ...doc.querySelectorAll<HTMLElement>(
            ".menu, .modal-container, .zt-pinned-popover",
          ),
        ]);
      const left = open().map(
        (el) =>
          `${
            el.matches(".zt-pinned-popover")
              ? "popover"
              : el.classList.contains("menu")
                ? "menu"
                : "dialog"
          }: ${el.textContent.trim().slice(0, 60)}`,
      );
      for (const doc of docs()) page.closePopovers(doc);
      await until(
        "menus and dialogs close",
        () => {
          if (open().length === 0) return true;
          activeDocument.body.dispatchEvent(
            new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
          );
          return false;
        },
        5000,
      );
      return left;
    },
    undefined,
  );
}
