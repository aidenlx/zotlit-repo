import type { MarkdownView } from "obsidian";
import { describe, expect, it } from "vitest";

import { ITEMS } from "@zotlit/scripts/fixture";

import { e2eFixture } from "./e2e-run-fixture.ts";
import { registerEndToEndRunHooks, run } from "./e2e-run-lifecycle.ts";
import { signalDatabaseUpdated } from "./e2e-run-note-helpers.ts";
import { obRun, obRunUntil } from "./obsidian-cli.ts";
import type { SavedTitle } from "./zotero-save-form.ts";
import { writeTitleAsZoteroSaves } from "./zotero-save-form.ts";
import { turnZotlitOff } from "./zotlit-restart.ts";

declare module "./page-helpers.ts" {
  interface PageScratch {
    localSearchPreparing?: { seen: boolean; stop(): Promise<void> };
  }
}

const CJK_ITEM = ITEMS.find(({ key }) => key === "CHNSEG5A")!;
const PART = "城市";
const SPANNING_PART = "域的城";
const EDITED_ITEM = ITEMS.find(({ key }) => key === "AAAAAAAA")!;
const EDIT_WORD = "Quillwort";

const saveTitle = (saved: SavedTitle) =>
  writeTitleAsZoteroSaves(
    e2eFixture.databasePath,
    { libraryID: EDITED_ITEM.libraryID, key: EDITED_ITEM.key },
    saved,
  );

