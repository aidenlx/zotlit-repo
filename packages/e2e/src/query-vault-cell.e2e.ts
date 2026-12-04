import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { ITEMS } from "@zotlit/scripts/fixture";

import { reachable } from "./e2e-run-fixture.ts";
import { registerEndToEndRunHooks, run } from "./e2e-run-lifecycle.ts";
import { obRun } from "./obsidian-cli.ts";

describe.skipIf(!reachable)("Query Table vault cells", () => {
  registerEndToEndRunHooks();
  const key = ITEMS.find((item) => item.itemID === 11)!.key;
  const path = "query-files/Cell editing.zotquery";
  const notePath = `literatures/${key}.md`;
  const target = "Cell target.md";
  let original: string;
  beforeEach(async () => {
    original = await obRun(
      run.vaultId,
      async ({ app }, { notePath }) =>
        app.vault.read(app.vault.getFileByPath(notePath)!),
      { notePath },
    );
    await obRun(
      run.vaultId,
      async ({ app, page }, { key, path, notePath, target }) => {
        await app.vault.create(
          target,
          "---\nreview-status: reading\nreview-list:\n  - memex\n  - hypertext\n  - hypertext history\n---\n",
        );
        await app.fileManager.processFrontMatter(
          app.vault.getFileByPath(notePath)!,
          (fm: Record<string, unknown>) =>
            Object.assign(fm, {
              "review-status": "read",
              "review-other": "",
              "review-list": ["Doe, J", "Roe", "Poe"],
              "review-time": "2024-05-01T10:30",
              "review-link": "[[Cell target|the memex]]",
              "review-missing": "[[Unwritten cell note]]",
            }),
        );
        await page.until(
          "the fixture note and its values to be indexed",
          () =>
            app.metadataCache.getCache(notePath)?.frontmatter?.[
              "review-status"
            ] === "read",
        );
        const columns = [
          "review-other",
          "review-status",
          "review-list",
          "review-time",
          "review-link",
          "review-missing",
        ];
        const file = await app.vault.create(
          path,
          `views:\n  - name: Review\n    type: table\n    from: items\n    filters:\n      and:\n        - 'indexedKey == "${key}"'\n    order:\n${columns.map((name) => `      - vault.${name}`).join("\n")}\n`,
        );
        const leaf = app.workspace.getLeaf("tab");
        await leaf.openFile(file);
        await app.workspace.revealLeaf(leaf);
        await page.until("the vault cells", () =>
          leaf.view.containerEl.querySelector(
            '[data-query-vault-name="review-status"]',
          ),
        );
      },
      { key, path, notePath, target },
    );
  });
  afterEach(async () => {
    await obRun(
      run.vaultId,
      async ({ app, page }, { path, notePath, target, original }) => {
        page.closePopovers(activeDocument);
        for (const leaf of app.workspace.getLeavesOfType("zotlit-query-file"))
          if ((leaf.view as import("obsidian").FileView).file?.path === path)
            leaf.detach();
        for (const p of [path, target]) {
          const f = app.vault.getFileByPath(p);
          if (f) await app.vault.delete(f);
        }
        await app.vault.modify(app.vault.getFileByPath(notePath)!, original);
      },
      { path, notePath, target, original },
    );
  });

  it("names the cell and its editor, commits with Tab and Enter, and cancels with Escape", async () => {
    const result = await obRun(
      run.vaultId,
      async ({ app, page }, { notePath, label }) => {
        const el =
          app.workspace.getLeavesOfType("zotlit-query-file")[0]!.view
            .containerEl;
        const cell = (name: string) =>
          el.querySelector<HTMLElement>(`[data-query-vault-name="${name}"]`)!;
        const input = () =>
          el.querySelector<HTMLInputElement>("[data-query-vault-input]");
        const name = (node: Element) =>
          node.ownerDocument.getElementById(
            node.getAttribute("aria-labelledby") ?? "",
          )?.textContent;
        const first = cell("review-other");
        const named =
          first.getAttribute("role") === "button" &&
          first.tabIndex === 0 &&
          !first.hasAttribute("aria-label") &&
          name(first) === label;
        first.focus();
        await page.trusted(first.win).key("Enter");
        const field = await page.until("the empty text input", input);
        const namedInput =
          !field.hasAttribute("aria-label") &&
          field.value === "" &&
          name(field) === label;
        const set = async (value: string) => {
          const f = input()!;
          f.value = value;
          f.dispatchEvent(new Event("input", { bubbles: true }));
          await new Promise<void>((resolve) =>
            f.win.requestAnimationFrame(() => resolve()),
          );
        };
        const press = (key: string, shiftKey = false) =>
          input()!.dispatchEvent(
            new KeyboardEvent("keydown", { key, shiftKey, bubbles: true }),
          );
        await set("first");
        press("Tab");
        await page.until(
          "Tab to focus the next cell",
          () => el.doc.activeElement === cell("review-status"),
        );
        const fm = () => app.metadataCache.getCache(notePath)?.frontmatter;
        await page.until(
          "first property saved",
          () => fm()?.["review-other"] === "first",
        );
        page.press(cell("review-status"), "Status");
        await page.until("Status input", input);
        await set("second");
        press("Enter");
        await page.until(
          "Enter to return focus and store the edit",
          () =>
            el.doc.activeElement === cell("review-status") &&
            fm()?.["review-status"] === "second",
        );
        page.press(cell("review-status"), "Status");
        await page.until("Status input", input);
        press("Tab", true);
        await page.until(
          "Shift Tab returns to the previous cell",
          () => el.doc.activeElement === cell("review-other"),
        );
        page.press(cell("review-other"), "Other");
        await page.until("Other input", input);
        await set("cancelled");
        press("Escape");
        await page.until(
          "Escape returns focus to the unchanged cell",
          () => !input() && el.doc.activeElement === cell("review-other"),
        );
        return {
          named,
          namedInput,
          cancelled:
            fm()?.["review-other"] === "first" &&
            el.doc.activeElement === cell("review-other"),
        };
      },
      {
        notePath,
        label: run.m.query_view_vault_edit({ name: "review-other" }),
      },
    );
    expect(result).toEqual({ named: true, namedInput: true, cancelled: true });
  });
  it("edits a native date and time without changing the note on an unchanged commit, and follows a whole link", async () => {
    const result = await obRun(
      run.vaultId,
      async ({ app, page }, { notePath, target }) => {
        const leaf = app.workspace.getLeavesOfType("zotlit-query-file")[0]!;
        const el = leaf.view.containerEl;
        const cell = (name: string) =>
          el.querySelector<HTMLElement>(`[data-query-vault-name="${name}"]`)!;
        const time = cell("review-time");
        const shown = time.querySelector<HTMLInputElement>(
          "[data-query-vault-date]",
        )!;
        const display = [
          shown.type,
          shown.hasAttribute("inert"),
          shown.value,
          el
            .querySelector(
              '[data-query-column="vault.review-time"] [data-query-icon]',
            )
            ?.getAttribute("data-query-icon"),
        ];
        const file = app.vault.getFileByPath(notePath)!;
        const initial = await app.vault.read(file);
        let writes = 0;
        const changed = app.vault.on("modify", (changedFile) => {
          if (changedFile === file) writes++;
        });
        using _listener = { [Symbol.dispose]: () => app.vault.offref(changed) };
        const editor = () =>
          time.querySelector<HTMLInputElement>("[data-query-vault-input]");
        page.press(time, "Edit time");
        const f = await page.until("the date editor", editor);
        const was = [f.type, f.value];
        f.dispatchEvent(
          new KeyboardEvent("keydown", { key: "Enter", bubbles: true }),
        );
        await page.until("unchanged edit closes", () => !editor());
        const kept = initial === (await app.vault.read(file));
        page.press(time, "Edit time");
        const second = await page.until("the date editor again", editor);
        second.value = "2024-05-02T09:00";
        second.dispatchEvent(new Event("input", { bubbles: true }));
        await new Promise<void>((resolve) =>
          second.win.requestAnimationFrame(() => resolve()),
        );
        second.dispatchEvent(
          new KeyboardEvent("keydown", { key: "Enter", bubbles: true }),
        );
        await page.until("the note's new time", () =>
          String(
            app.metadataCache.getCache(notePath)?.frontmatter?.["review-time"],
          ).startsWith("2024-05-02T09:00"),
        );
        const resolved =
          cell("review-link").querySelector<HTMLAnchorElement>(
            "a.internal-link",
          )!;
        const unresolved =
          cell("review-missing").querySelector<HTMLAnchorElement>(
            "a.internal-link",
          )!;
        const links = [
          resolved.textContent,
          !resolved.hasAttribute("data-unresolved"),
          unresolved.hasAttribute("data-unresolved"),
        ];
        page.press(resolved, "the memex");
        await page.until(
          "the linked note opens",
          () => app.workspace.getActiveFile()?.path === target,
        );
        return {
          display,
          writes,
          savedTime: String(
            app.metadataCache.getCache(notePath)?.frontmatter?.["review-time"],
          ),
          was,
          kept,
          links,
          editorOpened: !!el.querySelector("[data-query-vault-input]"),
        };
      },
      { notePath, target },
    );
    expect(result).toEqual({
      display: ["datetime-local", true, "2024-05-01T10:30", "clock"],
      writes: 1,
      savedTime: "2024-05-02T09:00:00",
      was: ["datetime-local", "2024-05-01T10:30"],
      kept: true,
      links: ["the memex", true, true],
      editorOpened: false,
    });
  });
  it("lets the input method own Enter and Escape in text, list and chip editors", async () => {
    const result = await obRun(
      run.vaultId,
      async ({ app, page }, { notePath, edit }) => {
        const el =
          app.workspace.getLeavesOfType("zotlit-query-file")[0]!.view
            .containerEl;
        const cell = (name: string) =>
          el.querySelector<HTMLElement>(`[data-query-vault-name="${name}"]`)!;
        const field = () =>
          el.querySelector<HTMLInputElement>("[data-query-vault-input]");
        const set = async (input: HTMLInputElement, value: string) => {
          input.value = value;
          input.dispatchEvent(new Event("input", { bubbles: true }));
          await new Promise<void>((resolve) =>
            input.win.requestAnimationFrame(() => resolve()),
          );
        };
        const composing = (input: HTMLElement) => {
          for (const form of ["flag", "keyCode"] as const)
            for (const key of ["Enter", "Escape"])
              page.input.imeKeydown(input, key, { form });
        };
        const key = (input: HTMLElement, key: string) =>
          input.dispatchEvent(
            new KeyboardEvent("keydown", { key, bubbles: true }),
          );
        page.press(cell("review-status"), "Edit status");
        const text = await page.until("Status editor", field);
        await set(text, "読");
        composing(text);
        const heldText = text.isConnected;
        key(text, "Enter");
        await page.until(
          "the composed value is saved",
          () =>
            app.metadataCache.getCache(notePath)?.frontmatter?.[
              "review-status"
            ] === "読",
        );
        const list = cell("review-list");
        page.press(list, "Edit list");
        const input = await page.until("List input", field);
        await set(input, "draft item");
        composing(input);
        const heldList =
          input.isConnected &&
          !list.querySelector('[data-query-vault-chip="draft item"]');
        await set(input, "");
        key(input, "Backspace");
        const chip = list.querySelector<HTMLElement>(
          '[data-query-vault-chip="Doe, J"]',
        )!;
        key(chip, "ContextMenu");
        await page.menuReady();
        const entry = await page.until("Edit chip action", () =>
          [...activeDocument.querySelectorAll<HTMLElement>(".menu-item")].find(
            (x) => x.textContent === edit,
          ),
        );
        page.press(entry, edit);
        const chipInput = await page.until("Chip input", () =>
          list.querySelector<HTMLInputElement>("[data-query-vault-chip-input]"),
        );
        composing(chipInput);
        const heldChip = chipInput.isConnected;
        key(chipInput, "Escape");
        key(input, "Escape");
        return { heldText, heldList, heldChip };
      },
      { notePath, edit: run.m.query_view_vault_chip_edit() },
    );
    expect(result).toEqual({ heldText: true, heldList: true, heldChip: true });
  });

  it("navigates chips by keyboard and saves removal when the edit is committed", async () => {
    const result = await obRun(
      run.vaultId,
      async ({ app, page }, { notePath }) => {
        const el =
          app.workspace.getLeavesOfType("zotlit-query-file")[0]!.view
            .containerEl;
        const list = el.querySelector<HTMLElement>(
          '[data-query-vault-name="review-list"]',
        )!;
        page.press(list, "Edit list");
        const input = await page.until("input", () =>
          list.querySelector<HTMLInputElement>("[data-query-vault-input]"),
        );
        const pressed = (node: HTMLElement, k: string) =>
          node.dispatchEvent(
            new KeyboardEvent("keydown", { key: k, bubbles: true }),
          );
        const chip = (value: string) =>
          list.querySelector<HTMLElement>(
            `[data-query-vault-chip="${value}"]`,
          )!;
        const focus = () =>
          el.doc.activeElement === input
            ? "input"
            : el.doc.activeElement?.getAttribute("data-query-vault-chip");
        const seen = [];
        pressed(input, "Backspace");
        seen.push(focus());
        pressed(chip("Poe"), "ArrowLeft");
        seen.push(focus());
        pressed(chip("Roe"), "ArrowRight");
        seen.push(focus());
        pressed(chip("Poe"), "ArrowRight");
        seen.push(focus());
        pressed(input, "Backspace");
        pressed(chip("Poe"), "Backspace");
        await page.until(
          "Backspace to focus the adjacent chip",
          () => focus() === "Roe",
        );
        seen.push(focus());
        pressed(chip("Roe"), "ArrowDown");
        seen.push(focus());
        pressed(input, "Enter");
        await page.until(
          "the shorter list on disk",
          () =>
            JSON.stringify(
              app.metadataCache.getCache(notePath)?.frontmatter?.[
                "review-list"
              ],
            ) === JSON.stringify(["Doe, J", "Roe"]),
        );
        return seen;
      },
      { notePath },
    );
    expect(result).toEqual(["Poe", "Roe", "Poe", "input", "Roe", "input"]);
  });

  it("opens the chip menu at the pointer and keyboard target, copies a value and distinguishes immediate and pending removals", async () => {
    const result = await obRun(
      run.vaultId,
      async ({ app, page, require }, { notePath, actions }) => {
        const el =
          app.workspace.getLeavesOfType("zotlit-query-file")[0]!.view
            .containerEl;
        const list = () =>
          el.querySelector<HTMLElement>(
            '[data-query-vault-name="review-list"]',
          )!;
        const open = async (value: string, keyboard: boolean) => {
          const chip = list().querySelector<HTMLElement>(
            `[data-query-vault-chip="${value}"]`,
          )!;
          chip.focus();
          const rect = chip.getBoundingClientRect();
          if (keyboard)
            chip.dispatchEvent(
              new KeyboardEvent("keydown", {
                key: "ContextMenu",
                bubbles: true,
              }),
            );
          else
            chip.dispatchEvent(
              new MouseEvent("contextmenu", {
                bubbles: true,
                cancelable: true,
                clientX: rect.left + 2,
                clientY: rect.top + 2,
              }),
            );
          await page.menuReady();
          return await page.until("the chip menu", () =>
            [...activeDocument.querySelectorAll<HTMLElement>(".menu")].find(
              (m) =>
                [...m.querySelectorAll(".menu-item-title")].some(
                  (t) => t.textContent === actions.remove,
                ),
            ),
          );
        };
        const titles = (menu: HTMLElement) =>
          [...menu.querySelectorAll(".menu-item-title")].map(
            (x) => x.textContent,
          );
        const pick = (m: HTMLElement, label: string) =>
          page.press(
            [...m.querySelectorAll<HTMLElement>(".menu-item")].find(
              (item) => item.textContent === label,
            ),
            label,
          );
        const first = await open("Poe", false);
        const pointer = titles(first);
        const pointerOffset =
          first.getBoundingClientRect().top -
          list()
            .querySelector('[data-query-vault-chip="Poe"]')!
            .getBoundingClientRect().top;
        const icons = [...first.querySelectorAll(".menu-item")].map((e) =>
          e.querySelector("svg")?.getAttribute("class"),
        );
        pick(first, actions.copy);
        const clipboard = require("electron").clipboard;
        await page.until(
          "the copied chip on the clipboard",
          () => clipboard.readText() === "Poe",
        );
        pick(await open("Poe", false), actions.remove);
        const fm = (): unknown =>
          app.metadataCache.getCache(notePath)?.frontmatter?.["review-list"];
        await page.until(
          "removal at rest is saved",
          () => JSON.stringify(fm()) === JSON.stringify(["Doe, J", "Roe"]),
        );
        page.press(list(), "Edit list");
        const input = await page.until("the list editor", () =>
          list().querySelector<HTMLInputElement>("[data-query-vault-input]"),
        );
        const second = await open("Doe, J", true);
        const keyboard = titles(second);
        const keyboardOffset =
          second.getBoundingClientRect().top -
          list()
            .querySelector('[data-query-vault-chip="Doe, J"]')!
            .getBoundingClientRect().bottom;
        pick(second, actions.remove);
        await page.until(
          "the pending removal is visible",
          () => !list().querySelector('[data-query-vault-chip="Doe, J"]'),
        );
        const listed = fm();
        const pending =
          Array.isArray(listed) &&
          listed.every((value): value is string => typeof value === "string")
            ? listed
            : null;
        input.dispatchEvent(
          new KeyboardEvent("keydown", { key: "Enter", bubbles: true }),
        );
        await page.until(
          "commit saves the pending removal",
          () => JSON.stringify(fm()) === JSON.stringify(["Roe"]),
        );
        return {
          pointer,
          keyboard,
          icons,
          pending,
          pointerOffset,
          keyboardOffset,
        };
      },
      {
        notePath,
        actions: {
          copy: run.m.query_view_vault_chip_copy(),
          remove: run.m.query_view_vault_chip_remove(),
        },
      },
    );
    const labels = [
      run.m.query_view_vault_chip_edit(),
      run.m.query_view_vault_chip_copy(),
      run.m.query_view_vault_chip_remove(),
    ];
    expect(result).toMatchObject({
      pointer: labels,
      keyboard: labels,
      pending: ["Doe, J", "Roe"],
    });
    expect(Math.abs(result.pointerOffset - 2)).toBeLessThan(10);
    expect(Math.abs(result.keyboardOffset)).toBeLessThan(10);
    for (const [index, icon] of ["edit-3", "copy", "trash-2"].entries())
      expect(result.icons[index]).toContain(icon);
  });

  it("writes a matching text suggestion chosen with the arrow keys", async () => {
    const result = await obRun(
      run.vaultId,
      async ({ app, page }, { notePath }) => {
        const el =
          app.workspace.getLeavesOfType("zotlit-query-file")[0]!.view
            .containerEl;
        page.press(
          el.querySelector<HTMLElement>(
            '[data-query-vault-name="review-status"]',
          ),
          "Edit status",
        );
        const input = await page.until("text editor", () =>
          el.querySelector<HTMLInputElement>("[data-query-vault-input]"),
        );
        await page.until("matching status suggestions", () =>
          [...activeDocument.querySelectorAll(".suggestion-item")].some(
            (x) => x.textContent === "reading",
          ),
        );
        const rows = [
          ...activeDocument.querySelectorAll(".suggestion-item"),
        ].map((x) => x.textContent);
        input.focus();
        const highlighted = () =>
          activeDocument.querySelector(".suggestion-item.is-selected")
            ?.textContent;
        await page.trusted(input.win).key("Down");
        await page.until(
          `the native chooser highlights reading; initial rows ${rows.join(", ")}`,
          () => highlighted() === "reading",
        );
        await page.trusted(input.win).key("Enter");
        await page.until(
          "chosen suggestion is saved",
          () =>
            app.metadataCache.getCache(notePath)?.frontmatter?.[
              "review-status"
            ] === "reading",
        );
        return {
          rows,
          closed: ![
            ...activeDocument.querySelectorAll<HTMLElement>(".suggestion-item"),
          ].some((x) => x.isShown()),
        };
      },
      { notePath },
    );
    expect(result).toMatchObject({ rows: ["read", "reading"], closed: true });
  });
});
