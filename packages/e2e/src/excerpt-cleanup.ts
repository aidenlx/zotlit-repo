import { withCleanup } from "./with-cleanup.ts";

export function withExcerptCleanup(
  verify: (cleanup: AsyncDisposableStack) => Promise<void>,
): Promise<void> {
  return withCleanup("Excerpt acceptance failed", verify);
}

async function cleanupStep(
  what: string,
  restore: () => Promise<void>,
): Promise<void> {
  try {
    await restore();
  } catch {
    try {
      await restore();
    } catch (error) {
      throw new Error(`Excerpt acceptance could not ${what}`, { cause: error });
    }
  }
}

export function deferExcerptCleanup(
  cleanup: AsyncDisposableStack,
  what: string,
  restore: () => Promise<void>,
): void {
  cleanup.defer(() => cleanupStep(what, restore));
}

export function deferExcerptImportCleanup(
  cleanup: AsyncDisposableStack,
  settleImport: () => Promise<void>,
): AsyncDisposableStack {
  const importCleanup = new AsyncDisposableStack();
  cleanup.defer(async () => {
    await cleanupStep("wait for the note import to settle", settleImport);
    await importCleanup.disposeAsync();
  });
  return importCleanup;
}
