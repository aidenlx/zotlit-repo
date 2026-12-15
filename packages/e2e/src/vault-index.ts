import { obRun } from "./obsidian-cli.ts";

/** Less than the default hook limit of 60 s, so that this wait fails first and names its cause. The slowest index measured took 31 s, for 4000 large notes with no cache. */
const INDEX_LIMIT_MS = 45_000;

/** Waits for the end of Obsidian's first index of the vault. A slow index shows a notice over the top of the right sidebar, so the notice is dismissed too. */
export const waitForVaultIndex = (vaultId: string): Promise<void> =>
  obRun(
    vaultId,
    async ({ app, page }, { limitMs }) => {
      let indexed = false;
      app.metadataCache.onCleanCache(() => {
        indexed = true;
      });
      await page.until(
        "Obsidian to finish the index of the vault",
        () => indexed,
        limitMs,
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
    { limitMs: INDEX_LIMIT_MS },
    { timeoutMs: INDEX_LIMIT_MS + 5_000 },
  );
