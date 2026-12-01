import { describe, expect, it } from "vitest";

import { ITEMS } from "@zotlit/scripts/fixture";

import { booksProfile, reachable } from "./e2e-run-fixture.ts";
import { registerEndToEndRunHooks, run } from "./e2e-run-lifecycle.ts";
import { obRun, obRunUntil } from "./obsidian-cli.ts";

describe.skipIf(!reachable)("End-to-end Run", () => {
  registerEndToEndRunHooks();

  it("keeps chip tooltips in their pop-out, copies every managed chip from the keyboard, and takes a clicked suggestion", async () => {
    const path = "query-files/Vault chip host.zotquery";
    const [first, second] = [11, 12].map(
      (itemID) => ITEMS.find((item) => item.itemID === itemID)!.key,
    ) as [string, string];
    const normalNotes = [first, second].map((key) => `literatures/${key}.md`);
    const managedNote = normalNotes[0]!;
    const touched = [...normalNotes];
    const layout = await obRun(
      run.vaultId,
      async ({ app }) => JSON.stringify(app.workspace.getLayout()),
      undefined,
    );
    const originals = await obRun(
      run.vaultId,
      async ({ app }, { touched }) =>
        await Promise.all(
          touched.map((note) => app.vault.read(app.vault.getFileByPath(note)!)),
        ),
      { touched },
    );
    await using cleanup = new AsyncDisposableStack();
    cleanup.defer(async () => {
      await obRun(
        run.vaultId,
        async ({ app, page }, { path, touched, originals, layout }) => {
          page.closePopovers(activeDocument);
          for (const leaf of app.workspace.getLeavesOfType("zotlit-query-file"))
            leaf.detach();
          const query = app.vault.getFileByPath(path);
          if (query) await app.vault.delete(query);
          for (const [index, note] of touched.entries())
            await app.vault.modify(
              app.vault.getFileByPath(note)!,
              originals[index]!,
            );
          await app.workspace.changeLayout(JSON.parse(layout));
        },
        { path, touched, originals, layout },
      );
    });

    const longProject =
      "A project name long enough to be truncated after the view moves";
    await obRun(
      run.vaultId,
      async (
        { app },
        {
          path,
          first,
          second,
          normalNotes,
          managedNote,
          longProject,
          profileStamp,
        },
      ) => {
        const set = (note: string, properties: Record<string, unknown>) =>
          app.fileManager.processFrontMatter(
            app.vault.getFileByPath(note)!,
            (frontmatter) => Object.assign(frontmatter, properties),
          );
        await set(normalNotes[0]!, {
          "zt-projects": [longProject],
          "zt-status": "unread",
          "zotlit-profile": profileStamp,
        });
        await set(normalNotes[1]!, {
          "zt-status": "reading",
          "zt-projects": ["reading"],
        });
        await set(managedNote, {
          "fixture-title": ["Managed one", "Managed two"],
        });
        const keys = JSON.stringify([first, second]);
        const source = [
          "views:",
          "  - type: table",
          "    name: Vault chips",
          "    from: items",
          `    filters: '${keys}.contains(indexedKey)'`,
          "    order:",
          "      - title",
          "      - vault.zt-projects",
          "      - vault.zt-status",
          "      - vault.fixture-title",
          "",
        ].join("\n");
        const file = await app.vault.create(path, source);
        const leaf = app.workspace.getLeaf("tab");
        await leaf.openFile(file);
        app.workspace.setActiveLeaf(leaf, { focus: true });
      },
      {
        path,
        first,
        second,
        normalNotes,
        managedNote,
        longProject,
        profileStamp: `${booksProfile.label} (${booksProfile.id})`,
      },
    );

    await obRunUntil(
      run.vaultId,
      async ({ app }, { first, managedKey }) => {
        const view =
          app.workspace.getLeavesOfType("zotlit-query-file")[0]?.view;
        if (!view) return false;
        await (
          view as import("@zotlit/query-views/obsidian/query-view/file-view.ts").QueryFileView
        ).query.settled;
        const root = (view as import("obsidian").ItemView).contentEl;
        return (
          !!root.querySelector(
            `[data-query-key="${first}"] [data-query-vault-chip]`,
          ) &&
          !!root.querySelector(
            `[data-query-key="${managedKey}"] [data-query-vault-managed]`,
          )
        );
      },
      { first, managedKey: first },
      { what: "the normal and Profile-managed vault chips" },
    );

    await obRun(
      run.vaultId,
      ({ app }, { first }) => {
        const root = (
          app.workspace.getLeavesOfType("zotlit-query-file")[0]!
            .view as import("obsidian").ItemView
        ).contentEl;
        root
          .querySelector<HTMLElement>(
            `[data-query-key="${first}"] [data-query-vault-name="zt-projects"]`,
          )!
          .click();
      },
      { first },
    );
    await obRunUntil(
      run.vaultId,
      (_context) => {
        const input = activeDocument.querySelector<HTMLInputElement>(
          "[data-query-vault-input]",
        );
        if (!input) return false;
        if (input.value !== "rea") {
          input.value = "rea";
          input.dispatchEvent(new Event("input", { bubbles: true }));
          return false;
        }
        const item = [
          ...activeDocument.querySelectorAll<HTMLElement>(
            ".suggestion-container .suggestion-item",
          ),
        ].find((entry) => entry.textContent === "reading");
        if (!item) return false;
        item.scrollIntoView({ block: "center", behavior: "instant" });
        const rect = item.getBoundingClientRect();
        const zoom = require("electron").webFrame.getZoomFactor();
        const point = {
          x: Math.round((rect.left + rect.width / 2) * zoom),
          y: Math.round((rect.top + rect.height / 2) * zoom),
        };
        const contents = require("@electron/remote").getCurrentWebContents();
        contents.sendInputEvent({
          type: "mouseDown",
          button: "left",
          clickCount: 1,
          ...point,
        });
        contents.sendInputEvent({
          type: "mouseUp",
          button: "left",
          clickCount: 1,
          ...point,
        });
        return true;
      },
      undefined,
      { what: "the clicked reading vault-value suggestion" },
    );
    await obRunUntil(
      run.vaultId,
      ({ app }, { first }) => {
        const root = (
          app.workspace.getLeavesOfType("zotlit-query-file")[0]!
            .view as import("obsidian").ItemView
        ).contentEl;
        return !!root.querySelector(
          `[data-query-key="${first}"] [data-query-vault-name="zt-projects"] [data-query-vault-chip="reading"]`,
        );
      },
      { first },
      { what: "the clicked suggestion to land as a list chip" },
    );

    const key = (keyCode: string, modifiers: string[] = []) =>
      obRun(
        run.vaultId,
        (_context, { keyCode, modifiers }) => {
          const contents = require("@electron/remote").getCurrentWebContents();
          contents.sendInputEvent({ type: "keyDown", keyCode, modifiers });
          contents.sendInputEvent({ type: "keyUp", keyCode, modifiers });
          return true;
        },
        { keyCode, modifiers },
      );
    const managedCell = async () =>
      obRun(
        run.vaultId,
        ({ app }, { managedKey }) => {
          const root = (
            app.workspace.getLeavesOfType("zotlit-query-file")[0]!
              .view as import("obsidian").ItemView
          ).contentEl;
          root
            .querySelector<HTMLElement>(
              `[data-query-key="${managedKey}"] [data-query-vault-name="fixture-title"]`,
            )!
            .focus();
          return true;
        },
        { managedKey: first },
      );
    for (const expected of ["Managed one", "Managed two"]) {
      await managedCell();
      await key("F10", ["shift"]);
      await obRunUntil(
        run.vaultId,
        (_context) =>
          activeDocument.querySelectorAll("body > .menu .menu-item").length ===
          2,
        undefined,
        { what: "the managed chip Copy menu" },
      );
      await obRun(
        run.vaultId,
        (_context, { label }) => {
          const item = [
            ...activeDocument.querySelectorAll<HTMLElement>(
              "body > .menu .menu-item",
            ),
          ].find((entry) => entry.textContent === label);
          if (!item) throw new Error(`Menu item missing: ${label}`);
          item.click();
        },
        { label: `Copy “${expected}”` },
      );
      await obRunUntil(
        run.vaultId,
        () => require("electron").clipboard.readText(),
        undefined,
        {
          ready: (text) => text === expected,
          what: `the clipboard to contain ${expected}`,
        },
      );
    }

    const migrated = await obRun(
      run.vaultId,
      async ({ app, page }, { first, longProject }) => {
        const leaf = app.workspace.getLeavesOfType("zotlit-query-file")[0]!;
        app.workspace.moveLeafToPopout(leaf);
        const chip = await page.until(
          "the vault chip in the pop-out",
          () =>
            (
              leaf.view as import("obsidian").ItemView
            ).contentEl.querySelector<HTMLElement>(
              `[data-query-key="${first}"] [data-query-vault-name="zt-projects"] [data-query-vault-chip]`,
            ) ?? undefined,
        );
        const label = chip.firstElementChild as HTMLElement;
        label.style.display = "block";
        label.style.width = "1px";
        label.style.overflow = "hidden";
        await page.until(
          "the migrated chip tooltip",
          () => chip.getAttribute("aria-label") === longProject,
        );
        return {
          inPopout: chip.ownerDocument !== document,
          label: chip.getAttribute("aria-label"),
        };
      },
      { first, longProject },
      { timeoutMs: 30000 },
    );
    expect(migrated).toEqual({ inPopout: true, label: longProject });
  }, 120000);
});
