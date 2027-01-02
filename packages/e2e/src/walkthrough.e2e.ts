import { readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { ItemView, MarkdownView } from "obsidian";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  PACKS,
  PANDOC_PACK_ID,
} from "@zotlit/plugin-services/core/managed-binary/resource-pack.ts";
import type { SearchHit } from "@zotlit/plugin-services/obsidian/item-lookup/service.ts";
import { getFixtureLayout } from "@zotlit/scripts/fixture";
import { getWorkspaceRoot } from "@zotlit/scripts/package-roots";
import { anyString } from "@zotlit/shared/__fixtures__/matchers";

import { prepareRunWindow } from "./background-throttling.ts";
import { openProfilesSettings } from "./e2e-run-helpers.ts";
import { useListingProfile } from "./listing-profile.ts";
import { cliCommand, obRun, obRunUntil } from "./obsidian-cli.ts";
import type {
  WalkthroughApp,
  WalkthroughCitationSuggest,
  WalkthroughRemote,
} from "./page-walkthrough-types.ts";
import { parseJson } from "./parse-json.ts";
import {
  PACK_PLUGINS,
  pressPackNotice,
  standInPackInstall,
  uninstallPack,
} from "./resource-pack.ts";
import { registerRunVaultGuard } from "./run-vault-guard.ts";
import {
  clearVault,
  e2eVaultDir,
  isObsidianReachable,
  vaultScript,
} from "./vault-script.ts";
import { withWorkbenchSurfaces } from "./workbench-surfaces.ts";

const root = await getWorkspaceRoot(import.meta.dirname);
const fixture = join(root, ".scratch/e2e-walkthrough-fixture");
const path = e2eVaultDir(root, "walkthrough-vault");
const run = vaultScript(root, fixture);
const reachable = await isObsidianReachable(root);