describe("Search of the Zotero database file", () => {
  registerEndToEndRunHooks();

  it("finds a paper by a part of its Chinese title in Insert citation from the search index of the Zotero database, and cites it", async () => {
    expect(CJK_ITEM.title).toContain(PART);
    expect(CJK_ITEM.title).toContain(SPANNING_PART);
    expect(
      await obRunUntil(
        run.vaultId,
        async ({ zotlit }, { part }) =>
          (await zotlit.services.itemLookup.search(part, { limit: 5 })).map(
            (hit) => hit.item.key,
          ),
        { part: SPANNING_PART },
        {
          ready: (keys) => keys.length > 0,
          what: "the search index of the Zotero database to answer a part of a title that spans two Chinese words",
        },
      ),
    ).toContain(CJK_ITEM.key);
    const found = await obRunUntil(
      run.vaultId,
      async ({ zotlit }, { part, key }) =>
        (await zotlit.services.itemLookup.search(part, { limit: 5 })).find(
          (hit) => hit.item.key === key,
        )?.item.indexedKey ?? null,
      { part: PART, key: CJK_ITEM.key },
      {
        ready: (indexedKey) => indexedKey !== null,
        what: "the search index of the Zotero database to find the paper by a part of its Chinese title",
      },
    );
    await using cleanup = new AsyncDisposableStack();
    const ledger = await obRun(run.vaultId, ({ app }) =>
      JSON.stringify(app.loadLocalStorage("zotlit-use-ledger") ?? null),
    );
    cleanup.defer(async () => {
      await turnZotlitOff(run.vaultId);
      await obRun(
        run.vaultId,
        async ({ app }, { saved }) => {
          app.saveLocalStorage("zotlit-use-ledger", JSON.parse(saved));
          await app.plugins.enablePlugin("zotlit");
        },
        { saved: ledger },
        { timeoutMs: 120_000 },
      );
    });
    const inserted = await obRun(
      run.vaultId,
      async ({ app, page }, { part, key }) => {
        const { waitFor } = page;
        await using cleanup = new AsyncDisposableStack();
        const file = cleanup.adopt(
          await app.vault.create("Cite by a Chinese title part.md", ""),
          (file) => app.vault.delete(file),
        );
        const leaf = cleanup.adopt(app.workspace.getLeaf("tab"), (leaf) =>
          leaf.detach(),
        );
        await leaf.openFile(file);
        app.workspace.setActiveLeaf(leaf, { focus: true });
        const { editor } = leaf.view as MarkdownView;
        editor.focus();
        app.commands.executeCommandById("zotlit:insert-citation");
        await waitFor(
          () => !!activeDocument.querySelector(".prompt-input"),
          true,
          "Insert citation modal",
        );
        const input =
          activeDocument.querySelector<HTMLInputElement>(".prompt-input")!;
        input.value = part;
        input.dispatchEvent(new Event("input", { bubbles: true }));
        const result = () =>
          activeDocument.querySelector<HTMLElement>(
            `.prompt-results [data-indexed-key="${key}"]`,
          );
        cleanup.defer(() =>
          activeDocument
            .querySelector<HTMLElement>(".modal-container .modal-close-button")
            ?.click(),
        );
        await waitFor(() => !!result(), true, "the paper in the results");
        result()!.dispatchEvent(new MouseEvent("click", { bubbles: true }));
        await waitFor(
          () => editor.getValue().includes("@"),
          true,
          "the citation in the note",
        );
        return editor.getValue();
      },
      { part: PART, key: found! },
      { timeoutMs: 60000 },
    );
    expect(inserted).toContain(`@${CJK_ITEM.citationKey}`);
  });

  it("finds a title edited in Zotero after the first build, with no Preparing search line", async () => {
    await using cleanup = new AsyncDisposableStack();
    await obRunUntil(
      run.vaultId,
      async ({ zotlit }, { title }) =>
        (await zotlit.services.itemLookup.search(title, { limit: 5 })).length,
      { title: EDITED_ITEM.title },
      {
        ready: (found) => found > 0,
        what: "the search index of the Zotero database to answer before the edit",
      },
    );
    cleanup.defer(() =>
      obRun(
        run.vaultId,
        async ({ page }) => {
          activeDocument
            .querySelector<HTMLElement>(".prompt-input")
            ?.dispatchEvent(
              new (activeWindow as Window & typeof globalThis).KeyboardEvent(
                "keydown",
                {
                  key: "Escape",
                  code: "Escape",
                  keyCode: 27,
                  which: 27,
                  bubbles: true,
                },
              ),
            );
          await page.scratch.localSearchPreparing?.stop();
          delete page.scratch.localSearchPreparing;
        },
        undefined,
      ),
    );
    await obRun(
      run.vaultId,
      async ({ app, page }) => {
        const { waitFor, scratch } = page;
        await using stack = new AsyncDisposableStack();
        const file = stack.adopt(
          await app.vault.create("Cite an edited title.md", ""),
          (file) => app.vault.delete(file),
        );
        const leaf = stack.adopt(app.workspace.getLeaf("tab"), (leaf) =>
          leaf.detach(),
        );
        await leaf.openFile(file);
        app.workspace.setActiveLeaf(leaf, { focus: true });
        (leaf.view as MarkdownView).editor.focus();
        const record = { seen: false, stop: async () => {} };
        const observer = stack.adopt(
          new MutationObserver(() => {
            if (activeDocument.querySelector('[data-search-index="building"]'))
              record.seen = true;
          }),
          (observer) => observer.disconnect(),
        );
        observer.observe(activeDocument.body, {
          childList: true,
          subtree: true,
        });
        const held = stack.move();
        record.stop = () => held.disposeAsync();
        scratch.localSearchPreparing = record;
        app.commands.executeCommandById("zotlit:insert-citation");
        await waitFor(
          () => !!activeDocument.querySelector(".prompt-input"),
          true,
          "Insert citation modal",
        );
      },
      undefined,
    );
    const before = saveTitle({
      title: `${EDITED_ITEM.title} ${EDIT_WORD}`,
      dateModified: null,
      clientDateModified: null,
    });
    cleanup.defer(async () => {
      saveTitle(before);
      await signalDatabaseUpdated(run.vaultId);
    });
    await signalDatabaseUpdated(run.vaultId);
    const shown = await obRunUntil(
      run.vaultId,
      async ({ page }, { word, key }) => {
        const input =
          activeDocument.querySelector<HTMLInputElement>(".prompt-input")!;
        input.value = word;
        input.dispatchEvent(new Event("input", { bubbles: true }));
        const edited = () =>
          !activeDocument.querySelector(".prompt-results[aria-busy]") &&
          [
            ...activeDocument.querySelectorAll<HTMLElement>(
              `.prompt-results [data-indexed-key="${key}"]`,
            ),
          ].some((row) => row.textContent.includes(word));
        await page.until("the edited paper in the results", edited);
        return {
          found: edited(),
          preparing: page.scratch.localSearchPreparing?.seen ?? null,
        };
      },
      { word: EDIT_WORD, key: EDITED_ITEM.key },
      {
        ready: ({ found }) => found,
        what: "Insert citation to show the item with the title edited in Zotero",
      },
    );
    expect(shown).toEqual({ found: true, preparing: false });
  });
});
