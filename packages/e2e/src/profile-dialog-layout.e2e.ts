import { describe, expect, it } from "vitest";

import { reachable } from "./e2e-run-fixture.ts";
import { registerEndToEndRunHooks, run } from "./e2e-run-lifecycle.ts";
import { obRun } from "./obsidian-cli.ts";

describe.skipIf(!reachable)("Profile dialog layout", () => {
  registerEndToEndRunHooks();

  it("blocks a conflicting Profile name and accepts a free name", async () => {
    const drawing = await obRun(
      run.vaultId,
      async ({ app, page }, { newProfile, nameLabel, cancelLabel }) => {
        await using cleanup = new AsyncDisposableStack();
        const file = cleanup.adopt(
          await app.vault.create(
            "Profile dialog layout.md",
            "---\nzotero-key: RUGIER24\n---\nReading notes.",
          ),
          (file) => app.vault.delete(file),
        );
        const leaf = cleanup.adopt(app.workspace.getLeaf("tab"), (leaf) =>
          leaf.detach(),
        );
        await leaf.openFile(file);
        app.workspace.setActiveLeaf(leaf, { focus: true });
        await page.until(
          "the literature note metadata",
          () =>
            app.metadataCache.getFileCache(file)?.frontmatter?.[
              "zotero-key"
            ] === "RUGIER24",
        );
        app.commands.executeCommandById(
          "zotlit:switch-literature-note-profile",
        );
        const choice = await page.until("the New profile choice", () =>
          [
            ...activeDocument.querySelectorAll<HTMLElement>(".suggestion-item"),
          ].find((el) => el.textContent.includes(newProfile)),
        );
        page.press(choice, "New profile");
        const modal = await page.until("the Create profile modal", () =>
          Array.from(activeDocument.querySelectorAll<HTMLElement>(".modal"))
            .at(-1)
            ?.querySelector("button.mod-cta")
            ? Array.from(
                activeDocument.querySelectorAll<HTMLElement>(".modal"),
              ).at(-1)
            : null,
        );
        cleanup.defer(() =>
          [...modal.querySelectorAll<HTMLButtonElement>("button")]
            .find((button) => button.textContent === cancelLabel)
            ?.click(),
        );
        const input = [...modal.querySelectorAll("label")]
          .find((el) => el.firstChild?.textContent === nameLabel)!
          .querySelector("input")!;
        input.value = "Default";
        input.dispatchEvent(
          new input.ownerDocument.defaultView!.Event("input", {
            bubbles: true,
          }),
        );
        const save = modal.querySelector<HTMLButtonElement>("button.mod-cta")!;
        await page.until(
          "the conflicting name to block saving",
          () => save.disabled,
        );
        const blocksCollision = save.disabled;
        input.value = "Field research";
        input.dispatchEvent(
          new input.ownerDocument.defaultView!.Event("input", {
            bubbles: true,
          }),
        );
        await page.until(
          "a valid draft to enable saving",
          () => !save.disabled,
        );
        return { blocksCollision, freeNameAccepted: !save.disabled };
      },
      {
        newProfile: run.m.modal_profile_new(),
        nameLabel: run.m.settings_profile_name_name(),
        cancelLabel: run.m.modal_cancel(),
      },
      { timeoutMs: 30_000 },
    );
    expect(drawing).toEqual({ blocksCollision: true, freeNameAccepted: true });
  });
});
