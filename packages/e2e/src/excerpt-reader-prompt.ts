import { rename } from "node:fs/promises";
import type { WorkspaceLeaf } from "obsidian";

import { obRun, obRunUntil } from "./obsidian-cli.ts";

declare module "./page-helpers.ts" {
  interface PageScratch {
    __zotlitExcerptPromptLeaf?: WorkspaceLeaf;
  }
}

const ANNOTATION = "4PE492KU";

export async function verifyExcerptReaderPrompt(
  vaultId: string,
  options: { turnOnLabel: string; zoteroImage: string },
): Promise<void> {
  const { turnOnLabel, zoteroImage } = options;
  await using cleanup = new AsyncDisposableStack();
  await rename(zoteroImage, `${zoteroImage}.hidden`);
  cleanup.defer(async () => {
    await rename(`${zoteroImage}.hidden`, zoteroImage);
  });
  cleanup.defer(async () => {
    await obRun(vaultId, ({ page }) => {
      page.scratch.__zotlitExcerptPromptLeaf?.detach();
      delete page.scratch.__zotlitExcerptPromptLeaf;
    });
  });
  await obRun(vaultId, async ({ app, zotlit, page }) => {
    const services = zotlit.services;
    await services.bridge.runPromise(services.excerptImage.clear);
    await services.bridge.runPromise(services.excerptDisplay.clear);
    const leaf = app.workspace.getLeaf("tab");
    page.scratch.__zotlitExcerptPromptLeaf = leaf;
    await leaf.setViewState({
      type: "zotero-annotation-view",
      state: {
        followMode: "pinned",
        previousMode: "active-tab",
        pinnedItemKey: "RUGIER24",
      },
      active: true,
    });
    await app.workspace.revealLeaf(leaf);
  });
  await obRunUntil(
    vaultId,
    ({ page }, { annotation }) => {
      const card =
        page.scratch.__zotlitExcerptPromptLeaf!.view.containerEl.querySelector(
          `[data-zotero-annotation-key="${annotation}"]`,
        );
      const image = card?.querySelector("img");
      return {
        card: !!card,
        drawn:
          !!image?.complete &&
          image.naturalWidth > 0 &&
          image.src.startsWith("blob:"),
        buttons: [...(card?.querySelectorAll("button") ?? [])].map(
          (button) => button.textContent ?? "",
        ),
        text: card?.textContent?.slice(0, 300) ?? "",
      };
    },
    { annotation: ANNOTATION },
    {
      ready: (card) => !card.drawn && card.buttons.includes(turnOnLabel),
      what: "the card to ask to turn on ZotLit Reader in place of its image",
    },
  );
  await obRun(vaultId, async ({ app }) => {
    await app.plugins.enablePlugin("zotlit-reader");
  });
  await obRunUntil(
    vaultId,
    ({ page }, { annotation }) => {
      const card =
        page.scratch.__zotlitExcerptPromptLeaf!.view.containerEl.querySelector(
          `[data-zotero-annotation-key="${annotation}"]`,
        );
      const image = card?.querySelector("img");
      return {
        card: !!card,
        drawn:
          !!image?.complete &&
          image.naturalWidth > 0 &&
          image.src.startsWith("blob:"),
        buttons: [...(card?.querySelectorAll("button") ?? [])].map(
          (button) => button.textContent ?? "",
        ),
        text: card?.textContent?.slice(0, 300) ?? "",
      };
    },
    { annotation: ANNOTATION },
    {
      ready: (card) => card.drawn && !card.buttons.includes(turnOnLabel),
      what: "the same card to draw its image once ZotLit Reader is on",
    },
  );
}
