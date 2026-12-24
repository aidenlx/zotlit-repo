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
              "review-count": 3,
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
          "review-count",
        ];
        const file = await app.vault.create(
          path,
          `views:\n  - name: Review\n    type: table\n    from: items\n    filters:\n      and:\n        - 'indexedKey == "${key}"'\n    order:\n${columns.map((name) => `      - vault.${name}`).join("\n")}\n    columnSize:\n      vault.review-list: 320\n`,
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

  it("names the cell and its editor, commits with Tab and Enter, cancels with Escape, and keeps a synced value when an edit ends with no change", async () => {
    const result = await obRun(
      run.vaultId,
      async ({ app, page }, { notePath }) => {
        const el =
          app.workspace.getLeavesOfType("zotlit-query-file")[0]!.view
            .containerEl;
        const cell = (name: string) =>
          el.querySelector<HTMLElement>(`[data-query-vault-name="${name}"]`)!;
        const input = () =>
          el.querySelector<HTMLInputElement>("[data-query-vault-input]");
        const labelled = (node: Element) =>
          node.ownerDocument.getElementById(
            node.getAttribute("aria-labelledby") ?? "",
          ) !== null;
        const first = cell("review-other");
        const named =
          first.getAttribute("role") === "button" &&
          first.tabIndex === 0 &&
          !first.hasAttribute("aria-label") &&
          labelled(first);
        first.focus();
        await page.trusted(first.win).key("Enter");
        const field = await page.until("the empty text input", input);
        const namedInput =
          !field.hasAttribute("aria-label") &&
          field.value === "" &&
          labelled(field);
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
        const cancelled =
          fm()?.["review-other"] === "first" &&
          el.doc.activeElement === cell("review-other");
        const synced = {
          "review-status": "synced",
          "review-count": 7,
          "review-list": ["Synced"],
        };
        for (const [name, value] of Object.entries(synced)) {
          page.press(cell(name), name);
          await page.until(`${name} input`, input);
          await app.fileManager.processFrontMatter(
            app.vault.getFileByPath(notePath)!,
            (frontmatter: Record<string, unknown>) => {
              frontmatter[name] = value;
            },
          );
          await page.until(
            `the background change of ${name}`,
            () => JSON.stringify(fm()?.[name]) === JSON.stringify(value),
          );
          await new Promise<void>((resolve) =>
            el.win.requestAnimationFrame(() => resolve()),
          );
          input()!.blur();
          await page.until(`${name} editor closes`, () => !input());
        }
        page.press(cell("review-other"), "Other");
        await page.until("Other input", input);
        await set("last");
        press("Enter");
        await page.until(
          "the last edit saved",
          () => fm()?.["review-other"] === "last",
        );
        const kept = Object.fromEntries(
          Object.keys(synced).map((name) => [name, fm()?.[name]]),
        );
        return { named, namedInput, cancelled, kept };
      },
      {
        notePath,
      },
    );
    expect(result).toEqual({
      named: true,
      namedInput: true,
      cancelled: true,
      kept: {
        "review-status": "synced",
        "review-count": 7,
        "review-list": ["Synced"],
      },
    });
  });
  it("edits a date and time in the Date format of Obsidian without changing the note on an unchanged commit, and follows a whole link", async () => {
    const result = await obRun(
      run.vaultId,
      async ({ app, page }, { notePath, target }) => {
        const leaf = app.workspace.getLeavesOfType("zotlit-query-file")[0]!;
        const format = localStorage.getItem("date-format");
        using _format = {
          [Symbol.dispose]: () =>
            format === null
              ? localStorage.removeItem("date-format")
              : localStorage.setItem("date-format", format),
        };
        localStorage.setItem("date-format", "DD.MM.YYYY");
        const el = leaf.view.containerEl;
        const cell = (name: string) =>
          el.querySelector<HTMLElement>(`[data-query-vault-name="${name}"]`)!;
        const time = cell("review-time");
        const icon = el
          .querySelector(
            '[data-query-column="vault.review-time"] [data-query-icon]',
          )
          ?.getAttribute("data-query-icon");
        const file = app.vault.getFileByPath(notePath)!;
        const initial = await app.vault.read(file);
        let writes = 0;
        const changed = app.vault.on("modify", (changedFile) => {
          if (changedFile === file) writes++;
        });
        using _listener = { [Symbol.dispose]: () => app.vault.offref(changed) };
        const trusted = page.trusted(el.win);
        const editor = () =>
          time.querySelector<HTMLElement>("[data-query-vault-input]");
        const segment = () => {
          const active = el.doc.activeElement;
          return editor()?.contains(active) &&
            active?.matches(".date-input-segment")
            ? active
            : null;
        };
        const type = (digits: string) => {
          for (const digit of digits)
            page.input.sendKey(digit, { char: true, win: el.win });
        };
        const open = () => {
          page.press(time, "Edit time");
          return page.until("the focus in the date editor", segment);
        };
        const saved = (value: string) =>
          page.until(
            `${value} in the note`,
            () =>
              !editor() &&
              app.metadataCache.getCache(notePath)?.frontmatter?.[
                "review-time"
              ] === value,
          );
        await open();
        await trusted.key("Enter");
        await page.until("unchanged edit closes", () => !editor());
        await open();
        type("09");
        await trusted.key("Escape");
        await page.until(
          "Escape returns the focus to the cell",
          () => !editor() && el.doc.activeElement === time,
        );
        const kept = initial === (await app.vault.read(file));
        await open();
        type("02");
        await trusted.key("Tab");
        await saved("2024-05-02T10:30:00");
        await page.until(
          "Tab to focus the next cell",
          () => el.doc.activeElement === cell("review-link"),
        );
        await open();
        const field = editor()!;
        await trusted.click(field, { x: field.clientWidth - 2, y: 2 });
        const day = await page.until("the calendar", () =>
          [
            ...el.doc.querySelectorAll<HTMLElement>(
              ".date-picker-day:not(.date-picker-day-other-month)",
            ),
          ].find((node) => node.textContent === "15"),
        );
        await trusted.click(day);
        await page.until(
          "the pick to close the calendar and keep the editor",
          () => segment() && !el.doc.querySelector(".date-picker-popup"),
        );
        await trusted.key("Enter");
        await saved("2024-05-15T10:30:00");
        await open();
        const synced = "2024-06-06T10:30:00";
        await app.fileManager.processFrontMatter(
          file,
          (frontmatter: Record<string, unknown>) => {
            frontmatter["review-time"] = synced;
          },
        );
        await page.until(
          "the background change in the metadata",
          () =>
            app.metadataCache.getCache(notePath)?.frontmatter?.[
              "review-time"
            ] === synced,
        );
        await new Promise<void>((resolve) =>
          el.win.requestAnimationFrame(() => resolve()),
        );
        await trusted.key("Escape");
        await page.until("Escape closes the editor", () => !editor());
        const resolved =
          cell("review-link").querySelector<HTMLAnchorElement>(
            "a.internal-link",
          )!;
        const unresolved =
          cell("review-missing").querySelector<HTMLAnchorElement>(
            "a.internal-link",
          )!;
        const links = [
          !resolved.hasAttribute("data-unresolved"),
          unresolved.hasAttribute("data-unresolved"),
        ];
        page.press(resolved, "the memex");
        await page.until(
          "the linked note opens",
          () => app.workspace.getActiveFile()?.path === target,
        );
        const keptSync = (await app.vault.read(file)).includes(synced);
        return { icon, kept, keptSync, writes, links };
      },
      {
        notePath,
        target,
      },
    );
    expect(result).toEqual({
      icon: "clock",
      kept: true,
      keptSync: true,
      writes: 3,
      links: [true, true],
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
        const menu = await page.menu("the chip menu", () =>
          key(chip, "ContextMenu"),
        );
        menu.press(edit);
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

  it("opens the chip menu from the pointer and the keyboard, copies a value, distinguishes immediate and pending removals, and removes other items during the edit of one", async () => {
    const result = await obRun(
      run.vaultId,
      async ({ app, page }, { notePath, actions }) => {
        const el =
          app.workspace.getLeavesOfType("zotlit-query-file")[0]!.view
            .containerEl;
        const list = () =>
          el.querySelector<HTMLElement>(
            '[data-query-vault-name="review-list"]',
          )!;
        const open = (value: string, keyboard: boolean) => {
          const chip = list().querySelector<HTMLElement>(
            `[data-query-vault-chip="${value}"]`,
          )!;
          chip.focus();
          const rect = chip.getBoundingClientRect();
          return page.menu("the chip menu", () =>
            chip.dispatchEvent(
              keyboard
                ? new KeyboardEvent("keydown", {
                    key: "ContextMenu",
                    bubbles: true,
                  })
                : new MouseEvent("contextmenu", {
                    bubbles: true,
                    cancelable: true,
                    clientX: rect.left + 2,
                    clientY: rect.top + 2,
                  }),
            ),
          );
        };
        const first = await open("Poe", false);
        first.press(actions.copy);
        const clipboard = window.__ztMemoryClipboard!;
        await page.until(
          "the copied chip on the clipboard",
          () => clipboard.readText() === "Poe",
        );
        (await open("Poe", false)).press(actions.remove);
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
        second.press(actions.remove);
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
        const chips = () =>
          JSON.stringify(
            [
              ...list().querySelectorAll<HTMLElement>(
                "[data-query-vault-chip]",
              ),
            ].map((chip) => chip.dataset.queryVaultChip),
          );
        const names = [
          "Doe, J",
          "Roe",
          "Poe",
          "Moe",
          "Koe",
          "Loe",
          "Noe",
          "Zoe and others",
        ];
        await app.fileManager.processFrontMatter(
          app.vault.getFileByPath(notePath)!,
          (frontmatter: Record<string, unknown>) => {
            frontmatter["review-list"] = names;
          },
        );
        await page.until(
          "the longer list in the cell",
          () => chips() === JSON.stringify(names),
        );
        page.press(list(), "Edit list");
        const field = await page.until("the list editor", () =>
          list().querySelector<HTMLInputElement>("[data-query-vault-input]"),
        );
        const trusted = page.trusted(el.win);
        const rename = async (value: string, text: string) => {
          (await open(value, false)).press(actions.edit);
          const chipInput = await page.until("the chip input", () =>
            list().querySelector<HTMLInputElement>(
              "[data-query-vault-chip-input]",
            ),
          );
          chipInput.value = text;
          chipInput.dispatchEvent(new Event("input", { bubbles: true }));
        };
        const inChip = (value: string, part: string) =>
          list().querySelector<HTMLElement>(
            `[data-query-vault-chip="${value}"] ${part}`,
          )!;
        const stays = (what: string, values: string[]) =>
          page.until(
            `the same editor to show the list after ${what}`,
            () => field.isConnected && chips() === JSON.stringify(values),
          );
        await rename("Roe", "Roes");
        await trusted.click(inChip("Doe, J", "[data-query-vault-chip-remove]"));
        await stays("the removal beside an open item", [
          "Roes",
          "Poe",
          "Moe",
          "Koe",
          "Loe",
          "Noe",
          "Zoe and others",
        ]);
        await rename("Poe", "");
        const beside = await page.menu("the menu of the next item", () =>
          trusted.click(inChip("Moe", "span"), undefined, "right"),
        );
        beside.press(actions.remove);
        await stays("the menu removal of the item after an emptied one", [
          "Roes",
          "Koe",
          "Loe",
          "Noe",
          "Zoe and others",
        ]);
        await rename("Koe", "");
        const touched = inChip("Loe", "span");
        const box = touched.getBoundingClientRect();
        const at = [
          box.left + box.width / 2,
          box.top + box.height / 2,
        ] as const;
        const held = await page.menu(
          "the menu of a long touch on Android",
          async () => {
            page.fire("pointerdown", ...at, touched, { pointerType: "touch" });
            touched.closest<HTMLElement>("[data-query-vault-chip]")!.focus();
            await new Promise((resolve) =>
              el.win.requestAnimationFrame(resolve),
            );
            page.fire("contextmenu", ...at, el.doc.elementFromPoint(...at), {
              pointerType: "touch",
            });
          },
        );
        held.press(actions.remove);
        await stays("a long touch on the item after an emptied one", [
          "Roes",
          "Noe",
          "Zoe and others",
        ]);
        await rename("Noe", "");
        const next = inChip("Zoe and others", "span");
        const { left, height } = next.getBoundingClientRect();
        const shift = left - inChip("Noe", "span").getBoundingClientRect().left;
        const button = inChip(
          "Zoe and others",
          "[data-query-vault-chip-remove]",
        ).getBoundingClientRect();
        await trusted.clicks(next, 2, {
          x: button.left + button.width / 2 - shift - left,
          y: height / 2,
        });
        await stays("a double click on the item after an emptied one", [
          "Roes",
          "Zoe and others",
        ]);
        await page.until(
          "the clicked item to keep the focus",
          () =>
            el.doc.activeElement?.getAttribute("data-query-vault-chip") ===
            "Zoe and others",
        );
        await trusted.click(inChip("Roes", "[data-query-vault-chip-remove]"));
        await stays("the removal beside the selected item", ["Zoe and others"]);
        await rename("Zoe and others", "memex");
        await trusted.click(field);
        await page.until("the suggestions without the new item text", () => {
          const texts = Array.from(
            el.doc.querySelectorAll(".suggestion-item"),
            (row) => row.textContent,
          );
          return texts.includes("hypertext") && !texts.includes("memex");
        });
        await stays("a click on the text field", ["memex"]);
        await rename("memex", "memexes");
        field.focus();
        field.value = "Koe";
        field.dispatchEvent(new Event("input", { bubbles: true }));
        await trusted.key("Enter");
        await stays("an item added during the edit of another", [
          "memexes",
          "Koe",
        ]);
        await trusted.key("Enter");
        await page.until(
          "commit saves the list on the screen",
          () => JSON.stringify(fm()) === JSON.stringify(["memexes", "Koe"]),
        );
        return { pending };
      },
      {
        notePath,
        actions: {
          copy: run.m.query_view_vault_chip_copy(),
          edit: run.m.query_view_vault_chip_edit(),
          remove: run.m.query_view_vault_chip_remove(),
        },
      },
    );
    expect(result).toEqual({ pending: ["Doe, J", "Roe"] });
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
        input.focus();
        const highlighted = () =>
          activeDocument.querySelector(".suggestion-item.is-selected")
            ?.textContent;
        await page.trusted(input.win).key("Down");
        await page.until(
          "the native chooser highlights reading",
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
          closed: ![
            ...activeDocument.querySelectorAll<HTMLElement>(".suggestion-item"),
          ].some((x) => x.isShown()),
        };
      },
      { notePath },
    );
    expect(result).toEqual({ closed: true });
  });
});
