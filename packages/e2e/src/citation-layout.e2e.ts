import { describe, expect, it } from "vitest";

import type { CitedByView } from "@zotlit/citations/obsidian/cited-by/view.tsx";

import { annotationItem, reachable } from "./e2e-run-fixture.ts";
import { registerEndToEndRunHooks, run } from "./e2e-run-lifecycle.ts";
import { obRun } from "./obsidian-cli.ts";

describe.skipIf(!reachable)("Citation layout", () => {
  registerEndToEndRunHooks();

  it("expands the remaining citation context and opens its source note", async () => {
    const opened = await obRun(
      run.vaultId,
      async ({ app, page }, { citekey }) => {
        await using cleanup = new AsyncDisposableStack();
        const literature = cleanup.adopt(
          await app.vault.create(
            "Layout literature.md",
            "---\nzotero-key: RUGIER24\n---\n",
          ),
          (file) => app.vault.delete(file),
        );
        const source = cleanup.adopt(
          await app.vault.create(
            "Layout source.md",
            `Before the citation.\n\nA reason cites [@${citekey}] here.\n\nMore context follows.\n\nFinal paragraph.`,
          ),
          (file) => app.vault.delete(file),
        );
        const leaf = cleanup.adopt(app.workspace.getLeaf("tab"), (leaf) =>
          leaf.detach(),
        );
        await page.until(
          "the literature note metadata",
          () =>
            app.metadataCache.getFileCache(literature)?.frontmatter?.[
              "zotero-key"
            ] === "RUGIER24",
        );
        await leaf.openFile(literature);
        const sidebar = cleanup.adopt(
          app.workspace.getRightLeaf(false)!,
          (leaf) => leaf.detach(),
        );
        await sidebar.setViewState({
          type: "zotlit-cited-by",
          state: { moreContext: false },
        });
        await app.workspace.revealLeaf(sidebar);
        app.workspace.setActiveLeaf(leaf, { focus: true });
        const content = (sidebar.view as CitedByView).contentEl;
        const currentCard = () =>
          content
            .querySelector(`[data-source="${source.path}"]`)
            ?.closest("li")
            ?.querySelector<HTMLElement>("[data-occurrence]");
        const currentChevron = () =>
          currentCard()?.querySelector<HTMLElement>(
            '[data-cited-by-expand="after"]',
          );
        for (let remaining = 2; remaining > 0; remaining--) {
          const button = await page.until(
            "more context to be available",
            currentChevron,
          );
          button.scrollIntoView({ block: "center", behavior: "instant" });
          button.focus();
          page.press(
            await page.stands(currentChevron, "expand context"),
            "expand context",
          );
        }
        await page.until(
          "the entire trailing context to be expanded",
          () => currentCard() !== undefined && currentChevron() === null,
        );
        page.press(
          await page.stands(currentCard, "citation occurrence"),
          "citation occurrence",
        );
        return await page.until("the cited source note to open", () =>
          app.workspace.getActiveFile()?.path === source.path
            ? source.path
            : null,
        );
      },
      { citekey: annotationItem.citationKey },
      { timeoutMs: 60_000 },
    );
    expect(opened).toBe("Layout source.md");
  });
});
