import { obRun, obRunUntil } from "./obsidian-cli.ts";

export interface TopEdgeRow {
  readonly estimate: string;
  readonly index: string | null;
  readonly offset: number | null;
}

declare module "./page-helpers.ts" {
  interface PageScratch {
    topEdge?: { readonly samples: TopEdgeRow[]; stop(): void };
  }
}

export async function openTableScrolledAtFirstRow(
  vaultId: string,
  path: string,
  cleanup: AsyncDisposableStack,
): Promise<void> {
  cleanup.defer(() =>
    obRun(vaultId, ({ page }) => {
      page.scratch.topEdge?.stop();
      delete page.scratch.topEdge;
    }),
  );
  await obRun(
    vaultId,
    async ({ app, page }, { path }) => {
      const leaf = app.workspace.getLeaf("tab");
      const samples: TopEdgeRow[] = [];
      let scrolled = false;
      const watching = new MutationObserver(() => {
        const box =
          leaf.view.containerEl.querySelector<HTMLElement>(
            ".zt-table-scroller",
          );
        if (!box?.querySelector('tr[data-query-table-row="item"]')) return;
        if (!scrolled) {
          scrolled = true;
          box.scrollTop = box.scrollHeight / 2;
          return;
        }
        const edge = box.getBoundingClientRect().top;
        const under = [
          ...box.querySelectorAll<HTMLElement>("[data-index]"),
        ].find((entry) => entry.getBoundingClientRect().bottom > edge);
        samples.push({
          estimate: getComputedStyle(box).getPropertyValue("--zt-virtual-row"),
          index: under?.dataset.index ?? null,
          offset: under ? under.getBoundingClientRect().top - edge : null,
        });
      });
      page.scratch.topEdge = { samples, stop: () => watching.disconnect() };
      watching.observe(app.workspace.containerEl, {
        childList: true,
        subtree: true,
      });
      await leaf.openFile(app.vault.getFileByPath(path)!);
      app.workspace.setActiveLeaf(leaf, { focus: true });
    },
    { path },
  );
}

export async function topEdgeThroughLearnedHeights(
  vaultId: string,
): Promise<
  Record<"before" | "after", { index: string | null; offset: number }>
> {
  const rows = await obRunUntil(
    vaultId,
    ({ page }) => {
      const watch = page.scratch.topEdge!;
      const { samples } = watch;
      const first = samples[0];
      const after = samples.at(-1);
      if (
        !first ||
        !after ||
        after.estimate === first.estimate ||
        after.offset === null ||
        after.offset > 0
      )
        return null;
      watch.stop();
      const before = samples.findLast(
        (sample) => sample.estimate === first.estimate,
      )!;
      return {
        before: { index: before.index, offset: before.offset ?? Number.NaN },
        after: { index: after.index, offset: after.offset },
      };
    },
    undefined,
    {
      what: "a row under the Table's top edge after its rows' heights are learned",
      ready: (rows) => rows !== null,
    },
  );
  return rows!;
}
