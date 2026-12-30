import { describe, expect, it } from "vitest";

import type { CitedByView } from "@zotlit/citations/obsidian/cited-by/view.tsx";
import type { ReferencesView } from "@zotlit/citations/obsidian/references/view.tsx";

import { annotationItem, reachable } from "./e2e-run-fixture.ts";
import { registerEndToEndRunHooks, run } from "./e2e-run-lifecycle.ts";
import { obRun } from "./obsidian-cli.ts";

describe.skipIf(!reachable)("Citation layout", () => {
  registerEndToEndRunHooks();

  it("shows the loading state, never the empty state, until the References Sidebar lists the references of a note", async () => {
    const shown = await obRun(
      run.vaultId,
      async ({ app, page }, { citekey }) => {
        await using cleanup = new AsyncDisposableStack();
        const file = cleanup.adopt(
          await app.vault.create(
            "Citation layout references.md",
            `[@${citekey}]\n`,
          ),
          (file) => app.vault.delete(file),
        );
        const leaf = cleanup.adopt(app.workspace.getLeaf("tab"), (leaf) =>
          leaf.detach(),
        );
        await leaf.openFile(file, { state: { mode: "preview" } });
        const sidebar = cleanup.adopt(
          app.workspace.getRightLeaf(false)!,
          (leaf) => leaf.detach(),
        );
        await sidebar.setViewState({ type: "zotlit-references" });
        const content = (sidebar.view as ReferencesView).contentEl;
        const hooks = {
          loading: "data-references-loading",
          empty: "data-references-empty",
        } as const;
        const seen = new Set<keyof typeof hooks>();
        const look = (node: Node) => {
          if (node.nodeType !== Node.ELEMENT_NODE) return;
          const element = node as Element;
          for (const [state, hook] of Object.entries(hooks) as [
            keyof typeof hooks,
            string,
          ][]) {
            if (
              element.matches(`[${hook}]`) ||
              element.querySelector(`[${hook}]`)
            )
              seen.add(state);
          }
        };
        const states = new MutationObserver((records) => {
          for (const record of records) {
            if (record.type === "attributes") {
              const state =
                record.attributeName === hooks.loading ? "loading" : "empty";
              if (
                record.oldValue !== null ||
                (record.target as Element).hasAttribute(record.attributeName!)
              )
                seen.add(state);
            }
            for (const node of record.addedNodes) look(node);
          }
        });
        states.observe(content, {
          childList: true,
          subtree: true,
          attributes: true,
          attributeOldValue: true,
          attributeFilter: Object.values(hooks),
        });
        cleanup.defer(() => states.disconnect());
        look(content);
        await app.workspace.revealLeaf(sidebar);
        app.workspace.setActiveLeaf(leaf, { focus: true });
        await page.until(
          "the References Sidebar to end its loading state and show the list (limit 15 s, for the first start of the citation engine)",
          () =>
            !content.querySelector(`[${hooks.loading}]`) &&
            content.querySelector("ul"),
          15_000,
        );
        look(content);
        return { loading: seen.has("loading"), empty: seen.has("empty") };
      },
      { citekey: annotationItem.citationKey },
      { timeoutMs: 60_000 },
    );
    expect(shown).toEqual({ loading: true, empty: false });
  });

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