describe.skipIf(!reachable)("Walkthrough regressions", () => {
  let vaultId = "";
  registerRunVaultGuard(() => vaultId, {
    leftovers: false,
    restore: "nothing",
  });
  beforeAll(async () => {
    await clearVault(run, path);
    const opened = await run([
      "open",
      path,
      "--vault-case",
      "demo",
      `--install=${PACK_PLUGINS}`,
    ]);
    vaultId = opened.stdout.trim().split("\n")[0]!.trim();
    await prepareRunWindow(vaultId);
    await obRun(
      vaultId,
      async () => {
        const { debugger: input } = (
          require("@electron/remote") as typeof import("@electron/remote")
        ).getCurrentWebContents();
        if (!input.isAttached()) input.attach("1.3");
      },
      undefined,
    );
  }, 180_000);

  afterAll(async () => {
    await run(["remove", path, "--purge"]);
    await rm(fixture, { recursive: true, force: true });
  }, 120_000);

  it("starts the demo with Sync disabled", async () => {
    expect(
      await obRun(
        vaultId,
        async ({ app: host }) => {
          const app = host as WalkthroughApp;

          return app.internalPlugins.plugins.sync.enabled;
        },
        undefined,
      ),
    ).toBe(false);
    expect(
      await obRun(
        vaultId,
        async (_context) => {
          return Array.from(
            document.querySelectorAll<HTMLElement>(".status-bar [aria-label]"),
          ).some((el) => el.getAttribute("aria-label") === "Uninitialized");
        },
        undefined,
      ),
    ).toBe(false);
  });

  it("shows the counts of Notes that cite this only while following a literature note", async () => {
    const m = await import("@zotlit/plugin-messages/messages.ts");
    const result = await obRun(
      vaultId,
      async ({ app: host, page }, { emptyMessage, openNoteMessage }) => {
        const app = host as WalkthroughApp;

        const { waitFor } = page;
        await using cleanup = new AsyncDisposableStack();
        const chapter = app.vault.getFileByPath(
          "Thesis/Chapter 3 - Presenting the results.md",
        )!;
        const original = await app.vault.read(chapter);
        cleanup.defer(() => app.vault.modify(chapter, original));
        await app.vault.modify(chapter, "A chapter without citations.");
        const literature = cleanup.adopt(
          await app.vault.create(
            "Uncited literature.md",
            "---\nzotero-key: DMIANART\n---\nA literature note.",
          ),
          (file) => app.vault.delete(file),
        );
        const plain = cleanup.adopt(
          await app.vault.create("Ordinary note.md", "An ordinary note."),
          (file) => app.vault.delete(file),
        );
        const leaf = cleanup.adopt(app.workspace.getLeaf("tab"), (leaf) =>
          leaf.detach(),
        );
        await leaf.openFile(literature);
        app.workspace.setActiveLeaf(leaf, { focus: true });
        app.commands.executeCommandById("zotlit:show-cited-by");
        const content = () =>
          page.leavesOfType("zotlit-cited-by")[0]?.view.contentEl;
        const empty = () =>
          content()?.querySelector<HTMLElement>("[data-cited-by-empty]")
            ?.textContent;
        const stats = () => !!content()?.querySelector("[data-cited-by-stats]");
        await waitFor(empty, emptyMessage, "Uncited literature note");
        const before = stats();
        await leaf.openFile(plain);
        app.workspace.setActiveLeaf(leaf, { focus: true });
        await waitFor(empty, openNoteMessage, "Ordinary note");
        const withoutTarget = stats();
        await leaf.openFile(literature);
        app.workspace.setActiveLeaf(leaf, { focus: true });
        await waitFor(empty, emptyMessage, "Restored literature target");
        return { before, withoutTarget, after: stats() };
      },
      {
        emptyMessage: m.cited_by_empty(),
        openNoteMessage: m.cited_by_open_literature_note(),
      },
    );
    expect(result).toEqual({ before: true, withoutTarget: false, after: true });
  });

  it("materializes the CSL style selected by a note through the CLI", async () => {
    const styleId = "http://www.zotero.org/styles/chinese-gb7714-1987-numeric";
    const note = "CSL CLI regression.md";
    await using cleanup = new AsyncDisposableStack();
    cleanup.defer(async () => {
      await obRun(
        vaultId,
        async ({ app: host }, { note }) => {
          const app = host as WalkthroughApp;

          const file = app.vault.getFileByPath(note)!;
          if (file != null) await app.vault.delete(file);
        },
        { note },
      );
    });
    await obRun(
      vaultId,
      async ({ app: host }, { note, fileContent }) => {
        const app = host as WalkthroughApp;

        await app.vault.create(note, fileContent);
      },
      { note, fileContent: `---\nzotlit-csl: ${styleId}\n---\nA draft.\n` },
    );
    const selected = parseJson<{ path: string }>(
      await cliCommand(vaultId, "zotlit:csl", { args: { style: styleId } }),
    );
    expect(selected).toMatchObject({
      command: "zotlit:csl",
      styleId,
      path: anyString,
    });
    await obRunUntil(
      vaultId,
      async ({ app: host }, { note }) => {
        const app = host as WalkthroughApp;

        const csl: unknown = await app.metadataCache.getFileCache(
          app.vault.getFileByPath(note)!,
        )?.frontmatter?.["zotlit-csl"];
        return typeof csl === "string" ? csl : null;
      },
      { note },
      {
        ready: (value) => value === styleId,
        what: "the zotlit-csl frontmatter of the note to match the selected CSL style",
      },
    );
    const document = parseJson<{ path: string }>(
      await cliCommand(vaultId, "zotlit:csl", {
        args: { file: join(path, note) },
      }),
    );
    expect(document).toMatchObject({
      command: "zotlit:csl",
      styleId,
      path: selected.path,
      source: { kind: "note" },
    });
    expect(await readFile(document.path, "utf8")).toContain(
      `<id>${styleId}</id>`,
    );
    const missing: unknown = JSON.parse(
      await cliCommand(vaultId, "zotlit:csl", {
        args: { style: "https://example.invalid/missing-style" },
      }),
    );
    expect(missing).toMatchObject({ errors: [{ code: "style-missing" }] });

    const cutShortId = "https://example.invalid/cut-short";
    const cutShort = join(
      getFixtureLayout(fixture).dataDir,
      "styles/cut-short.csl",
    );
    cleanup.defer(() => rm(cutShort, { force: true }));
    await writeFile(
      cutShort,
      `<style xmlns="http://purl.org/net/xbiblio/csl" version="1.0"><info><id>${cutShortId}</id></info><bibliography><layout><text value="x"/>`,
    );
    const unreadable: unknown = JSON.parse(
      await cliCommand(vaultId, "zotlit:csl", {
        args: { style: cutShortId },
      }),
    );
    expect(unreadable).toMatchObject({ errors: [{ code: "style-invalid" }] });
  });

  it("names ZotLit Pandoc Pack for an export without it, then exports a draft as HTML after its install, with the destination following the chosen format", async () => {
    const m = await import("@zotlit/plugin-messages/messages.ts");
    const source = await readFile(
      join(root, "packages/scripts/lib/fixture/vault-pages/pandoc-export.md"),
      "utf8",
    );
    await using output = new AsyncDisposableStack();
    output.defer(() => rm(join(path, "Export display.html"), { force: true }));
    output.use(await standInPackInstall(vaultId, "pandoc"));
    await uninstallPack(vaultId, "pandoc");
    const prompt = output.adopt("Export prompt.md", (path) =>
      obRun(
        vaultId,
        async ({ app }, { path }) => {
          for (const leaf of app.workspace.getLeavesOfType("markdown"))
            if ((leaf.view as MarkdownView).file?.path === path) leaf.detach();
          await app.vault.delete(app.vault.getFileByPath(path)!);
        },
        { path },
      ),
    );
    await obRun(
      vaultId,
      async ({ app }, { path }) => {
        const leaf = app.workspace.getLeaf("tab");
        await leaf.openFile(
          await app.vault.create(path, "A draft [@doe2020]."),
        );
        app.workspace.setActiveLeaf(leaf, { focus: true });
        app.commands.executeCommandById("zotlit:pandoc-export");
      },
      { path: prompt },
    );
    await pressPackNotice(vaultId, {
      text: m.notice_pandoc_export_pack_missing({ pack: PACKS.pandoc.name }),
      button: m.settings_resource_pack_install(),
    });
    await obRunUntil(
      vaultId,
      ({ app }, { PANDOC_PACK_ID }) => PANDOC_PACK_ID in app.plugins.manifests,
      { PANDOC_PACK_ID },
      { what: "Obsidian to install the Pandoc pack" },
    );
    await obRun(
      vaultId,
      async ({ app: host, page }, { source, confirm, done }) => {
        const app = host as WalkthroughApp;
        const { waitFor, until } = page;
        await using cleanup = new AsyncDisposableStack();
        const file = cleanup.adopt(
          await app.vault.create("Export display.md", source),
          (file) => app.vault.delete(file),
        );
        const leaf = cleanup.adopt(app.workspace.getLeaf("tab"), (leaf) =>
          leaf.detach(),
        );
        await leaf.openFile(file);
        app.workspace.setActiveLeaf(leaf, { focus: true });
        const doc = (leaf.view as MarkdownView).containerEl.ownerDocument;
        const dialog = () =>
          [...doc.querySelectorAll<HTMLElement>(".modal")].find(
            (el) =>
              el.querySelector<HTMLElement>(".modal-title")?.textContent ===
              "Export with citations",
          );
        cleanup.defer(() =>
          dialog()
            ?.parentElement!.querySelector<HTMLElement>(".modal-bg")
            ?.click(),
        );
        app.commands.executeCommandById("zotlit:pandoc-export");
        await waitFor(() => !!dialog(), true, "Export dialog");
        const modal = dialog();
        const format = modal!.querySelector<HTMLSelectElement>("select");
        format!.value = "html";
        format!.dispatchEvent(
          new format!.ownerDocument.defaultView!.Event("change", {
            bubbles: true,
          }),
        );
        const style = modal!.querySelectorAll<HTMLSelectElement>("select")[1]!;
        style.value = "";
        style.dispatchEvent(
          new style.ownerDocument.defaultView!.Event("change", {
            bubbles: true,
          }),
        );
        [...modal!.querySelectorAll<HTMLButtonElement>("button")]
          .find((button) => button.textContent === confirm)!
          .click();
        await until(
          "HTML export completion",
          () =>
            [...doc.querySelectorAll<HTMLElement>(".notice")].some(
              (notice) => notice.textContent === done,
            ),
          30000,
        );
      },
      {
        source,
        confirm: m.pandoc_export_confirm(),
        done: m.notice_pandoc_export_done({
          file: "Export display.html",
          style: m.settings_citation_references_style_default(),
        }),
      },
    );
    const html = await readFile(join(path, "Export display.html"), "utf8");
    expect(html).toContain("<strong>research draft</strong>");
    expect(html).toContain("<hr");
    expect(html).toContain("<em>Text between separators</em>");
    expect(html).toContain("reference-section-title: Body text");
    expect(html).toContain("After the separators.");
    expect(html).toContain("This callout becomes a readable quotation.");
    expect(html).not.toContain("[!note]");
  });

  it("opens the Library View with the Welcome View beside the active note and reuses its tab", async () => {
    const notePath = "Welcome navigation.md";
    const noteId = await obRun(
      vaultId,
      async ({ app: host }, { notePath }) => {
        const app = host as WalkthroughApp;

        for (const leaf of app.workspace.getLeavesOfType("zotlit-library"))
          leaf.detach();
        const file = await app.vault.create(notePath, "Keep this note open.");
        const leaf = app.workspace.getLeaf("tab");
        await leaf.openFile(file);
        app.workspace.setActiveLeaf(leaf, { focus: true });
        app.commands.executeCommandById("zotlit:open-welcome-view");
        return leaf.id;
      },
      { notePath },
    );
    await using cleanup = new AsyncDisposableStack();
    cleanup.defer(async () => {
      await obRun(
        vaultId,
        async ({ app: host }, { noteId, notePath }) => {
          const app = host as WalkthroughApp;

          const leaf = app.workspace.getLeafById(noteId);
          leaf?.detach();
          const file = app.vault.getFileByPath(notePath)!;
          if (file != null) await app.vault.delete(file);
        },
        { noteId, notePath },
      );
    });
    await obRunUntil(
      vaultId,
      async ({ app: host }) => {
        const app = host as WalkthroughApp;

        return (
          app.workspace.activeLeaf?.view.getViewType() === "zotlit-library"
        );
      },
      undefined,
      { what: "the active leaf to be the Library View" },
    );
    expect(
      await obRun(
        vaultId,
        async ({ app: host }, { noteId }) => {
          const app = host as WalkthroughApp;

          return (
            (app.workspace.getLeafById(noteId)!.view as MarkdownView).file
              ?.path ?? "<no file>"
          );
        },
        { noteId },
      ),
    ).toBe(notePath);
    const welcomeId = await obRun(
      vaultId,
      async ({ app: host }) => {
        const app = host as WalkthroughApp;

        return app.workspace.activeLeaf!.id;
      },
      undefined,
    );
    await obRun(
      vaultId,
      async ({ app: host }, { noteId }) => {
        const app = host as WalkthroughApp;

        app.workspace.setActiveLeaf(app.workspace.getLeafById(noteId)!, {
          focus: true,
        });
        app.commands.executeCommandById("zotlit:open-welcome-view");
      },
      { noteId },
    );
    await obRunUntil(
      vaultId,
      async ({ app: host }) => {
        const app = host as WalkthroughApp;

        return app.workspace.activeLeaf?.id;
      },
      undefined,
      {
        ready: (value) => value === welcomeId,
        what: "the active leaf id to match the Welcome View leaf",
      },
    );
    expect(
      await obRun(
        vaultId,
        async ({ app: host }) => {
          const app = host as WalkthroughApp;

          return app.workspace.getLeavesOfType("zotlit-library").length;
        },
        undefined,
      ),
    ).toBe(1);
  });

  it("reuses an open literature note when searching from Welcome", async () => {
    const notePath = "Search existing note.md";
    const leafId = await obRun(
      vaultId,
      async ({ app: host }, { notePath }) => {
        const app = host as WalkthroughApp;

        const file = await app.vault.create(
          notePath,
          "---\nzotero-key: DMRGRART\n---\nExisting literature note",
        );
        const leaf = app.workspace.getLeaf("tab");
        await leaf.openFile(file);
        const welcome =
          app.workspace.getLeavesOfType("zotlit-library")[0] ??
          app.workspace.getLeaf("tab");
        await welcome.setViewState({ type: "zotlit-library", active: true });
        app.workspace.setActiveLeaf(welcome, { focus: true });
        return leaf.id;
      },
      { notePath },
    );
    await using cleanup = new AsyncDisposableStack();
    cleanup.defer(async () => {
      await obRun(
        vaultId,
        async ({ app: host, page }, { notePath }) => {
          const app = host as WalkthroughApp;

          for (const leaf of page.leavesOfType("markdown"))
            if (leaf.view.file?.path === notePath) leaf.detach();
          const file = app.vault.getFileByPath(notePath)!;
          if (file != null) await app.vault.delete(file);
        },
        { notePath },
      );
    });
    await obRunUntil(
      vaultId,
      async ({ zotlit }, { notePath }) => {
        return zotlit.services.bridge
          .runSync(zotlit.services.noteIndex.getNotesByItemKey("DMRGRART"))
          .some((file) => file.path === notePath);
      },
      { notePath },
      {
        what: "the literature note index for item DMRGRART to include the open note",
      },
    );
    await obRun(
      vaultId,
      async ({ app: host }) => {
        const app = host as WalkthroughApp;

        app.commands.executeCommandById("zotlit:note-quick-switcher");
        const input =
          activeDocument.querySelector<HTMLInputElement>(".prompt-input");
        input!.value = "ten simple";
        input!.dispatchEvent(
          new input!.ownerDocument.defaultView!.Event("input", {
            bubbles: true,
          }),
        );
      },
      undefined,
    );
    await obRunUntil(
      vaultId,
      async (_context) => {
        return activeDocument
          .querySelector<HTMLElement>(".prompt-results")
          ?.textContent.includes("Ten Simple Rules for Better Figures");
      },
      undefined,
      {
        what: "the Welcome search results to list Ten Simple Rules for Better Figures",
      },
    );
    await obRun(
      vaultId,
      async ({ page }) => {
        const { pressKey } = page;
        const debugger_ = (
          (activeWindow as Window & { require: NodeJS.Require }).require(
            "@electron/remote",
          ) as WalkthroughRemote
        ).getCurrentWebContents().debugger;
        await pressKey(debugger_, "Enter", 13);
      },
      undefined,
    );
    await obRunUntil(
      vaultId,
      async ({ app: host }, { notePath }) => {
        const app = host as WalkthroughApp;

        return (
          (app.workspace.activeLeaf?.view as MarkdownView | undefined)?.file
            ?.path === notePath
        );
      },
      { notePath },
      { what: "the active Markdown leaf to show the reused literature note" },
    );
    expect(
      await obRun(
        vaultId,
        async ({ app: host, page }, { notePath }) => {
          const app = host as WalkthroughApp;

          return {
            count: page
              .leavesOfType("markdown")
              .filter((leaf) => leaf.view.file?.path === notePath).length,
            active: app.workspace.activeLeaf!.id,
          };
        },
        { notePath },
      ),
    ).toEqual({ count: 1, active: leafId });
  });

  it("places a plain-click caret inside a formatted citation and keeps selections", async () => {
    const source = "Before [@rougier2014, p. 1] after\n\nEnd";
    await obRun(
      vaultId,
      async ({ app: host, page }, { source }) => {
        const app = host as WalkthroughApp;

        const file = await app.vault.create("Citation click.md", source);
        const leaf = app.workspace.getLeaf("tab");
        await leaf.openFile(file);
        app.workspace.setActiveLeaf(leaf, { focus: true });
        await page.activateLeafWindow(leaf);
        (leaf.view as MarkdownView).editor.setCursor({ line: 2, ch: 3 });
        (leaf.view as MarkdownView).editor.focus();
      },
      { source },
    );

    await obRunUntil(
      vaultId,
      async ({ page }) => {
        return !!page
          .leavesOfType("markdown")
          .find((leaf) => leaf.view.file?.path === "Citation click.md")!
          .view.contentEl.querySelector<HTMLElement>(".zt-citation");
      },
      undefined,
      { what: "a formatted citation element in the Citation click note" },
    );
    const result = await obRun(
      vaultId,
      async ({ page }) => {
        const { measure, waitFor } = page;
        const view = page
            .leavesOfType("markdown")
            .find((leaf) => leaf.view.file?.path === "Citation click.md")!.view,
          editor = view.editor;
        const debugger_ = (
          require("@electron/remote") as WalkthroughRemote
        ).getCurrentWebContents().debugger;
        const gesture = async (kind: "plain" | "drag" | "extend") => {
          editor.setCursor({ line: 2, ch: 3 });
          editor.focus();
          await waitFor(
            () =>
              editor.cm.hasFocus &&
              !!view.contentEl.querySelector<HTMLElement>(".zt-citation"),
            true,
            "Citation widget",
          );
          await measure(editor.cm);
          const element =
            view.contentEl.querySelector<HTMLElement>(".zt-citation");
          const box = element!.getBoundingClientRect();
          const start = {
            x: box.x + box.width / 2,
            y: box.y + box.height / 2,
          };
          const end =
            kind === "drag" ? { x: box.right + 35, y: start.y } : start;
          const modifiers = kind === "extend" ? 8 : 0;
          await debugger_.sendCommand("Input.dispatchMouseEvent", {
            type: "mousePressed",
            ...start,
            button: "left",
            clickCount: 1,
            modifiers,
          });
          if (kind === "drag")
            await debugger_.sendCommand("Input.dispatchMouseEvent", {
              type: "mouseMoved",
              ...end,
              button: "left",
              buttons: 1,
            });
          await debugger_.sendCommand("Input.dispatchMouseEvent", {
            type: "mouseReleased",
            ...end,
            button: "left",
            clickCount: 1,
            modifiers,
          });
          await measure(editor.cm);
          return {
            cursor: editor.getCursor(),
            selection: editor.getSelection(),
            source: editor.getValue(),
            formatted:
              !!view.contentEl.querySelector<HTMLElement>(".zt-citation"),
          };
        };
        return {
          plain: await gesture("plain"),
          drag: await gesture("drag"),
          extend: await gesture("extend"),
        };
      },
      undefined,
    );
    expect(result.plain.cursor.line).toBe(0);
    expect(result.plain.cursor.ch).toBeGreaterThan(source.indexOf("["));
    expect(result.plain.cursor.ch).toBeLessThan(source.indexOf("]") + 1);
    expect(result.plain.selection).toBe("");
    expect(result.plain.formatted).toBe(false);
    expect(result.drag.selection.length).toBeGreaterThan(0);
    expect(result.extend.selection.length).toBeGreaterThan(0);
    for (const gesture of [result.plain, result.drag, result.extend]) {
      expect(gesture.source).toBe(source);
    }
    const navigation = await obRun(
      vaultId,
      async ({ app: host, zotlit, page }) => {
        const app = host as WalkthroughApp;

        const { measure, waitFor } = page;
        const view = page
          .leavesOfType("markdown")
          .find((leaf) => leaf.view.file?.path === "Citation click.md")!.view;
        const debugger_ = (
          require("@electron/remote") as WalkthroughRemote
        ).getCurrentWebContents().debugger;
        const service = zotlit.services.citekeyEditor;
        const tab = app.plugins.plugins.zotlit.settingTab;
        const previous = tab.getControlValue("citation.open-as-links");
        // oxlint-disable-next-line typescript/unbound-method -- the original method is replaced for the test and restored by identity
        const original = service.openCitekey,
          requests: Parameters<typeof service.openCitekey>[] = [];
        await using restore = new AsyncDisposableStack();
        restore.defer(async () => {
          service.openCitekey = original;
          await tab.setControlValue("citation.open-as-links", previous);
        });
        service.openCitekey = (...args) => {
          requests.push(args);
          return service.navigationEnabled;
        };
        for (const openAsLinks of [false, true]) {
          await tab.setControlValue("citation.open-as-links", openAsLinks);
          view.editor.setCursor({ line: 2, ch: 3 });
          view.editor.focus();
          await waitFor(
            () =>
              view.editor.cm.hasFocus &&
              !!view.contentEl.querySelector<HTMLElement>(".zt-citation"),
            true,
            "Citation navigation widget",
          );
          await measure(view.editor.cm);
          const box = view.contentEl
            .querySelector<HTMLElement>(".zt-citation")!
            .getBoundingClientRect();
          const modifiers = openAsLinks
            ? 0
            : process.platform === "darwin"
              ? 4
              : 2;
          for (const type of ["mousePressed", "mouseReleased"])
            await debugger_.sendCommand("Input.dispatchMouseEvent", {
              type,
              x: box.x + box.width / 2,
              y: box.y + box.height / 2,
              button: "left",
              clickCount: 1,
              modifiers,
            });
        }
        return requests;
      },
      undefined,
    );
    expect(navigation).toEqual([
      ["rougier2014", "tab"],
      ["rougier2014", false],
    ]);
  });

  it("shows the entries of a hovered citation, lets the pointer reach them across the next citation or straight down from a line of a wrapped one, and shows the next one when the pointer stops there", async () => {
    const outcome = await obRun(
      vaultId,
      async ({ app: host, page }) => {
        const app = host as WalkthroughApp;
        const { observeFor, until } = page;
        await using cleanup = new AsyncDisposableStack();
        const file = cleanup.adopt(
          await app.vault.create(
            "Citation hover.md",
            "[@rougier2014; @ioannidis2005] on figures and trust.\n[@ioannidis2005] on trust.\n\n[@rougier2014] on two lines.\n",
          ),
          (file) => app.vault.delete(file),
        );
        const leaf = cleanup.adopt(app.workspace.getLeaf("tab"), (leaf) =>
          leaf.detach(),
        );
        await leaf.openFile(file, { state: { mode: "preview" } });
        app.workspace.setActiveLeaf(leaf, { focus: true });
        const view = leaf.view as MarkdownView;
        cleanup.defer(() => view.hoverPopover?.hide());
        const { debugger: pointer } = (
          require("@electron/remote") as WalkthroughRemote
        ).getCurrentWebContents();
        const moveTo = (x: number, y: number) =>
          pointer.sendCommand("Input.dispatchMouseEvent", {
            type: "mouseMoved",
            x,
            y,
          });
        let opened = false;
        let hovered: HTMLElement | null = null;
        let hovers = 0;
        const entriesOf = (hoverEl: HTMLElement) =>
          [
            ...hoverEl.querySelectorAll<HTMLElement>(
              ".zt-citation-popover-content [data-citation-popover-block]",
            ),
          ].map((block) => block.dataset.citationPopoverBlock ?? "");
        const first = await until(
          "the Citation Popover entries of the hovered citation",
          async () => {
            const popover = view.hoverPopover?.hoverEl.isConnected
              ? view.hoverPopover
              : null;
            if (!popover) {
              if (opened) {
                if (hovered?.isConnected)
                  throw new Error("The Citation Popover opened and hid itself");
                opened = false;
              }
              const citation =
                view.previewMode?.containerEl.querySelector<HTMLElement>(
                  ".zt-citation",
                );
              if (
                !citation?.textContent?.includes("Rougier") ||
                citation === hovered
              )
                return null;
              hovered = citation;
              hovers++;
              const box = [...citation.getClientRects()].at(-1)!;
              await moveTo(box.x + box.width / 2, box.y + box.height / 2);
              return null;
            }
            opened = true;
            return entriesOf(popover.hoverEl).length === 2 ? popover : null;
          },
          30_000,
        ).catch((error: unknown) => {
          throw new Error(
            `${error instanceof Error ? error.message : String(error)}; citation hovers: ${hovers}; citation: ${
              view.previewMode?.containerEl.querySelector(".zt-citation")
                ?.textContent ?? "none"
            }; popover: ${view.hoverPopover?.hoverEl.outerHTML.slice(0, 300) ?? "none"}`,
            { cause: error },
          );
        });
        const citations =
          view.previewMode.containerEl.querySelectorAll<HTMLElement>(
            ".zt-citation",
          );
        const from = citations[0]!.getBoundingClientRect();
        const next = citations[1]!.getBoundingClientRect();
        const card = first.hoverEl.getBoundingClientRect();
        const x = next.x + next.width / 2;
        const nextY = (next.top + Math.min(next.bottom, card.top)) / 2;
        const shown = () =>
          view.hoverPopover?.hoverEl.isConnected
            ? entriesOf(view.hoverPopover.hoverEl)
            : null;
        const uncaught: string[] = [];
        const collect = (event: ErrorEvent) => uncaught.push(event.message);
        window.addEventListener("error", collect);
        cleanup.defer(() => window.removeEventListener("error", collect));

        await moveTo(x, from.y + from.height / 2);
        if (!citations[1]!.contains(document.elementFromPoint(x, nextY)))
          throw new Error("The pointer does not cross the next citation");
        await moveTo(x, nextY);
        await moveTo(x, card.top + 20);
        await observeFor(700, "the first popover stays under the pointer");
        const reached = shown();

        await moveTo(x, from.y + from.height / 2);
        await moveTo(x, nextY);
        await until(
          "the Citation Popover of the next citation",
          () => shown()?.length === 1,
          5_000,
        );
        const stopped = shown();

        await moveTo(window.innerWidth - 20, window.innerHeight - 20);
        await until(
          "the Citation Popover to close",
          () => shown() === null,
          5_000,
        );
        document.body.style.setProperty("--popover-width", "120px");
        cleanup.defer(() => {
          document.body.style.removeProperty("--popover-width");
        });
        const wrapped = citations[2]!;
        wrapped.closest("p")!.style.textIndent = "calc(100% - 6em)";
        const firstLine = wrapped.getClientRects()[0]!;
        if (wrapped.getBoundingClientRect().height < firstLine.height * 2)
          throw new Error("The citation does not wrap");
        const lineX = firstLine.x + firstLine.width / 2;
        await moveTo(lineX, firstLine.y + firstLine.height / 2);
        await until(
          "the Citation Popover of the wrapped citation",
          () => shown()?.length === 1,
          5_000,
        );
        const below = view.hoverPopover!.hoverEl.getBoundingClientRect();
        if (lineX <= wrapped.getBoundingClientRect().left + below.width)
          throw new Error("The first line starts above the place of its last");
        await moveTo(lineX, below.top + 20);
        await observeFor(700, "the popover stays under the pointer");
        return { reached, stopped, straightDown: shown(), uncaught };
      },
      undefined,
      { timeoutMs: 60_000 },
    );

    expect(outcome).toEqual({
      reached: ["rougier2014", "ioannidis2005"],
      stopped: ["ioannidis2005"],
      straightDown: ["rougier2014"],
      uncaught: [],
    });
  });

  it("opens the notes of cited works from Reading view and Live Preview", async () => {
    const outcome = await obRun(
      vaultId,
      async ({ app: host, page }) => {
        const app = host as WalkthroughApp;
        const { until } = page;
        await using cleanup = new AsyncDisposableStack();
        const tab = app.plugins.plugins.zotlit.settingTab;
        for (const [key, value] of [
          ["citation.wikilink-citations", true],
          ["citation.open-as-links", false],
        ] as const) {
          const previous = tab.getControlValue(key);
          cleanup.defer(() => tab.setControlValue(key, previous));
          await tab.setControlValue(key, value);
        }
        const literatureNote = async (citekey: string, zoteroKey: string) =>
          cleanup.adopt(
            await app.vault.create(
              `${citekey}.md`,
              `---\nzotero-key: ${zoteroKey}\n---\nA literature note.\n`,
            ),
            (file) => app.vault.delete(file),
          );
        const rougier = await literatureNote("rougier2014", "DMRGRART");
        const ioannidis = await literatureNote("ioannidis2005", "DMIANART");
        const linked = cleanup.adopt(
          await app.vault.create("Linked in a citation.md", "A linked note.\n"),
          (file) => app.vault.delete(file),
        );
        const note = cleanup.adopt(
          await app.vault.create(
            "Citation gestures.md",
            [
              "One [@rougier2014].",
              "Two [@rougier2014; @ioannidis2005].",
              `Linked [see [[${linked.basename}]] @rougier2014].`,
              `Note [[${rougier.basename}]].`,
              "End",
            ].join("\n\n"),
          ),
          (file) => app.vault.delete(file),
        );
        const leaf = cleanup.adopt(app.workspace.getLeaf("tab"), (leaf) =>
          leaf.detach(),
        );
        const show = async (mode: "preview" | "source") => {
          await leaf.setViewState({
            type: "markdown",
            state: { file: note.path, mode, source: false },
            active: true,
          });
          app.workspace.setActiveLeaf(leaf, { focus: true });
          await page.activateLeafWindow(leaf);
          if (mode === "source") return;
          const { renderer } = (
            leaf.view as MarkdownView & {
              previewMode: {
                renderer: {
                  rendered: unknown[] | null;
                  renderedWidth: number;
                  previewEl: HTMLElement;
                };
              };
            }
          ).previewMode;
          // Obsidian takes the sections of a note out and draws them again when its tab is shown, so a press at this moment loses its click.
          await until(
            "the shown note to be drawn",
            () =>
              renderer.rendered === null &&
              renderer.renderedWidth === renderer.previewEl.offsetWidth,
            10_000,
          );
        };
        const view = () => leaf.view as MarkdownView;
        const paragraph = (start: string) =>
          [
            ...view().contentEl.querySelectorAll<HTMLElement>(
              view().getMode() === "preview"
                ? ".markdown-preview-view p"
                : ".cm-line",
            ),
          ].find((el) => el.textContent.startsWith(start));
        const drawn = (start: string, click: string, selector = "") =>
          until(`the citation of the paragraph ${start}`, () =>
            paragraph(start)?.querySelector<HTMLElement>(
              `[data-zt-click="${click}"] ${selector}`.trim(),
            ),
          );

        const names = new Map([
          [rougier.path, "rougier"],
          [ioannidis.path, "ioannidis"],
          [linked.path, "linked"],
        ]);
        let opened: string[] = [];
        const opens = app.workspace.on("file-open", (file) => {
          if (file && file !== note) opened.push(names.get(file.path)!);
        });
        cleanup.defer(() => app.workspace.offref(opens));
        const cdp = (
          require("@electron/remote") as WalkthroughRemote
        ).getCurrentWebContents().debugger;
        const click = async (el: HTMLElement, mod = false) => {
          el.scrollIntoView({ block: "center", behavior: "instant" });
          const box = el.getClientRects()[0]!;
          for (const type of ["mousePressed", "mouseReleased"])
            await cdp.sendCommand("Input.dispatchMouseEvent", {
              type,
              x: box.x + box.width / 2,
              y: box.y + box.height / 2,
              button: "left",
              clickCount: 1,
              modifiers: mod ? (process.platform === "darwin" ? 4 : 2) : 0,
            });
        };
        const openedByPlainClick: string[] = [];
        const clickInPlace = async (el: HTMLElement) => {
          const { workspace } = app;
          const openLinkText = workspace.openLinkText.bind(workspace);
          using _ = {
            [Symbol.dispose]: () =>
              Reflect.deleteProperty(workspace, "openLinkText"),
          };
          workspace.openLinkText = (linktext, ...rest) => {
            openedByPlainClick.push(linktext);
            return openLinkText(linktext, ...rest);
          };
          await click(el);
        };
        const followed = async (mode: "preview" | "source") => {
          await until("a cited note to open", () => opened.length > 0);
          const active = app.workspace.getMostRecentLeaf()!;
          const result = [
            ...opened,
            active === leaf ? "in the draft's tab" : "in a new tab",
          ];
          if (active !== leaf) active.detach();
          await show(mode);
          opened = [];
          return result;
        };

        const offered: string[][] = [];
        const menus = app.workspace.on(
          "zotlit:cited-works-menu",
          (_menu, { works }) => {
            offered.push(works.map(({ citekey }) => citekey));
          },
        );
        cleanup.defer(() => app.workspace.offref(menus));

        await show("preview");
        await clickInPlace(await drawn("Two", "none"));
        await clickInPlace(await drawn("Note", "none"));
        await click(await drawn("Note", "none"), true);
        const wikilink = await followed("preview");

        const two = await drawn("Two", "none");
        const menu = await page.menu("cited works", () => click(two, true));
        menu.press(menu.rows[1]!.label);
        const chosen = await followed("preview");

        await click(await drawn("Linked", "none", "a.internal-link"), true);
        const inner = await followed("preview");

        await tab.setControlValue("citation.open-as-links", true);
        await click(await drawn("One", "open"));
        const asLinks = await followed("preview");
        await tab.setControlValue("citation.open-as-links", false);

        await show("source");
        const { editor } = view();
        const toEnd = () => {
          editor.setCursor({ line: 8, ch: 3 });
          editor.focus();
        };
        toEnd();
        await clickInPlace(await drawn("Note", "edit"));
        await until(
          "the caret in the wikilink",
          () => editor.getCursor().line === 6,
        );
        toEnd();
        await click(await drawn("Note", "edit"), true);
        const editorWikilink = await followed("source");
        await tab.setControlValue("citation.open-as-links", true);
        toEnd();
        await click(await drawn("Note", "open"));
        const editorAsLinks = await followed("source");
        await tab.setControlValue("citation.open-as-links", false);

        toEnd();
        leaf.setPinned(true);
        await click(await drawn("Linked", "edit", "a.internal-link"));
        await until("the linked note to open", () => opened.length > 0);
        const caretAfterInner = editor.getCursor().line;
        const editorInner = await followed("source");

        return {
          offered,
          openedByPlainClick,
          reading: { wikilink, chosen, inner, asLinks },
          editor: {
            wikilink: editorWikilink,
            asLinks: editorAsLinks,
            inner: editorInner,
            caretAfterInner,
          },
        };
      },
      undefined,
      { timeoutMs: 90_000 },
    );

    expect(outcome).toEqual({
      offered: [["rougier2014", "ioannidis2005"]],
      openedByPlainClick: [],
      reading: {
        wikilink: ["rougier", "in a new tab"],
        chosen: ["ioannidis", "in a new tab"],
        inner: ["linked", "in a new tab"],
        asLinks: ["rougier", "in the draft's tab"],
      },
      editor: {
        wikilink: ["rougier", "in a new tab"],
        asLinks: ["rougier", "in the draft's tab"],
        inner: ["linked", "in a new tab"],
        caretAfterInner: 8,
      },
    });
  });

  it("previews a cited work where the pointer rests on its citation", async () => {
    const previews = await obRun(
      vaultId,
      async ({ app: host, page }) => {
        const app = host as WalkthroughApp;
        const { until } = page;
        await using cleanup = new AsyncDisposableStack();
        const tab = app.plugins.plugins.zotlit.settingTab;
        for (const [key, value] of [
          ["citation.wikilink-citations", true],
          ["citation.hover-action", "popover"],
        ] as const) {
          const previous = tab.getControlValue(key);
          cleanup.defer(() => tab.setControlValue(key, previous));
          await tab.setControlValue(key, value);
        }
        const rougier = cleanup.adopt(
          await app.vault.create(
            "rougier2014.md",
            "---\nzotero-key: DMRGRART\n---\nA literature note.\n",
          ),
          (file) => app.vault.delete(file),
        );
        const note = cleanup.adopt(
          await app.vault.create(
            "Citation previews.md",
            `One [@rougier2014].\n\nNote [[${rougier.basename}]].\n\nEnd`,
          ),
          (file) => app.vault.delete(file),
        );
        const leaf = cleanup.adopt(app.workspace.getLeaf("tab"), (leaf) =>
          leaf.detach(),
        );
        const show = async (state: { mode: string; source: boolean }) => {
          await leaf.setViewState({
            type: "markdown",
            state: { file: note.path, ...state },
            active: true,
          });
          app.workspace.setActiveLeaf(leaf, { focus: true });
          const view = leaf.view as MarkdownView;
          if (state.mode === "source")
            view.editor.setCursor({ line: 4, ch: 3 });
          return view;
        };
        const drawn = (view: MarkdownView, selector: string) =>
          until(`the drawn citation ${selector}`, () =>
            [...view.contentEl.querySelectorAll<HTMLElement>(selector)].find(
              (el) => el.checkVisibility(),
            ),
          );
        let holdsMod = false;
        const hover = (el: HTMLElement) => {
          const box = el.getClientRects()[0]!;
          el.dispatchEvent(
            new MouseEvent("mouseover", {
              clientX: box.x + box.width / 2,
              clientY: box.y + box.height / 2,
              bubbles: true,
              ctrlKey: holdsMod,
              metaKey: holdsMod,
              view: el.ownerDocument.defaultView,
            }),
          );
        };
        const preview = async <T>(
          view: MarkdownView,
          el: HTMLElement,
          read: (popover: HTMLElement) => T | null | undefined,
        ) => {
          hover(el);
          const shown = await until("the preview of the cited work", () => {
            const hoverEl = view.hoverPopover?.hoverEl;
            return hoverEl?.isConnected ? read(hoverEl) : null;
          });
          view.hoverPopover?.hide();
          await until(
            "the preview to close",
            () => !view.hoverPopover?.hoverEl.isConnected,
          );
          return shown;
        };
        const citekeys = (popover: HTMLElement) => {
          const blocks = [
            ...popover.querySelectorAll<HTMLElement>(
              "[data-citation-popover-block]",
            ),
          ].map((block) => block.dataset.citationPopoverBlock);
          return blocks.length > 0 ? blocks : null;
        };

        const reading = await show({ mode: "preview", source: false });
        const readingWikilink = await preview(
          reading,
          await drawn(reading, "a.internal-link[data-zt-click]"),
          citekeys,
        );
        const live = await show({ mode: "source", source: false });
        const liveWikilink = await preview(
          live,
          await drawn(live, "[draggable][data-zt-click]"),
          citekeys,
        );
        const source = await show({ mode: "source", source: true });
        const key = await drawn(source, ".cm-content .zt-citation-key");
        hover(key);
        await page.observeFor(
          600,
          "past the 300 ms open delay, a citation key in Source mode shows nothing until Mod is held",
        );
        const shownWithoutMod =
          source.hoverPopover?.hoverEl.isConnected ?? false;
        holdsMod = true;
        const sourceCitekey = await preview(source, key, citekeys);
        const asked: string[] = [];
        const hovers = app.workspace.on("hover-link", (link) => {
          const { source, linktext } = link as typeof link & {
            source: string;
            linktext: string;
          };
          if (source === "zotlit-citekey" && linktext === rougier.path)
            asked.push("rougier2014");
        });
        cleanup.defer(() => app.workspace.offref(hovers));
        await tab.setControlValue("citation.hover-action", "page-preview");
        const paged = await show({ mode: "preview", source: false });
        const pagePreview = await preview(
          paged,
          await drawn(paged, ".zt-citation"),
          () => asked.at(-1),
        );
        return {
          readingWikilink,
          liveWikilink,
          sourceCitekey,
          shownWithoutMod,
          pagePreview,
        };
      },
      undefined,
      { timeoutMs: 90_000 },
    );

    expect(previews).toEqual({
      readingWikilink: ["rougier2014"],
      liveWikilink: ["rougier2014"],
      sourceCitekey: ["rougier2014"],
      shownWithoutMod: false,
      pagePreview: "rougier2014",
    });
  });

  it("adds a group for literature notes, in the color of the theme, to the groups of the graph view", async () => {
    const m = await import("@zotlit/plugin-messages/messages.ts");
    const groups = await obRun(
      vaultId,
      async ({ app: host, page }, { addGroup }) => {
        const app = host as WalkthroughApp;
        const { press, until } = page;
        await using cleanup = new AsyncDisposableStack();
        const { graph } = app.internalPlugins.plugins;
        if (!graph.enabled) {
          await graph.enable();
          cleanup.defer(() => graph.disable());
        }
        document.body.style.setProperty(
          "--zt-graph-literature-note-color",
          "#123456",
        );
        cleanup.defer(() => {
          document.body.style.removeProperty(
            "--zt-graph-literature-note-color",
          );
        });
        const leaf = cleanup.adopt(app.workspace.getLeaf("tab"), (leaf) =>
          leaf.detach(),
        );
        await leaf.setViewState({ type: "graph", active: true });
        const control = (selector: string) =>
          leaf.view.containerEl.querySelector<HTMLElement>(selector);
        control(".graph-controls.is-close .mod-open")?.click();
        const section = ".mod-color-groups";
        press(control(`${section} .tree-item-self`), "Groups section");
        for (const matches of [
          () => true,
          (button: HTMLElement) => button.textContent === addGroup,
        ]) {
          const button = await until("a button of the Groups section", () =>
            [
              ...leaf.view.containerEl.querySelectorAll<HTMLElement>(
                `${section} button`,
              ),
            ].find(matches),
          );
          button.click();
        }
        return until("both groups", () => {
          const { options } = leaf.view.getState() as {
            options: {
              colorGroups: { query: string; color: { rgb: number } }[];
            };
          };
          return options.colorGroups.length > 1 && options.colorGroups;
        });
      },
      { addGroup: m.graph_citations_add_literature_notes_group() },
      { timeoutMs: 60_000 },
    );

    expect(groups).toHaveLength(2);
    expect(groups[0]).toMatchObject({ query: "" });
    expect(groups[1]).toEqual({
      query: '["zotero-key"]',
      color: { a: 1, rgb: 0x123456 },
    });
  });

  it("keeps citation suggestions for full words and inserts from both pickers", async () => {
    await obRunUntil(
      vaultId,
      async ({ zotlit }) => {
        return (
          await zotlit.services.itemLookup.search("researc", {
            limit: 5,
          })
        ).some((hit) => hit.item.key === "DMIANART");
      },
      undefined,
      { what: "the item lookup for researc to return item DMIANART" },
    );
    const results = await obRun(
      vaultId,
      async ({ app: host, zotlit, page }) => {
        const app = host as WalkthroughApp;

        const { waitFor } = page;
        await using cleanup = new AsyncDisposableStack();
        const previousLeaf = app.workspace.activeLeaf;
        cleanup.defer(() => {
          if (previousLeaf)
            app.workspace.setActiveLeaf(previousLeaf, { focus: true });
        });
        const file = cleanup.adopt(
          await app.vault.create("Citation full words.md", ""),
          (file) => app.vault.delete(file),
        );
        const leaf = cleanup.adopt(app.workspace.getLeaf("tab"), (leaf) =>
          leaf.detach(),
        );
        await leaf.openFile(file);
        app.workspace.setActiveLeaf(leaf, { focus: true });
        (leaf.view as MarkdownView).editor.focus();
        const suggest = app.workspace.editorSuggest.suggests.find(
          (s) => s.constructor.name === "CitationEditorSuggest",
        ) as WalkthroughCitationSuggest;
        cleanup.defer(() => suggest.close());
        const editor = (leaf.view as MarkdownView).editor,
          results = [];
        const order: string[] = [];
        const post: Worker["postMessage"] = Reflect.get(
          Worker.prototype,
          "postMessage",
        );
        cleanup.defer(() => {
          Worker.prototype.postMessage = post;
        });
        Worker.prototype.postMessage = function (
          this: Worker,
          message: unknown,
          ...rest: unknown[]
        ) {
          const request = (
            message as
              | [unknown, { tag?: string; payload?: { query?: string } }?]
              | null
          )?.[1];
          if (request?.tag === "SearchItems")
            order.push(`search ${request.payload?.query}`);
          return Reflect.apply(post, this, [message, ...rest]) as undefined;
        } as typeof post;
        const ask = suggest.getSuggestions.bind(suggest);
        cleanup.defer(() => {
          suggest.getSuggestions = ask;
        });
        suggest.getSuggestions = (context) => {
          order.push(`ask ${context.query}`);
          return ask(context);
        };
        const listed = (query: string) =>
          suggest.isOpen &&
          suggest.context?.query === query &&
          order.includes(`ask ${query}`) &&
          suggest.suggestEl.textContent.includes(
            "Why Most Published Research Findings Are False",
          );
        editor.cm.dispatch({
          changes: { from: 0, insert: "[@" },
          selection: { anchor: 2 },
          userEvent: "input.type",
        });
        await waitFor(() => listed(""), true, "Citation suggestions open");
        order.length = 0;
        for (const key of "find") page.input.sendKey(key, { char: true });
        await waitFor(
          () => listed("find"),
          true,
          "Citation suggestions after fast keys",
        );
        const fast = [...order];
        order.length = 0;
        const cdp = (
          require("@electron/remote") as typeof import("@electron/remote")
        ).getCurrentWebContents().debugger;
        for (const marked of ["i", "in", "ing"]) {
          await page.input.compose(cdp, marked);
          await waitFor(
            () =>
              listed(`find${marked}`) && order.includes(`search find${marked}`),
            true,
            `Citation suggestions for the marked text ${marked}`,
          );
        }
        await page.input.endComposition(cdp, "ings");
        await waitFor(
          () => listed("findings"),
          true,
          "Citation suggestions for the committed text",
        );
        const composed = [...order];
        for (const query of ["researc", "research", "finding", "findings"]) {
          const hits = await zotlit.services.itemLookup.search(query, {
            limit: 5,
          });
          const text = `[@${query}`;
          editor.cm.dispatch({
            changes: {
              from: 0,
              to: editor.cm.state.doc.length,
              insert: text,
            },
            selection: { anchor: text.length },
            userEvent: "input.type",
          });
          await waitFor(
            () =>
              suggest.isOpen &&
              suggest.context?.query === query &&
              suggest.suggestEl.textContent.includes(
                "Why Most Published Research Findings Are False",
              ),
            true,
            `Citation suggestions for ${query}`,
          );
          results.push({
            query,
            found: hits.some((hit) => hit.item.key === "DMIANART"),
          });
        }
        const fields = (
          await zotlit.services.itemLookup.search("findings", { limit: 5 })
        ).find((hit) => hit.item.key === "DMIANART")!.item.fields;
        const key = "citationKey" in fields ? fields.citationKey : null;
        const row = [
          ...suggest.suggestEl.querySelectorAll<HTMLElement>(
            ".suggestion-item",
          ),
        ].find((el) =>
          el.textContent.includes(
            "Why Most Published Research Findings Are False",
          ),
        )!;
        row.dispatchEvent(new MouseEvent("click", { bubbles: true }));
        await waitFor(
          () =>
            editor.getValue().includes(`@${key}`) &&
            !editor.getValue().includes("[@findings"),
          true,
          "Inline citation inserted",
        );
        const inline = editor.getValue();
        editor.setCursor(editor.offsetToPos(inline.length));
        app.commands.executeCommandById("zotlit:insert-citation");
        await waitFor(
          () => !!activeDocument.querySelector(".prompt-input"),
          true,
          "Insert citation modal",
        );
        const input =
          activeDocument.querySelector<HTMLInputElement>(".prompt-input")!;
        input.value = "findings";
        input.dispatchEvent(new Event("input", { bubbles: true }));
        const result = () =>
          activeDocument.querySelector<HTMLElement>(
            '.prompt-results [data-indexed-key="DMIANART"]',
          );
        await waitFor(() => !!result(), true, "Modal citation result");
        result()!.dispatchEvent(new MouseEvent("click", { bubbles: true }));
        await waitFor(
          () =>
            editor.getValue().length > inline.length &&
            editor.getValue().split(`@${key}`).length === 3,
          true,
          "Modal citation inserted",
        );
        const inserted = editor.getValue();
        editor.setCursor(editor.offsetToPos(inserted.length));
        app.commands.executeCommandById("zotlit:insert-citation");
        const reopened = await page.until("the citation modal again", () =>
          activeDocument.querySelector<HTMLInputElement>(".prompt-input"),
        );
        reopened.value = "findings";
        reopened.dispatchEvent(new Event("input", { bubbles: true }));
        await page.until("the work as the highlighted suggestion", () =>
          activeDocument.querySelector(
            '.prompt-results .is-selected[data-indexed-key="DMIANART"], .prompt-results .is-selected [data-indexed-key="DMIANART"]',
          ),
        );
        page.input.sendKey("Enter", { modifiers: ["shift"] });
        await page.until(
          "the alternate citation",
          () => editor.getValue().length > inserted.length,
        );
        const alternate = editor.getValue().slice(inserted.length).trim();
        await (leaf.view as MarkdownView).save();
        return { results, inline, inserted, alternate, key, fast, composed };
      },
      undefined,
    );
    expect(results.results).toEqual(
      ["researc", "research", "finding", "findings"].map((query) => ({
        query,
        found: true,
      })),
    );
    expect(results.fast.filter((step) => step.startsWith("search"))).toEqual([
      "search f",
      "search fi",
      "search fin",
      "search find",
    ]);
    expect(results.fast.indexOf("search find")).toBeLessThan(
      results.fast.indexOf("ask find"),
    );
    for (const marked of ["findi", "findin", "finding"])
      expect(results.composed.indexOf(`ask ${marked}`)).toBeLessThan(
        results.composed.indexOf(`search ${marked}`),
      );
    expect(
      results.composed.filter((step) => step === "search findings"),
    ).toHaveLength(1);
    expect(results.composed.indexOf("search findings")).toBeLessThan(
      results.composed.indexOf("ask findings"),
    );
    expect(results.inline).toContain(`@${results.key}`);
    expect(results.inserted.split(`@${results.key}`)).toHaveLength(3);
    expect(results.alternate).toBe(`@${results.key}`);
  });

  it("keeps the citation suggester closed while entering a page locator", async () => {
    await obRun(
      vaultId,
      async ({ app: host, page }) => {
        const app = host as WalkthroughApp;

        const file = await app.vault.create("Citation locator.md", "");
        const leaf = app.workspace.getLeaf("tab");
        await leaf.openFile(file);
        app.workspace.setActiveLeaf(leaf, { focus: true });
        await page.activateLeafWindow(leaf);
        (leaf.view as MarkdownView).editor.focus();
        await (require("@electron/remote") as WalkthroughRemote)
          .getCurrentWebContents()
          .debugger.sendCommand("Input.insertText", { text: "[@ten" });
      },
      undefined,
    );

    await obRunUntil(
      vaultId,
      async ({ app: host }) => {
        const app = host as WalkthroughApp;

        return (
          (
            app.workspace.editorSuggest.suggests.find(
              (suggest) => suggest.constructor.name === "CitationEditorSuggest",
            ) as WalkthroughCitationSuggest
          ).isOpen &&
          app.workspace.editorSuggest.suggests
            .find(
              (suggest) => suggest.constructor.name === "CitationEditorSuggest",
            )!
            .suggestEl.textContent.includes(
              "Ten Simple Rules for Better Figures",
            )
        );
      },
      undefined,
      {
        what: "the citation suggester to be open listing Ten Simple Rules for Better Figures",
      },
    );
    await obRun(
      vaultId,
      async ({ page }) => {
        const { pressKey } = page;
        const debugger_ = (
          (activeWindow as Window & { require: NodeJS.Require }).require(
            "@electron/remote",
          ) as WalkthroughRemote
        ).getCurrentWebContents().debugger;
        await pressKey(debugger_, "Enter", 13);
      },
      undefined,
    );

    await obRunUntil(
      vaultId,
      async ({ page }) => {
        return page
          .leavesOfType("markdown")
          .find((leaf) => leaf.view.file?.path === "Citation locator.md")!
          .view.editor.getValue();
      },
      undefined,
      {
        ready: (value) => value === "[@rougier2014]",
        what: "the Citation locator note text to read [@rougier2014]",
      },
    );
    const result = await obRun(
      vaultId,
      async ({ app: host, page }) => {
        const app = host as WalkthroughApp;

        const { pressKey } = page;
        const debugger_ = (
          require("@electron/remote") as WalkthroughRemote
        ).getCurrentWebContents().debugger;
        const editor = page
            .leavesOfType("markdown")
            .find((leaf) => leaf.view.file?.path === "Citation locator.md")!
            .view.editor,
          suggest = app.workspace.editorSuggest.suggests.find(
            (suggest) => suggest.constructor.name === "CitationEditorSuggest",
          ) as WalkthroughCitationSuggest,
          manager = app.workspace.editorSuggest;
        // oxlint-disable-next-line typescript/unbound-method -- the original method is replaced for the test and restored by identity
        const originalTrigger = manager.trigger,
          // oxlint-disable-next-line typescript/unbound-method -- the original method is replaced for the test and restored by identity
          originalShow = suggest.showSuggestions,
          // oxlint-disable-next-line typescript/unbound-method -- the original method is replaced for the test and restored by identity
          originalClose = suggest.close;
        const updated = Promise.withResolvers<void>();
        using hooks = new DisposableStack();
        hooks.defer(() => {
          manager.trigger = originalTrigger;
          suggest.showSuggestions = originalShow;
          suggest.close = originalClose;
        });
        hooks.adopt(
          setTimeout(
            () =>
              updated.reject(
                new Error("Native citation suggestion update did not finish"),
              ),
            5000,
          ),
          clearTimeout,
        );
        let triggering = false,
          shown = false;
        const entered = () =>
          editor.getValue() === "[@rougier2014, p]" &&
          editor.getCursor().ch === 16;
        manager.trigger = new Proxy(originalTrigger, {
          apply(
            target,
            receiver: NonNullable<typeof manager>,
            args: Parameters<typeof originalTrigger>,
          ) {
            const relevant = args[0] === editor && entered();
            if (relevant) triggering = true;
            const result = Reflect.apply(target, receiver, args);
            if (relevant) {
              triggering = false;
              if (suggest.context === null || shown) updated.resolve();
            }
            return result;
          },
        });
        suggest.close = new Proxy(originalClose, {
          apply(
            target,
            receiver: NonNullable<typeof suggest>,
            args: Parameters<typeof originalClose>,
          ) {
            const result = Reflect.apply(target, receiver, args);
            if (entered()) updated.resolve();
            return result;
          },
        });
        suggest.showSuggestions = new Proxy(originalShow, {
          apply(
            target,
            receiver: NonNullable<typeof suggest>,
            args: Parameters<typeof originalShow>,
          ) {
            const result = Reflect.apply(target, receiver, args);
            if (entered() && suggest.context?.query === "rougier2014, p") {
              shown = true;
              if (!triggering) updated.resolve();
            }
            return result;
          },
        });
        await pressKey(debugger_, "ArrowLeft", 37);
        await debugger_.sendCommand("Input.insertText", { text: ", p" });
        await updated.promise;
        const open = suggest.isOpen,
          before = editor.getValue();
        await pressKey(debugger_, "Enter", 13);
        return { open, before, after: editor.getValue() };
      },
      undefined,
    );
    expect(result.before).toBe("[@rougier2014, p]");
    expect(result.open).toBe(false);
    expect(result.after).toContain(", p");
  });

  it("refreshes and closes citation settings without cleanup errors", async () => {
    const result = await obRun(
      vaultId,
      async ({ app: host, page }) => {
        const app = host as WalkthroughApp;

        const { press, waitFor } = page;
        app.setting.close();
        const tab = app.plugins.plugins.zotlit.settingTab;
        const controls = [
          ["Pandoc citations", "citation.pandoc-citations"],
          ["Wikilink citations", "citation.wikilink-citations"],
        ] as const;
        const previous = controls.map(([, key]) => tab.getControlValue(key));
        const popout = app.vault.getConfig("settingsPopoutWindow");
        const originalError = console.error;
        const errors: string[] = [];
        await using restore = new AsyncDisposableStack();
        restore.defer(async () => {
          app.setting.close();
          console.error = originalError;
          for (let i = 0; i < controls.length; i++)
            await tab.setControlValue(controls[i]![1], previous[i]);
          app.vault.setConfig("settingsPopoutWindow", popout);
        });
        console.error = (...args: unknown[]) => {
          errors.push(
            args
              .map((value) =>
                value instanceof Error ? value.message : String(value),
              )
              .join(" "),
          );
          originalError(...args);
        };
        app.vault.setConfig("settingsPopoutWindow", false);
        app.setting.open();
        app.setting.openTabById("zotlit");
        const row = (name: string) =>
          Array.from(
            app.setting.containerEl.querySelectorAll<HTMLElement>(
              ".setting-item",
            ),
          ).find(
            (el) =>
              el.querySelector<HTMLElement>(".setting-item-name")
                ?.textContent === name,
          );
        press(row("Citations"), "Citations");
        const changed = [];
        for (const [name, key] of controls) {
          const initial = tab.getControlValue(key);
          for (const expected of [!initial, initial]) {
            const tutorialButton = row(
              "Pandoc citation workflow",
            )!.querySelector<HTMLButtonElement>("button");
            press(
              row(name)!.querySelector<HTMLElement>(".checkbox-container"),
              name,
            );
            await waitFor(
              () => ({
                value: tab.getControlValue(key),
                refreshed:
                  row(
                    "Pandoc citation workflow",
                  )!.querySelector<HTMLButtonElement>("button") !==
                  tutorialButton,
              }),
              { value: expected, refreshed: true },
              "Citation settings refresh",
            );
            changed.push(tab.getControlValue(key) === expected);
          }
        }
        app.setting.close();
        return { changed, errors };
      },
      undefined,
    );
    expect(result.changed).toEqual([true, true, true, true]);
    expect(result.errors).toEqual([]);
  });

  it("updates the active literature note from its editor, title, and Properties", async () => {
    const initial =
      "---\nzotero-key: DMRGRART\n---\n%%zt-managed%%\nstale\n%%/zt-managed%%";
    await obRun(
      vaultId,
      async ({ app: host }, { initial }) => {
        const app = host as WalkthroughApp;

        const file = await app.vault.create("Focus update.md", initial);
        const leaf = app.workspace.getLeaf("tab");
        await leaf.openFile(file, { state: { mode: "source", source: false } });
        app.workspace.setActiveLeaf(leaf, { focus: true });
      },
      { initial },
    );
    await obRunUntil(
      vaultId,
      async ({ app: host }) => {
        const app = host as WalkthroughApp;

        return (
          app.metadataCache.getFileCache(
            app.vault.getFileByPath("Focus update.md")!,
          )?.frontmatter?.["zotero-key"] === "DMRGRART"
        );
      },
      undefined,
      { what: "the Focus update note frontmatter zotero-key to be DMRGRART" },
    );
    for (const selector of [
      ".cm-content",
      ".inline-title",
      ".metadata-property-key-input",
    ]) {
      const result = await obRun(
        vaultId,
        async ({ app: host, page }, { selector }) => {
          const app = host as WalkthroughApp;

          const { waitFor } = page;
          const view = app.workspace.getActiveFileView() as MarkdownView,
            editor = view.editor;
          editor.setValue(
            editor
              .getValue()
              .replace(
                "%%zt-managed%%",
                "%%zt-managed%%\nFOCUS_UPDATE_SENTINEL",
              ),
          );
          const target = view.containerEl.querySelector<HTMLElement>(selector);
          if (!target) throw Error("Missing focus target");
          target.focus();
          const focused = target === target.ownerDocument.activeElement;
          const accepted =
            app.commands.executeCommandById("zotlit:update-note");
          await waitFor(
            () => editor.getValue().includes("FOCUS_UPDATE_SENTINEL"),
            false,
            "Literature note update",
          );
          return {
            focused,
            accepted,
            updated: !editor.getValue().includes("FOCUS_UPDATE_SENTINEL"),
          };
        },
        { selector },
      );
      expect(result, selector).toEqual({
        focused: true,
        accepted: true,
        updated: true,
      });
    }
  });

  it("keeps the viewport and unsaved writing when an update replaces multiple callouts", async () => {
    await using cleanup = new AsyncDisposableStack();
    cleanup.defer(async () => {
      await obRun(
        vaultId,
        async ({ zotlit }) => {
          await zotlit.services.bridge.runPromise(
            zotlit.services.profile.restoreDefault,
          );
        },
        undefined,
      );
    });
    await useListingProfile(vaultId, { restore: true });
    const notePath = "Scroll update.md";
    const source =
      "---\nzotero-key: DMRGRART\n---\n%%zt-managed%%\nstale\n%%/zt-managed%%\n";
    await obRun(
      vaultId,
      async ({ app: host, page }, { notePath, fileContent }) => {
        const app = host as WalkthroughApp;

        const file = await app.vault.create(notePath, fileContent);
        const leaf = app.workspace.getLeaf("tab");
        await leaf.openFile(file, { state: { mode: "source", source: false } });
        app.workspace.setActiveLeaf(leaf, { focus: true });
        await page.activateLeafWindow(leaf);
      },
      { notePath, fileContent: source },
    );
    await obRunUntil(
      vaultId,
      async ({ app: host }, { notePath }) => {
        const app = host as WalkthroughApp;

        return (
          app.metadataCache.getFileCache(app.vault.getFileByPath(notePath)!)
            ?.frontmatter?.["zotero-key"] === "DMRGRART"
        );
      },
      { notePath },
      { what: "the updated note frontmatter zotero-key to be DMRGRART" },
    );
    await obRun(
      vaultId,
      async ({ app: host }) => {
        const app = host as WalkthroughApp;

        app.commands.executeCommandById("zotlit:update-note");
      },
      undefined,
    );

    await obRunUntil(
      vaultId,
      async ({ page }, { notePath }) => {
        return (
          page
            .leavesOfType("markdown")
            .find((leaf) => leaf.view.file?.path === notePath)!
            .view.editor.getValue()
            .split("[!note]").length > 2
        );
      },
      { notePath },
      { what: "the editor in the note to hold more than two [!note] callouts" },
    );
    const result = await obRun(
      vaultId,
      async ({ app: host, page }, { notePath }) => {
        const app = host as WalkthroughApp;

        const { measure, waitFor } = page;
        const view = page
            .leavesOfType("markdown")
            .find((leaf) => leaf.view.file?.path === notePath)!.view,
          editor = view.editor,
          cm = editor.cm;
        let changed = 0;
        const edited = `${editor.getValue().replaceAll("[!note]", () => (++changed <= 2 ? "[!quote]" : "[!note]"))}\nUnsaved researcher text.`;
        editor.setValue(edited);
        editor.setCursor({ line: 7, ch: 0 });
        await measure(cm);
        editor.scrollTo(null, 600);
        await measure(cm);
        const before = {
          top: cm.scrollDOM.scrollTop,
          height: cm.scrollDOM.scrollHeight,
          cursor: editor.getCursor(),
        };
        const accepted = app.commands.executeCommandById("zotlit:update-note");
        await waitFor(
          () => editor.getValue().includes("[!quote]"),
          false,
          "Updated callouts",
        );
        await measure(cm);
        const after = {
          top: cm.scrollDOM.scrollTop,
          height: cm.scrollDOM.scrollHeight,
          cursor: editor.getCursor(),
        };
        const updated = editor.getValue();
        editor.undo();
        const undoMatches = editor.getValue() === edited;
        editor.redo();
        const redoMatches = editor.getValue() === updated;
        return {
          accepted,
          before,
          after,
          undoMatches,
          redoMatches,
          updated: !updated.includes("[!quote]"),
          unsaved: updated.includes("Unsaved researcher text."),
        };
      },
      { notePath },
    );
    expect(result.accepted).toBe(true);
    expect(result.updated).toBe(true);
    expect(result.unsaved).toBe(true);
    expect(result.undoMatches).toBe(true);
    expect(result.redoMatches).toBe(true);
    expect(result.before.top).toBe(600);
    expect(result.after.cursor).toEqual(result.before.cursor);
    expect(result.after.height).toBe(result.before.height);
    expect(Math.abs(result.after.top - result.before.top)).toBeLessThan(2);
    await obRunUntil(
      vaultId,
      async ({ app: host }, { notePath }) => {
        const app = host as WalkthroughApp;

        return (
          await app.vault.read(app.vault.getFileByPath(notePath)!)
        ).includes("Unsaved researcher text.");
      },
      { notePath },
      { what: "the note file on disk to keep the unsaved researcher text" },
    );
  });

  it("updates Explorer template actions when JavaScript permission changes", async () => {
    const result = await obRun(vaultId, async ({ app: host, zotlit, page }) => {
      const app = host as WalkthroughApp;
      const { waitFor } = page;
      const services = zotlit.services;
      const template = (await services.runtime.context()).mapUnsafe.get(
        "zotlit/template/Template",
      ) as import("@zotlit/plugin-kernel/effect.ts").Context.Service.Shape<
        typeof import("@zotlit/notes/obsidian/template/service.ts").Template
      >;
      const setPermission = (enabled: boolean) =>
        services.bridge.runPromise(
          template.setJavascriptTemplatesEnabled(enabled),
        );
      await using cleanup = new AsyncDisposableStack();
      const previous = services.bridge.runSync(
        template.javascriptTemplatesEnabled,
      );
      cleanup.defer(() => setPermission(previous));
      for (const leaf of app.workspace.getLeavesOfType(
        "zotlit-template-data-explorer",
      ))
        leaf.detach();
      const leaf = cleanup.adopt(app.workspace.getLeaf("tab"), (leaf) =>
        leaf.detach(),
      );
      await setPermission(false);
      await leaf.setViewState({
        type: "zotlit-template-data-explorer",
        active: true,
        state: { itemIndexedKey: "DMRGRART", root: "note" },
      });
      const element = (leaf.view as ItemView).contentEl;
      const button = () =>
        element.querySelector<HTMLElement>('[aria-label="Template actions"]');
      await waitFor(() => !!button(), true, "Explorer field actions");
      const labels = async () => {
        const menu = await page.menu("Explorer menu", () => button()!.click());
        await menu.close();
        return menu.rows.map((row) => row.label);
      };
      const disabled = await labels();
      await setPermission(true);
      const enabled = await page.until(
        "Eta actions after permission",
        async () => {
          const shown = await labels();
          return shown.includes("Eta") ? shown : null;
        },
        5000,
      );
      await setPermission(false);
      const revoked = await page.until(
        "Liquid actions after permission is removed",
        async () => {
          const shown = await labels();
          return shown.length > 0 && !shown.includes("Eta") ? shown : null;
        },
        5000,
      );
      return { disabled, enabled, revoked };
    });
    expect(result.disabled).not.toContain("Eta");
    expect(result.enabled).toEqual(expect.arrayContaining(["Liquid", "Eta"]));
    expect(result.revoked).toEqual(result.disabled);
  });

  it("names the JavaScript setting for an Eta partial, and previews the partial once the setting is on", async () => {
    const result = await obRun(
      vaultId,
      async ({ app: host, zotlit, page }) => {
        const app = host as WalkthroughApp;
        const { services } = zotlit;
        const template = (await services.runtime.context()).mapUnsafe.get(
          "zotlit/template/Template",
        ) as import("@zotlit/plugin-kernel/effect.ts").Context.Service.Shape<
          typeof import("@zotlit/notes/obsidian/template/service.ts").Template
        >;
        const setPermission = (enabled: boolean) =>
          services.bridge.runPromise(
            template.setJavascriptTemplatesEnabled(enabled),
          );
        await using cleanup = new AsyncDisposableStack();
        const previous = services.bridge.runSync(
          template.javascriptTemplatesEnabled,
        );
        cleanup.defer(() => setPermission(previous));
        await setPermission(false);
        const create = async (path: string, source: string) =>
          cleanup.adopt(await app.vault.create(path, source), (file) =>
            app.vault.delete(file),
          );
        const partialPath = "templates/zotlit-partial.eta-lines.md";
        await create(
          partialPath,
          "---\nlanguage: eta\n---\nEta title: <%= zt.title %>",
        );
        await page.until("the partial that the setting holds back", () =>
          services.bridge.runSync(template.inertEtaFiles).has("eta-lines"),
        );
        const profile = await create(
          "templates/Calls an Eta partial.md",
          `---
id: rp5Cx2Ok7Qv9
name: Calls an Eta partial
version: 1.0.0
contract: 3
filename: paper
---
{% render "eta-lines" with zt as zt %}
--- zotlit:annotation ---
Annotation.`,
        );
        const leaf = cleanup.adopt(app.workspace.getLeaf("tab"), (tab) =>
          tab.detach(),
        );
        await leaf.setViewState({
          type: "zotlit-template-workbench",
          active: true,
          state: { file: profile.path, itemIndexedKey: "DMRGRART" },
        });
        await app.workspace.revealLeaf(leaf);
        const view = await page.until("the Workbench of the profile", () =>
          page.workbench({ path: profile.path }),
        );
        const preview = () =>
          view.registry.get(view.workbench.scheduler.state).result;
        const problem = await page.until(
          "the problem of the partial",
          () => preview()?.diagnostics[0],
          20_000,
        );
        await setPermission(true);
        const body = await page.until(
          "the preview after permission",
          () => preview()?.creationBody ?? null,
          20_000,
        );
        return {
          code: problem.code,
          name: problem.params?.name,
          namesTheFile: problem.message?.includes(partialPath) ?? false,
          called: problem.callSite !== undefined,
          body,
        };
      },
      undefined,
      { timeoutMs: 60_000 },
    );
    expect(result).toMatchObject({
      code: "javascript-templates-off",
      name: "eta-lines",
      namesTheFile: true,
      called: true,
    });
    expect(result.body).toContain("Eta title: ");
  });

  it.each(["built-in", "customized"])(
    "opens the %s template in its popout without displaying a main-window Workbench tab",
    async (kind) => {
      const notePath = `Popout ${kind}.md`;
      await obRun(
        vaultId,
        async ({ app: host, zotlit }, { kind, notePath }) => {
          const app = host as WalkthroughApp;

          for (const type of [
            "zotlit-template-workbench",
            "zotlit-template-data-explorer",
          ])
            for (const leaf of app.workspace.getLeavesOfType(type))
              leaf.detach();
          const { bridge, profile } = zotlit.services;
          if (kind === "built-in")
            await bridge.runPromise(profile.restoreDefault);
          else await bridge.runPromise(profile.materializeDefault);
          const file = await app.vault.create(
            notePath,
            "---\nzotero-key: DMRGRART\n---\n# Popout",
          );
          const leaf = app.workspace.getLeaf("tab");
          await leaf.openFile(file);
          app.workspace.setActiveLeaf(leaf, { focus: true });
        },
        { kind, notePath },
      );
      await obRunUntil(
        vaultId,
        async ({ app: host }, { notePath }) => {
          const app = host as WalkthroughApp;

          return (
            app.metadataCache.getFileCache(app.vault.getFileByPath(notePath)!)
              ?.frontmatter?.["zotero-key"] === "DMRGRART"
          );
        },
        { notePath },
        {
          what: "the note frontmatter zotero-key to be DMRGRART before the preview check",
        },
      );
      const result = await withWorkbenchSurfaces(
        vaultId,
        obRun(
          vaultId,
          async ({ app: host, zotlit, page }) => {
            const app = host as WalkthroughApp;

            const { waitFor } = page;
            const editors = () =>
              page.leavesOfType("zotlit-template-workbench");
            let mainSamples = 0;
            const sample = () => {
              for (const leaf of editors()) {
                const el = leaf.view.containerEl;
                if (
                  el.ownerDocument === document &&
                  el.isConnected &&
                  el.getBoundingClientRect().width > 0
                )
                  mainSamples++;
              }
            };
            using resources = new DisposableStack();
            const observer = resources.adopt(
              new MutationObserver(sample),
              (value) => value.disconnect(),
            );
            observer.observe(document.body, { childList: true, subtree: true });
            resources.adopt(setInterval(sample, 10), clearInterval);
            const accepted = app.commands.executeCommandById(
              "zotlit:open-template-workbench",
            );
            const ready = () =>
              editors().some(
                (leaf) =>
                  leaf.view.file &&
                  leaf.view.containerEl.ownerDocument !== document,
              ) && editors().some((leaf) => !!page.previewPanel(leaf.view));
            await waitFor(
              ready,
              true,
              "Template Workbench with its Preview panel",
            );
            sample();
            return {
              accepted,
              ready: ready(),
              mainSamples,
              customized:
                app.vault.getFileByPath(
                  zotlit.services.bridge.runSync(
                    zotlit.services.profile.defaultDocumentPath,
                  ),
                ) != null,
            };
          },
          undefined,
        ),
      );
      expect(result).toEqual({
        accepted: true,
        ready: true,
        mainSamples: 0,
        customized: true,
      });
      await obRunUntil(
        vaultId,
        async ({ page }) => {
          const el = page.previewPanel(
            page.leavesOfType("zotlit-template-workbench")[0]?.view,
          );
          return (
            !!el?.querySelector<HTMLElement>(
              "[data-zotlit-draft] [data-query-placeholder] [data-query-placeholder-view]",
            ) &&
            !el.querySelector<HTMLElement>(
              "[data-zotlit-draft] [data-query-placeholder-problem]",
            ) &&
            !el.querySelector<HTMLElement>(
              '[data-zotlit-draft] [role="toolbar"]',
            )
          );
        },
        undefined,
        {
          what: "the note preview to show the Query Block placeholder with its view, no problem, and no draft toolbar",
        },
      );
    },
  );

  it("finds a paper in Choose item and previews its callouts in the workbench", async () => {
    const m = await import("@zotlit/plugin-messages/messages.ts");
    const original = await obRun(
      vaultId,
      async ({ app: host, zotlit }) => {
        const app = host as WalkthroughApp;

        const { bridge, profile } = zotlit.services;
        await bridge.runPromise(profile.materializeDefault);
        return await app.vault.read(
          app.vault.getFileByPath(bridge.runSync(profile.defaultDocumentPath))!,
        );
      },
      undefined,
    );
    await using cleanup = new AsyncDisposableStack();
    cleanup.defer(async () => {
      await obRun(
        vaultId,
        async ({ app: host, zotlit }, { original }) => {
          const app = host as WalkthroughApp;

          const { bridge, profile } = zotlit.services;
          await app.vault.modify(
            app.vault.getFileByPath(
              bridge.runSync(profile.defaultDocumentPath),
            )!,
            original,
          );
        },
        { original },
      );
    });
    await obRun(
      vaultId,
      async ({ app: host, zotlit, page }) => {
        const app = host as WalkthroughApp;

        const { bridge, profile } = zotlit.services;
        const file = app.vault.getFileByPath(
          bridge.runSync(profile.defaultDocumentPath),
        )!;
        const source = await app.vault.read(file);
        const listed = page.listAnnotations(source);
        await app.vault.modify(file, listed);
        const leaf = app.workspace.getLeaf("tab");
        await leaf.openFile(
          app.vault.getFileByPath(bridge.runSync(profile.defaultDocumentPath))!,
        );
        app.workspace.setActiveLeaf(leaf, { focus: true });
        app.commands.executeCommandById("zotlit:open-template-workbench");
      },
      undefined,
    );

    await obRunUntil(
      vaultId,
      async ({ zotlit, page }, { label }) => {
        const { press } = page;
        const view = page
          .leavesOfType("zotlit-template-workbench")
          .find(
            (leaf) =>
              leaf.view.file?.path ===
              zotlit.services.bridge.runSync(
                zotlit.services.profile.defaultDocumentPath,
              ),
          )?.view;
        const doc = view?.contentEl?.ownerDocument;
        const ready = doc && doc !== document && !!page.previewPanel(view);
        const trigger =
          ready === true
            ? Array.from(
                page.itemRow(view)?.querySelectorAll("button") ?? [],
              ).find((button) => button.textContent.trim() === label)
            : undefined;
        if (trigger == null) return false;
        press(trigger, "Choose item");
        return true;
      },
      { label: m.workbench_choose_item() },
      {
        what: "the Choose item trigger to appear once the workbench shows its Preview panel",
      },
    );

    await obRunUntil(
      vaultId,
      async ({ zotlit, page }) => {
        const input = page
          .leavesOfType("zotlit-template-workbench")
          .find(
            (leaf) =>
              leaf.view.file?.path ===
              zotlit.services.bridge.runSync(
                zotlit.services.profile.defaultDocumentPath,
              ),
          )
          ?.view?.contentEl?.ownerDocument.querySelector<HTMLElement>(".prompt")
          ?.querySelector<HTMLInputElement>("input");
        if (!input) return false;
        input.value = "rougier";
        input.dispatchEvent(
          new input.ownerDocument.defaultView!.Event("input", {
            bubbles: true,
          }),
        );
        return true;
      },
      undefined,
      {
        what: "the Choose item search input in the workbench to appear",
      },
    );

    await obRunUntil(
      vaultId,
      async ({ zotlit, page }) => {
        const { press } = page;
        const row = Array.from(
          page
            .leavesOfType("zotlit-template-workbench")
            .find(
              (leaf) =>
                leaf.view.file?.path ===
                zotlit.services.bridge.runSync(
                  zotlit.services.profile.defaultDocumentPath,
                ),
            )
            ?.view?.contentEl?.ownerDocument.querySelector<HTMLElement>(
              ".prompt",
            )
            ?.querySelectorAll<HTMLElement>(".suggestion-item") ?? [],
        ).find(
          (row) =>
            !row.closest("[aria-busy]") &&
            row.textContent.includes("Ten Simple Rules for Better Figures"),
        );
        if (!row) return false;
        row.dispatchEvent(
          new row.ownerDocument.defaultView!.MouseEvent("mousemove", {
            bubbles: true,
          }),
        );
        press(row, "search result");
        return true;
      },
      undefined,
      {
        what: "the Ten Simple Rules result row in Choose item to settle out of aria-busy",
      },
    );

    await obRunUntil(
      vaultId,
      async ({ zotlit, page }) => {
        const panel = page.previewPanel(
          page
            .leavesOfType("zotlit-template-workbench")
            .find(
              (leaf) =>
                leaf.view.file?.path ===
                zotlit.services.bridge.runSync(
                  zotlit.services.profile.defaultDocumentPath,
                ),
            )?.view,
        );
        return (
          (panel?.querySelectorAll<HTMLElement>(".callout").length ?? 0) > 0 &&
          !panel?.querySelector<HTMLElement>("[data-zotlit-preview-pending]")
        );
      },
      undefined,
      {
        what: "the Preview panel of the workbench to render callouts with no pending preview",
      },
    );
  });
  it("stores a typed property rule and note name that YAML has to quote as the text the reader typed", async () => {
    const m = await import("@zotlit/plugin-messages/messages.ts");
    const rule = 'zt.creators | map: "fullName"';
    const name = "{{ zt.title | replace: ':', '-' }}";
    const result = await obRun(
      vaultId,
      async (
        { app: host, zotlit, page },
        {
          propertiesTab,
          ruleText,
          storedRule,
          nameAndFolderTab,
          filenameLabel,
          nameText,
          storedName,
        },
      ) => {
        const app = host as WalkthroughApp;

        const { press, until, waitFor } = page;
        await using cleanup = new AsyncDisposableStack();
        const { bridge, profile } = zotlit.services;
        await bridge.runPromise(profile.materializeDefault);
        const file = app.vault.getFileByPath(
          bridge.runSync(profile.defaultDocumentPath),
        )!;
        const original = await app.vault.read(file);
        cleanup.defer(async () => {
          for (const type of [
            "zotlit-template-workbench",
            "zotlit-template-data-explorer",
          ])
            for (const leaf of app.workspace.getLeavesOfType(type))
              leaf.detach();
          await app.vault.modify(file, original);
        });
        const lines = original.split("\n");
        const at = lines.indexOf("filename: |");
        if (at < 0) throw new Error("Block note name");
        lines.splice(
          at,
          2,
          `filename: '${lines[at + 1]!.trim().replaceAll("'", "''")}'`,
        );
        await app.vault.modify(file, lines.join("\n"));
        const leaf = cleanup.adopt(app.workspace.getLeaf("tab"), (leaf) =>
          leaf.detach(),
        );
        await leaf.openFile(file);
        app.workspace.setActiveLeaf(leaf, { focus: true });
        app.commands.executeCommandById("zotlit:open-template-workbench");
        const view = () =>
          page.leavesOfType("zotlit-template-workbench")[0]?.view;
        await waitFor(
          () => !!view()?.contentEl.querySelector<HTMLElement>('[role="tab"]'),
          true,
          "Profile Editor",
        );
        const el = view()!.contentEl;
        const open = async (label: string) =>
          press(
            await until(
              `${label} tab shown`,
              () =>
                Array.from(
                  el.querySelectorAll<HTMLElement>('[role="tab"]'),
                ).find(
                  (tab) => tab.textContent === label && tab.checkVisibility(),
                ),
              5000,
            ),
            label,
          );
        const type = (
          content: HTMLElement | undefined | null,
          text: string,
        ) => {
          const cm = (
            content as HTMLElement & {
              cmTile: { view: MarkdownView["editor"]["cm"] };
            }
          ).cmTile.view;
          cm.focus();
          cm.dispatch({
            changes: { from: 0, to: cm.state.doc.length, insert: text },
            selection: { anchor: text.length },
            userEvent: "input.type",
          });
        };
        await open(propertiesTab);
        const toggleOf = () =>
          Array.from(
            el.querySelectorAll<HTMLButtonElement>(
              "button[aria-controls][aria-expanded]",
            ),
          ).find((button) =>
            button.closest("li")?.innerText.startsWith("title\n"),
          );
        await waitFor(() => !!toggleOf(), true, "Title property row");
        const toggle = toggleOf();
        press(toggle, "title property");
        const ruleEditor = () =>
          el.ownerDocument
            .getElementById(toggle!.getAttribute("aria-controls")!)
            ?.querySelector<HTMLElement>(".cm-content");
        await waitFor(() => !!ruleEditor(), true, "Title rule editor");
        const shown = (text: string) =>
          Array.from(
            el.querySelectorAll<HTMLElement>(".cm-content"),
            (content) =>
              (
                content as HTMLElement & {
                  cmTile: { view: MarkdownView["editor"]["cm"] };
                }
              ).cmTile.view.state.doc.toString(),
          ).includes(text);
        type(ruleEditor(), ruleText);
        await waitFor(
          () => view()!.data.includes(storedRule),
          true,
          "Stored rule",
        );
        const ruleShown = shown(ruleText);
        await open(nameAndFolderTab);
        const nameEditor = () =>
          Array.from(el.querySelectorAll<HTMLElement>(".cm-content")).find(
            (content) =>
              el.ownerDocument.getElementById(
                content.getAttribute("aria-labelledby")!,
              )?.textContent === filenameLabel,
          );
        await waitFor(() => !!nameEditor(), true, "Note name editor");
        type(nameEditor(), nameText);
        await waitFor(
          () => view()!.data.includes(storedName),
          true,
          "Stored note name",
        );
        return { rule: ruleShown, name: shown(nameText), data: view()!.data };
      },
      {
        propertiesTab: m.workbench_tab_properties(),
        ruleText: rule,
        storedRule: `expr: '${rule}'`,
        nameAndFolderTab: m.workbench_tab_name_and_folder(),
        filenameLabel: m.workbench_name_filename_label(),
        nameText: name,
        storedName: `filename: '${name.replaceAll("'", "''")}'`,
      },
    );
    expect({ rule: result.rule, name: result.name }).toEqual({
      rule: true,
      name: true,
    });
    expect(result.data).toContain(`expr: '${rule}'`);
    expect(result.data).toContain(`filename: '${name.replaceAll("'", "''")}'`);
  });

  it("previews the full note path in the Profile editor and creates the note there", async () => {
    const m = await import("@zotlit/plugin-messages/messages.ts");
    const title = "Why Most Published Research Findings Are False";
    const result = await obRun(
      vaultId,
      async (
        { app: host, zotlit, page },
        {
          noteTitle,
          tabLabel,
          filenameLabel,
          expectedPreviewPath,
          folderLabel,
          previewed,
        },
      ) => {
        const app = host as WalkthroughApp;

        const { press, until, waitFor } = page;
        await using cleanup = new AsyncDisposableStack();
        const services = zotlit.services;
        const types = [
          "zotlit-template-workbench",
          "zotlit-template-data-explorer",
        ];
        const detach = () => {
          for (const type of types)
            for (const leaf of app.workspace.getLeavesOfType(type))
              leaf.detach();
        };
        detach();
        let hits: SearchHit[] = [];
        const hit = await until(
          "Paper not found",
          async () => {
            hits = await services.itemLookup.search("ioannidis", {
              limit: 20,
            });
            return hits.find((candidate) => candidate.item.key === "DMIANART");
          },
          10000,
        ).catch(() => {
          throw new Error(
            `Paper not found: ${JSON.stringify(hits.map((candidate) => candidate.item.key))}`,
          );
        });
        const profile = await services.bridge.runPromise(
          services.profile.create({
            label: "Path preview",
            bindings: { folder: "path-notes" },
          }),
        );
        cleanup.defer(async () => {
          detach();
          await services.bridge.runPromise(
            services.profile.delete(profile.id, "default"),
          );
        });
        const leaf = cleanup.adopt(app.workspace.getLeaf("tab"), (leaf) =>
          leaf.detach(),
        );
        await leaf.openFile(app.vault.getFileByPath(profile.path)!);
        app.workspace.setActiveLeaf(leaf, { focus: true });
        app.commands.executeCommandById("zotlit:open-template-workbench");
        const view = () =>
          page.leavesOfType("zotlit-template-workbench")[0]?.view;
        await waitFor(
          () => !!view()?.contentEl.querySelector<HTMLElement>('[role="tab"]'),
          true,
          "Profile editor",
        );
        const el = view()!.contentEl;
        if (
          !(await services.bridge.runPromise(
            view()!.selectItem({ id: hit.item.indexedKey, title: noteTitle }),
          ))
        )
          throw new Error("Profile item was not selected");
        press(
          Array.from(el.querySelectorAll<HTMLElement>('[role="tab"]')).find(
            (tab) => tab.textContent === tabLabel,
          ),
          "Name and folder",
        );
        const preview = () =>
          el.querySelector<HTMLElement>('[data-part="filename-output"]')
            ?.textContent;
        await waitFor(
          () => /^path-notes\/[^/]+\.md$/.test(preview() ?? ""),
          true,
          "Preview under the Profile folder",
        );
        const nameEditor = () =>
          Array.from(el.querySelectorAll<HTMLElement>(".cm-content")).find(
            (content) =>
              el.ownerDocument.getElementById(
                content.getAttribute("aria-labelledby")!,
              )?.textContent === filenameLabel,
          );
        await waitFor(() => !!nameEditor(), true, "Note name editor");
        const cm = (
          nameEditor()! as HTMLElement & {
            cmTile: { view: MarkdownView["editor"]["cm"] };
          }
        ).cmTile.view;
        const name = "Findings/{{ zt.title }}";
        cm.focus();
        cm.dispatch({
          changes: { from: 0, to: cm.state.doc.length, insert: name },
          selection: { anchor: name.length },
          userEvent: "input.type",
        });
        await waitFor(preview, expectedPreviewPath, "Preview with a subfolder");
        const label = Array.from(
          el.querySelectorAll<HTMLLabelElement>("label[for]"),
        ).find((label) => label.textContent === folderLabel);
        const folder = el.ownerDocument.getElementById(
          label!.htmlFor,
        ) as HTMLInputElement;
        folder.focus();
        folder.value = "Reading list";
        folder.dispatchEvent(
          new folder.ownerDocument.defaultView!.Event("input", {
            bubbles: true,
          }),
        );
        folder.dispatchEvent(
          new folder.ownerDocument.defaultView!.FocusEvent("focusout", {
            bubbles: true,
          }),
        );
        await waitFor(
          preview,
          previewed,
          "Preview under the overridden folder",
        );
        await view()!.save();
        await waitFor(
          () =>
            services.bridge.runSync(services.profile.resolveProfile(profile.id))
              ?.bindings["note.literature-folder"],
          "Reading list",
          "Saved folder",
        );
        const created = await services.noteFeature.createNote(
          (await services.itemLookup.item(hit.item.indexedKey))!,
          {
            profile: profile.id,
          },
        );
        if (created.outcome !== "created")
          throw new Error(`Note refused: ${created.diagnostic?.code}`);
        const path = created.file.path;
        cleanup.defer(async () => {
          for (const leaf of page.leavesOfType("markdown"))
            if (leaf.view.file?.path === path) leaf.detach();
          const file = app.vault.getFileByPath(path)!;
          if (file != null) await app.vault.delete(file);
        });
        return { created: path };
      },
      {
        noteTitle: title,
        tabLabel: m.workbench_tab_name_and_folder(),
        filenameLabel: m.workbench_name_filename_label(),
        expectedPreviewPath: `path-notes/Findings/${title}.md`,
        folderLabel: m.workbench_name_binding_folder(),
        previewed: `Reading list/Findings/${title}.md`,
      },
    );
    expect(result).toEqual({
      created: `Reading list/Findings/${title}.md`,
    });
  });

  it("keeps Annotation fields and preview when Customize reopens its workbench", async () => {
    await obRun(
      vaultId,
      async ({ app: host }) => {
        const app = host as WalkthroughApp;

        const file = await app.vault.create(
          "Reopen workbench.md",
          "---\nzotero-key: DMRGRART\n---\n# Workbench context",
        );
        const leaf = app.workspace.getLeaf("tab");
        await leaf.openFile(file);
        app.workspace.setActiveLeaf(leaf, { focus: true });
      },
      undefined,
    );
    await obRunUntil(
      vaultId,
      async ({ app: host }) => {
        const app = host as WalkthroughApp;

        return (
          app.metadataCache.getFileCache(
            app.vault.getFileByPath("Reopen workbench.md")!,
          )?.frontmatter?.["zotero-key"] === "DMRGRART"
        );
      },
      undefined,
      {
        what: "the Reopen workbench note frontmatter zotero-key to be DMRGRART",
      },
    );
    await obRun(
      vaultId,
      async ({ app: host }) => {
        const app = host as WalkthroughApp;

        app.commands.executeCommandById("zotlit:open-template-workbench");
      },
      undefined,
    );

    await withWorkbenchSurfaces(
      vaultId,
      obRunUntil(
        vaultId,
        async ({ page }) => {
          return !!page
            .leavesOfType("zotlit-template-workbench")[0]
            ?.view?.contentEl.querySelector<HTMLElement>('[role="tab"]');
        },
        undefined,
        { what: "the workbench tab bar to render after Customize reopens it" },
      ),
    );
    await obRun(
      vaultId,
      async ({ page }) => {
        const { press } = page;
        press(
          Array.from(
            page
              .leavesOfType("zotlit-template-workbench")[0]!
              .view.contentEl.querySelectorAll<HTMLElement>('[role="tab"]'),
          ).find((tab) => tab.textContent === "Annotation"),
          "Annotation",
        );
      },
      undefined,
    );

    const expected = {
      tab: "annotation",
      editor: "annotation",
      preview: "annotation",
      previewShown: true,
      fields: "annotation",
    };
    await obRunUntil(
      vaultId,
      async ({ page }, { expectedJson }) => {
        return (
          JSON.stringify(
            (() => ({
              tab: ((view) => view.registry.get(view.model.view).tab)(
                page.leavesOfType("zotlit-template-workbench")[0]!.view,
              ),
              editor: ((view) => view.registry.get(view.model.view).root)(
                page.leavesOfType("zotlit-template-workbench")[0]!.view,
              ),
              preview: ((view) => view.registry.get(view.workbench.root))(
                page.leavesOfType("zotlit-template-workbench")[0]!.view,
              ),
              previewShown: !!page.previewPanel(
                page.leavesOfType("zotlit-template-workbench")[0]!.view,
              ),
              fields: ((view) => view.registry.get(view.fields.state).root)(
                page.leavesOfType("zotlit-template-workbench")[0]!.view,
              ),
            }))(),
          ) === expectedJson
        );
      },
      { expectedJson: JSON.stringify(expected) },
      {
        what: "the workbench, its Preview panel and its Fields panel to match the expected snapshot",
      },
    );
    await obRun(
      vaultId,
      async ({ app: host, page }) => {
        const app = host as WalkthroughApp;

        const note = page
          .leavesOfType("markdown")
          .find((leaf) => leaf.view.file?.path === "Reopen workbench.md");
        await app.workspace.revealLeaf(note!);
        await page.activateLeafWindow(note!);
        app.workspace.setActiveLeaf(note!, { focus: true });
        return app.commands.executeCommandById(
          "zotlit:open-template-workbench",
        );
      },
      undefined,
    );
    await obRunUntil(
      vaultId,
      async ({ app: host, page }) => {
        const app = host as WalkthroughApp;

        return (
          app.workspace.activeLeaf ===
          page.leavesOfType("zotlit-template-workbench")[0]!.view.leaf
        );
      },
      undefined,
      { what: "the Template Workbench to become the active leaf" },
    );
    expect(
      JSON.parse(
        await obRun(
          vaultId,
          async ({ page }) => {
            return JSON.stringify(
              (() => ({
                tab: ((view) => view.registry.get(view.model.view).tab)(
                  page.leavesOfType("zotlit-template-workbench")[0]!.view,
                ),
                editor: ((view) => view.registry.get(view.model.view).root)(
                  page.leavesOfType("zotlit-template-workbench")[0]!.view,
                ),
                preview: ((view) => view.registry.get(view.workbench.root))(
                  page.leavesOfType("zotlit-template-workbench")[0]!.view,
                ),
                previewShown: !!page.previewPanel(
                  page.leavesOfType("zotlit-template-workbench")[0]!.view,
                ),
                fields: ((view) => view.registry.get(view.fields.state).root)(
                  page.leavesOfType("zotlit-template-workbench")[0]!.view,
                ),
              }))(),
            );
          },
          undefined,
        ),
      ),
    ).toEqual(expected);
  });

  it("formats the citations and the references of a draft without the Pandoc pack, and follows the style that the note selects", async () => {
    const path = "Cite without Pandoc.md";
    await using cleanup = new AsyncDisposableStack();
    cleanup.use(await standInPackInstall(vaultId, "pandoc"));
    await uninstallPack(vaultId, "pandoc");
    cleanup.defer(() =>
      obRun(
        vaultId,
        ({ app }, { path }) => app.vault.delete(app.vault.getFileByPath(path)!),
        { path },
      ),
    );
    await obRun(
      vaultId,
      async ({ app: host, page }, { path }) => {
        const app = host as WalkthroughApp;
        await page.activateMainWindow();
        app.workspace.setActiveLeaf(
          app.workspace.getMostRecentLeaf(app.workspace.rootSplit)!,
          { focus: true },
        );
        const leaf = app.workspace.getLeaf("tab");
        await leaf.openFile(
          await app.vault.create(path, "\nFigures [@rougier2014, p. 1].\n"),
        );
        app.commands.executeCommandById("zotlit:open-references-view");
      },
      { path },
    );
    const formatted = (citation: string, reference: string) =>
      obRunUntil(
        vaultId,
        ({ page }, { path }) => {
          const draft = page
            .leavesOfType("markdown")
            .find(({ view }) => view.file?.path === path)!;
          const [references] = page.leavesOfType("zotlit-references");
          const textsOf = (root: HTMLElement, selector: string) =>
            [...root.querySelectorAll(selector)].map(
              ({ textContent }) => textContent,
            );
          return {
            citations: textsOf(draft.view.contentEl, ".zt-citation"),
            references: textsOf(references!.view.containerEl, "li"),
          };
        },
        { path },
        {
          what: `the citation ${citation} and the reference ${reference}`,
          ready: ({ citations, references }) =>
            citations[0] === citation &&
            references.some((entry) => entry.includes(reference)),
        },
      );
    await formatted(
      "(Rougier et al. 2014, 1)",
      "Rougier, Nicolas P., Michael Droettboom, and Philip E. Bourne. 2014.",
    );

    const saved = await obRun(
      vaultId,
      async ({ app, page }, { path }) => {
        const { view } = page
          .leavesOfType("markdown")
          .find(({ view }) => view.file?.path === path)!;
        const { editor } = view;
        const pageNumber = editor.getValue().indexOf("1]");
        editor.setCursor(editor.offsetToPos(pageNumber));
        editor.replaceRange(
          "27",
          editor.offsetToPos(pageNumber),
          editor.offsetToPos(pageNumber + 1),
        );
        editor.setCursor({ line: 0, ch: 0 });
        await page.until(
          "the new page number in the formatted citation",
          () =>
            view.contentEl.querySelector(".zt-citation")?.textContent ===
            "(Rougier et al. 2014, 27)",
        );
        const beforeSave = await app.vault.read(view.file!);
        await view.save();
        return beforeSave;
      },
      { path },
    );
    expect(saved).toContain("[@rougier2014, p. 1]");

    await obRun(
      vaultId,
      ({ app }, { path, style }) =>
        app.fileManager.processFrontMatter(
          app.vault.getFileByPath(path)!,
          (properties: Record<string, unknown>) => {
            properties["zotlit-csl"] = style;
          },
        ),
      { path, style: "http://www.zotero.org/styles/ieee" },
    );
    await formatted("[1, p. 27]", "N. P. Rougier, M. Droettboom");
  });

  it("keeps a switched note's subfolder under the target Profile's folder", async () => {
    const created = (await obRun(
      vaultId,
      async ({ app: host, zotlit }) => {
        const app = host as WalkthroughApp;

        const { bridge, profile } = zotlit.services;
        const books = await bridge.runPromise(
          profile.create({
            label: "Books",
            bindings: { folder: "books" },
          }),
        );
        const folder = bridge
          .runSync(profile.resolveProfile("default"))!
          .bindings["note.literature-folder"].replaceAll(/^\/+|\/+$/g, "");
        const dir = `${folder ? `${folder}/` : ""}2024`;
        if (!app.vault.getAbstractFileByPath(dir))
          await app.vault.createFolder(dir);
        const file = await app.vault.create(
          `${dir}/Subfolder move.md`,
          "---\nzotero-key: DMRGRART\n---\nMy reading notes\n",
        );
        const leaf = app.workspace.getLeaf("tab");
        await leaf.openFile(file);
        app.workspace.setActiveLeaf(leaf, { focus: true });
        return { id: books.id, path: file.path };
      },
      undefined,
    )) as { id: string; path: string };
    await obRunUntil(
      vaultId,
      async ({ app: host }, { createdPath }) => {
        const app = host as WalkthroughApp;

        return (
          app.metadataCache.getFileCache(app.vault.getFileByPath(createdPath)!)
            ?.frontmatter?.["zotero-key"] === "DMRGRART"
        );
      },
      { createdPath: created.path },
      { what: "the switched note frontmatter zotero-key to be DMRGRART" },
    );
    await obRun(
      vaultId,
      async ({ app: host }) => {
        const app = host as WalkthroughApp;

        return app.commands.executeCommandById(
          "zotlit:switch-literature-note-profile",
        );
      },
      undefined,
    );
    const target = "books/2024/Subfolder move.md";

    await obRunUntil(
      vaultId,
      async (_context, { target }) => {
        return !!Array.from(
          Array.from(activeDocument.querySelectorAll<HTMLElement>(".prompt"))
            .at(-1)
            ?.querySelectorAll<HTMLElement>(".suggestion-item") ?? [],
        ).find((el) => el.textContent.includes(target));
      },
      { target },
      {
        what: "the last open prompt to list the target Profile folder suggestion",
      },
    );
    await obRun(
      vaultId,
      async ({ page }, { target }) => {
        const { press } = page;
        press(
          Array.from(
            Array.from(activeDocument.querySelectorAll<HTMLElement>(".prompt"))
              .at(-1)
              ?.querySelectorAll<HTMLElement>(".suggestion-item") ?? [],
          ).find((el) => el.textContent.includes(target)),
          "Profile row",
        );
      },
      { target },
    );

    await obRunUntil(
      vaultId,
      async (_context) => {
        return !!(() => {
          const modal = Array.from(
            activeDocument.querySelectorAll<HTMLElement>(".modal"),
          ).at(-1);
          return Array.from(
            modal?.querySelectorAll<HTMLInputElement>("input[type=checkbox]") ??
              [],
          ).find((input) => {
            for (
              let el = input.parentElement;
              el && el !== modal;
              el = el.parentElement
            ) {
              if (
                el.querySelectorAll<HTMLInputElement>("input[type=checkbox]")
                  .length > 1
              )
                return false;
              if (el.textContent.includes("Move to books/2024/")) return true;
            }
            return false;
          });
        })();
      },
      undefined,
      { what: "the Move to books/2024/ checkbox in the top modal to appear" },
    );
    await obRun(
      vaultId,
      async ({ page }) => {
        const { press } = page;
        press(
          (() => {
            const modal = Array.from(
              activeDocument.querySelectorAll<HTMLElement>(".modal"),
            ).at(-1);
            return Array.from(
              modal?.querySelectorAll<HTMLInputElement>(
                "input[type=checkbox]",
              ) ?? [],
            ).find((input) => {
              for (
                let el = input.parentElement;
                el && el !== modal;
                el = el.parentElement
              ) {
                if (
                  el.querySelectorAll<HTMLInputElement>("input[type=checkbox]")
                    .length > 1
                )
                  return false;
                if (el.textContent.includes("Move to books/2024/")) return true;
              }
              return false;
            });
          })(),
          "Move to books/2024/",
        );
      },
      undefined,
    );
    await obRunUntil(
      vaultId,
      async ({ page }) => {
        const { press } = page;
        const modal = Array.from(
          activeDocument.querySelectorAll<HTMLElement>(".modal"),
        ).at(-1);
        const button = Array.from(
          modal?.querySelectorAll<HTMLButtonElement>("button") ?? [],
        ).find((el) => el.textContent.trim() === "Switch to “Books”");
        if (!button) return false;
        press(button, "Switch to Books");
        return true;
      },
      undefined,
      {
        what: "the Switch to Books button in the top modal to appear and be pressed",
      },
    );
    await obRunUntil(
      vaultId,
      async ({ app: host }, { target }) => {
        const app = host as WalkthroughApp;

        const profile: unknown = app.metadataCache.getFileCache(
          app.vault.getFileByPath(target)!,
        )?.frontmatter?.["zotlit-profile"];
        return typeof profile === "string" ? profile : "";
      },
      { target },
      {
        ready: (value) => value === `Books (${created.id})`,
        what: "the switched note zotlit-profile frontmatter to read Books with its profile id",
      },
    );
    expect(
      await obRun(
        vaultId,
        async ({ app: host, zotlit }, { target, createdPath, createdId }) => {
          const app = host as WalkthroughApp;

          const moved = app.vault.getFileByPath(target)!;
          const body = await app.vault.read(moved);
          const left = !!app.vault.getAbstractFileByPath(createdPath);
          await app.vault.delete(moved);
          const { bridge, profile } = zotlit.services;
          await app.vault.delete(
            app.vault.getFileByPath(
              bridge.runSync(profile.profiles).find((p) => p.id === createdId)!
                .path,
            )!,
          );
          app.workspace.detachLeavesOfType("empty");
          return !left && body.includes("My reading notes");
        },
        { target, createdPath: created.path, createdId: created.id },
      ),
    ).toBe(true);
  });

  it("creates a Profile from a name alone in Add profile and opens it on Name and folder", async () => {
    const m = await import("@zotlit/plugin-messages/messages.ts");
    await openProfilesSettings(vaultId, "settings_page_profiles");

    await obRunUntil(
      vaultId,
      async ({ app: host }, { addProfileLabel }) => {
        const app = host as WalkthroughApp;

        return !!app.setting.containerEl.querySelector<HTMLElement>(
          `[aria-label=${JSON.stringify(addProfileLabel)}]`,
        );
      },
      { addProfileLabel: m.settings_profile_add() },
      { what: "the Add profile button in the settings tab to render" },
    );
    await obRun(
      vaultId,
      async ({ app: host, page }, { addProfileLabel }) => {
        const app = host as WalkthroughApp;

        const { press } = page;
        press(
          app.setting.containerEl.querySelector<HTMLElement>(
            `[aria-label=${JSON.stringify(addProfileLabel)}]`,
          ),
          "Add profile",
        );
      },
      { addProfileLabel: m.settings_profile_add() },
    );

    await obRunUntil(
      vaultId,
      async (_context, { addProfileLabel }) => {
        return Array.from(
          activeDocument.querySelectorAll<HTMLElement>(".modal"),
        )
          .find(
            (el) =>
              el.querySelector<HTMLElement>(".modal-title")?.textContent ===
              addProfileLabel,
          )
          ?.querySelector<HTMLElement>('p[role="status"]')?.textContent;
      },
      { addProfileLabel: m.settings_profile_add() },
      {
        ready: (value) => value === m.settings_profile_name_invalid(),
        what: "the Add profile modal to show the invalid profile name status",
      },
    );
    expect(
      await obRun(
        vaultId,
        async () =>
          activeDocument.querySelector<HTMLButtonElement>(
            ".modal .modal-button-container button.mod-cta",
          )?.disabled,
        undefined,
      ),
    ).toBe(true);
    await obRun(
      vaultId,
      async (_context, { addProfileLabel, profileNameText }) => {
        const input = Array.from(
          Array.from(activeDocument.querySelectorAll<HTMLElement>(".modal"))
            .find(
              (el) =>
                el.querySelector<HTMLElement>(".modal-title")?.textContent ===
                addProfileLabel,
            )!
            .querySelectorAll<HTMLLabelElement>("label"),
        )
          .find((el) => el.firstChild?.textContent === profileNameText)!
          .querySelector<HTMLInputElement>("input");
        input!.value = "Reading group";
        input!.dispatchEvent(
          new input!.ownerDocument.defaultView!.Event("input", {
            bubbles: true,
          }),
        );
      },
      {
        addProfileLabel: m.settings_profile_add(),
        profileNameText: m.settings_profile_name_name(),
      },
    );
    await obRunUntil(
      vaultId,
      async (_context, { addProfileLabel }) => {
        return Array.from(
          Array.from(activeDocument.querySelectorAll<HTMLElement>(".modal"))
            .find(
              (el) =>
                el.querySelector<HTMLElement>(".modal-title")?.textContent ===
                addProfileLabel,
            )!
            .querySelectorAll<HTMLButtonElement>(
              ".modal-button-container button",
            ),
        ).find((el) => el.textContent === addProfileLabel)!.disabled;
      },
      { addProfileLabel: m.settings_profile_add() },
      {
        ready: (value) => value === false,
        what: "the Add profile modal submit button to become enabled",
      },
    );
    await obRun(
      vaultId,
      async ({ page }, { addProfileLabel }) => {
        const { press } = page;
        press(
          Array.from(
            Array.from(activeDocument.querySelectorAll<HTMLElement>(".modal"))
              .find(
                (el) =>
                  el.querySelector<HTMLElement>(".modal-title")?.textContent ===
                  addProfileLabel,
              )!
              .querySelectorAll<HTMLButtonElement>(
                ".modal-button-container button",
              ),
          ).find((el) => el.textContent === addProfileLabel),
          "Add",
        );
      },
      { addProfileLabel: m.settings_profile_add() },
    );

    await obRunUntil(
      vaultId,
      async ({ page }) => {
        const view = page
          .leavesOfType("zotlit-template-workbench")
          .map((leaf) => leaf.view)
          .find(
            (view) => view.file?.name === "zotlit-profile.reading-group.md",
          );
        return view?.registry.get(view.model.view).tab;
      },
      undefined,
      {
        ready: (value) => value === "name",
        what: "the reading-group Profile workbench to open on the Name tab",
      },
    );
    expect(
      await obRun(
        vaultId,
        async ({ app: host, page }) => {
          const app = host as WalkthroughApp;

          return await app.vault
            .read(
              page
                .leavesOfType("zotlit-template-workbench")
                .map((leaf) => leaf.view)
                .find(
                  (view) =>
                    view.file?.name === "zotlit-profile.reading-group.md",
                )!.file!,
            )
            .then((text) => String(/^folder:/m.test(text)));
        },
        undefined,
      ),
    ).toBe("false");
  });
});
