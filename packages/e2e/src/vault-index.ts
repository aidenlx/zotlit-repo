import { obRun } from "./obsidian-cli.ts";

/** Waits for the end of Obsidian's first index of the vault. A slow index shows a notice over the top of the right sidebar, so the notice is dismissed too. */
export const waitForVaultIndex = (vaultId: string): Promise<void> =>
  obRun(
    vaultId,
    async ({ app, page }) => {
      let indexed = false;
      app.metadataCache.onCleanCache(() => {
        indexed = true;
      });
      await page.until(
        "Obsidian to finish the index of the vault",
        () => indexed,
        60_000,
      );
      // Obsidian's own listener runs first: it marks its notice as a success and keeps it for 3 s.
      const notices = () =>
        document.querySelectorAll<HTMLElement>(".notice.mod-success");
      for (const notice of notices()) notice.click();
      await page.until(
        "Obsidian's index notice to close",
        () => notices().length === 0,
      );
    },
    undefined,
    { timeoutMs: 70_000 },
  );
