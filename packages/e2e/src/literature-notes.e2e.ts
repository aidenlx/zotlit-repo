import { chmod, readFile, readdir, stat, writeFile } from "node:fs/promises";
import { basename, join } from "node:path";
import { describe, expect, it } from "vitest";

import type { ProfileId } from "@zotlit/obsidian-kit/profile-stamp.ts";
import {
  ATTACHMENTS,
  COLLECTIONS,
  DEMO_ITEMS,
  ITEMS,
  LIBRARIES,
  LITERATURE_NOTE_PROFILES,
} from "@zotlit/scripts/fixture";
import { installOption } from "@zotlit/scripts/vault-plugins";

import { prepareRunWindow } from "./background-throttling.ts";
import { reachable } from "./e2e-run-fixture.ts";
import {
  annotationKeys,
  booksProfile,
  booksProfileTargetItem,
  createTargetItem,
  defaultProfileTargetItem,
  e2eVaultPath,
  ownVaultScript,
  targetItem,
  workspaceRoot,
} from "./e2e-run-fixture.ts";
import {
  changeNativeAnnotationCallout,
  openProfilesSettings,
} from "./e2e-run-helpers.ts";
import { registerEndToEndRunHooks, run } from "./e2e-run-lifecycle.ts";
import {
  clickModalButton,
  createFixtureNote,
  waitForIndexedNotes,
  waitForOneIndexedNote,
  indexedNote,
  managedRegion,
  noteBody,
  observeNotices,
  pressPromptKey,
  recordFrames,
  selectSuggestion,
} from "./e2e-run-note-helpers.ts";
import type { ManagedFrontmatterReport } from "./e2e-run-note-types.ts";
import * as suite from "./e2e-run-suite-helpers.ts";
import { useListingProfile } from "./listing-profile.ts";
import { obRun, obRunUntil } from "./obsidian-cli.ts";
import { clearNotices, cli, waitFor } from "./obsidian-cli.ts";
import type { CodeMirrorElement } from "./page-notes-types.ts";
import { checkPerformanceBudgets } from "./performance-mode.ts";
import {
  clearVault,
  e2eVaultDir,
  installWithoutEnabling,
} from "./vault-script.ts";

const firstNoteVaultScript = ownVaultScript("first-note");

describe.skipIf(!reachable)("End-to-end Run", () => {
  registerEndToEndRunHooks({ restore: "tabs" });

  it("sets Citation Presentation and dismisses pending changes on cancel and unload", async () => {
    const result = await obRun(
      run.vaultId,
      async ({ app, page }, { confirmLabel, cancelLabel }) => {
        const { until, press } = page;
        await using cleanup = new AsyncDisposableStack();
        const file = app.vault.getFileByPath("citation-only-test.md")!;
        const original = await app.vault.read(file);
        cleanup.defer(() => app.vault.modify(file, original));
        const leaf = cleanup.adopt(app.workspace.getLeaf("tab"), (leaf) =>
          leaf.detach(),
        );
        await leaf.openFile(file);
        app.workspace.setActiveLeaf(leaf, { focus: true });
        const view = leaf.view as import("obsidian").MarkdownView;
        const doc = view.containerEl.ownerDocument;
        const dialog = () =>
          doc.querySelector<HTMLElement>(".modal:has(input[type=text])");
        cleanup.defer(() =>
          dialog()
            ?.parentElement?.querySelector<HTMLElement>(".modal-bg")
            ?.click(),
        );
        const open = async () => {
          app.commands.executeCommandById("zotlit:set-citation-presentation");
          return await until("Citation Presentation dialog", dialog);
        };
        const language = (modal: HTMLElement) =>
          modal.querySelector<HTMLInputElement>("input[type=text]")!;
        const button = (modal: HTMLElement, label: string) =>
          [...modal.querySelectorAll<HTMLButtonElement>("button")].find(
            (el) => el.textContent === label,
          );
        const setLanguage = (modal: HTMLElement, value: string) => {
          const input = language(modal);
          input.value = value;
          input.dispatchEvent(new Event("input", { bubbles: true }));
        };
        let modal = await open();
        setLanguage(modal, "de-DE");
        press(button(modal, confirmLabel), "Confirm");
        await until(
          "language written",
          () =>
            app.metadataCache.getFileCache(file)?.frontmatter?.lang === "de-DE",
        );
        const confirmed = view.getViewData();
        modal = await open();
        const reopened = language(modal).value;
        setLanguage(modal, "fr-FR");
        press(button(modal, cancelLabel), "Cancel");
        const cancelled = view.getViewData() === confirmed;
        modal = await open();
        setLanguage(modal, "fr-FR");
        cleanup.defer(async () => {
          await app.plugins.enablePlugin("zotlit");
        });
        await app.plugins.disablePlugin("zotlit");
        await until("dialog closes after unload", () => !dialog(), 10000);
        const closed = !dialog();
        const unchanged = view.getViewData() === confirmed;
        return { reopened, cancelled, closed, unchanged };
      },
      {
        confirmLabel: run.m.citation_presentation_confirm(),
        cancelLabel: run.m.modal_cancel(),
      },
    );
    expect(result).toEqual({
      reopened: "de-DE",
      cancelled: true,
      closed: true,
      unchanged: true,
    });
  });

  it("customizes a first note in a fresh vault, then explicitly updates that note", async () => {
    const annotatedItem = ITEMS.find((item) => item.itemID === 46)!;
    const freshPath = e2eVaultDir(workspaceRoot, "first-note-vault");
    await clearVault(firstNoteVaultScript, freshPath);
    await using cleanup = new AsyncDisposableStack();
    cleanup.defer(async () => {
      await firstNoteVaultScript(["remove", freshPath, "--purge"]);
    });
    const created = await firstNoteVaultScript([
      "open",
      freshPath,
      "--vault-case",
      "fresh",
      await installWithoutEnabling(
        workspaceRoot,
        freshPath,
        installOption.default,
      ),
    ]);
    const freshId = created.stdout.trim().split("\n")[0]!.trim();
    await prepareRunWindow(freshId);
    expect(
      await obRun(
        freshId,
        async ({ zotlit }) => {
          return zotlit.services.bridge.runSync(
            zotlit.services.profile.profiles,
          ).length;
        },
        undefined,
      ),
    ).toBe(0);
    await useListingProfile(freshId);
    await suite.quickSwitchCreate(annotatedItem, freshId);
    await obRunUntil(
      freshId,
      async ({ app, zotlit }) => {
        return (
          !!app.workspace.getActiveFile() &&
          zotlit.services.bridge.runSync(
            zotlit.services.noteIndex.getNotesByItemKey("RUGIER24"),
          ).length === 1
        );
      },
      undefined,
      {
        what: "an active note file and exactly one Literature Note indexed for item RUGIER24",
      },
    );
    const note = await indexedNote(freshId, annotatedItem.itemID);
    expect(note.path).not.toBeNull();
    const personal = "\nMy own research question stays here.\n";
    await obRun(
      freshId,
      async ({ app }, { notePath, personal }) => {
        const file = app.vault.getFileByPath(notePath)!;
        const indexed = new Promise<void>((resolve) => {
          const ref = app.metadataCache.on("changed", (changed, data) => {
            if (changed !== file || !data.includes(personal)) return;
            app.metadataCache.offref(ref);
            resolve();
          });
        });
        await app.vault.append(file, personal);
        await indexed;
        await app.workspace.getLeaf(false).openFile(file);
      },
      { notePath: note.path!, personal },
    );
    const before = await readFile(join(freshPath, note.path!), "utf-8");
    expect(before.split("[!note]").length - 1).toBe(annotationKeys.length);
    expect(
      await obRun(
        freshId,
        async ({ app }) => {
          return app.commands.executeCommandById(
            "zotlit:open-template-workbench",
          );
        },
        undefined,
      ),
    ).toBe(true);

    await obRunUntil(
      freshId,
      async ({ app }, { notePath }) => {
        return !!(function () {
          const leaves = app.workspace.getLeavesOfType(
            "zotlit-template-workbench",
          ) as (import("obsidian").WorkspaceLeaf & {
            view: import("@zotlit/template-workbench/desktop/view/view.tsx").TemplateWorkbenchView;
          })[];
          return (
            leaves.find(
              (leaf) => leaf.view.originatingNote?.path === notePath,
            ) ?? leaves[0]
          )?.view;
        })()?.file;
      },
      { notePath: note.path! },
      {
        tries: 80,
        what: "the Template Workbench to open a file for the originating note",
      },
    );
    await obRunUntil(
      freshId,
      async ({ app }, { notePath, expectedTemplateText }) => {
        const view = (function () {
          const leaves = app.workspace.getLeavesOfType(
            "zotlit-template-workbench",
          ) as (import("obsidian").WorkspaceLeaf & {
            view: import("@zotlit/template-workbench/desktop/view/view.tsx").TemplateWorkbenchView;
          })[];
          return (
            leaves.find(
              (leaf) => leaf.view.originatingNote?.path === notePath,
            ) ?? leaves[0]
          )?.view;
        })()!;
        return (
          view.contentEl.textContent.includes(expectedTemplateText) &&
          view.registry.get(view.model.view).item?.id === "RUGIER24"
        );
      },
      {
        notePath: note.path!,
        expectedTemplateText: run.m.template_workbench_shared_template({
          name: run.m.settings_profile_default_name(),
        }),
      },
      {
        what: "the Template Workbench to show the expected template text for item RUGIER24",
      },
    );
    await changeNativeAnnotationCallout(freshId, {
      view: { originatingNote: note.path! },
      vaultPath: freshPath,
      tabLabel: run.m.workbench_tab_annotation(),
      beforeEdit: async () => {
        await obRunUntil(
          freshId,
          async ({ app }, { notePath, lede, bannerText }) => {
            const view = (function () {
              const leaves = app.workspace.getLeavesOfType(
                "zotlit-template-workbench",
              ) as (import("obsidian").WorkspaceLeaf & {
                view: import("@zotlit/template-workbench/desktop/view/view.tsx").TemplateWorkbenchView;
              })[];
              return (
                leaves.find(
                  (leaf) => leaf.view.originatingNote?.path === notePath,
                ) ?? leaves[0]
              )?.view;
            })()!;
            const panel = view.contentEl.querySelector<HTMLElement>(
              '[role="tabpanel"]:not([hidden])',
            );
            const source = Array.from(
              view.contentEl.querySelectorAll<CodeMirrorElement>(".cm-content"),
            ).find((element) => element.textContent.includes("[!note]"));
            return (
              !!panel?.firstElementChild?.textContent?.startsWith(lede) &&
              view.contentEl.textContent.includes(bannerText) &&
              !!source &&
              source.getBoundingClientRect().height > 0
            );
          },
          {
            notePath: note.path!,
            lede: run.m.workbench_annotation_lede(),
            bannerText: run.m.template_workbench_shared_annotation({
              name: run.m.settings_profile_default_name(),
            }),
          },
          {
            what: "the Annotation tab to open on its lede with the note source visible",
          },
        );
      },
    });
    await obRunUntil(
      freshId,
      async ({ app }, { notePath }) => {
        const view = (function () {
          const leaves = app.workspace.getLeavesOfType(
            "zotlit-template-workbench",
          ) as (import("obsidian").WorkspaceLeaf & {
            view: import("@zotlit/template-workbench/desktop/view/view.tsx").TemplateWorkbenchView;
          })[];
          return (
            leaves.find(
              (leaf) => leaf.view.originatingNote?.path === notePath,
            ) ?? leaves[0]
          )?.view;
        })()!;
        return !!view.contentEl.ownerDocument.querySelector<HTMLElement>(
          '.callout[data-callout="quote"]',
        );
      },
      { notePath: note.path! },
      {
        what: "a quote callout to render in the Preview of the editor's window",
      },
    );
    expect(await readFile(join(freshPath, note.path!), "utf-8")).toBe(before);
    const other = await createFixtureNote(freshId, createTargetItem.itemID);
    expect(other.outcome).toBe("created");
    if (other.outcome !== "created")
      throw new Error("Second note was not created");
    const otherBefore = await readFile(join(freshPath, other.path), "utf-8");
    await obRun(
      freshId,
      async ({ app, page }, { otherPath }) => {
        await app.workspace
          .getLeaf("tab")
          .openFile(app.vault.getFileByPath(otherPath)!);
        await page.activateMainWindow();
      },
      { otherPath: other.path },
    );
    await obRun(
      freshId,
      async ({ app, page }, { notePath }) => {
        const view = (function () {
          const leaves = app.workspace.getLeavesOfType(
            "zotlit-template-workbench",
          ) as (import("obsidian").WorkspaceLeaf & {
            view: import("@zotlit/template-workbench/desktop/view/view.tsx").TemplateWorkbenchView;
          })[];
          return (
            leaves.find(
              (leaf) => leaf.view.originatingNote?.path === notePath,
            ) ?? leaves[0]
          )?.view;
        })()!;
        await app.workspace.revealLeaf(view.leaf);
        await page.activateLeafWindow(view.leaf);
        app.workspace.setActiveLeaf(view.leaf, { focus: true });
      },
      { notePath: note.path! },
    );
    await obRunUntil(
      freshId,
      async ({ app }, { notePath }) => {
        return (
          activeWindow ===
          (function () {
            const leaves = app.workspace.getLeavesOfType(
              "zotlit-template-workbench",
            ) as (import("obsidian").WorkspaceLeaf & {
              view: import("@zotlit/template-workbench/desktop/view/view.tsx").TemplateWorkbenchView;
            })[];
            return (
              leaves.find(
                (leaf) => leaf.view.originatingNote?.path === notePath,
              ) ?? leaves[0]
            )?.view;
          })()!.contentEl.ownerDocument.defaultView
        );
      },
      { notePath: note.path! },
      { what: "the Template Workbench's window to become the active window" },
    );
    await obRunUntil(
      freshId,
      async ({ app }, { notePath, updateButtonText }) => {
        const view = (function () {
          const leaves = app.workspace.getLeavesOfType(
            "zotlit-template-workbench",
          ) as (import("obsidian").WorkspaceLeaf & {
            view: import("@zotlit/template-workbench/desktop/view/view.tsx").TemplateWorkbenchView;
          })[];
          return (
            leaves.find(
              (leaf) => leaf.view.originatingNote?.path === notePath,
            ) ?? leaves[0]
          )?.view;
        })()!;
        const button = Array.from(
          view.contentEl.querySelectorAll<HTMLButtonElement>("button"),
        ).find((button) => button.innerText.trim() === updateButtonText);
        button!.focus();
        return (
          view.contentEl.ownerDocument.activeElement === button &&
          !button.disabled
        );
      },
      {
        notePath: note.path!,
        updateButtonText: run.m.template_workbench_update_this_note(),
      },
      {
        what: "the Template Workbench Update button to take focus and be enabled",
      },
    );
    await obRun(
      freshId,
      async ({ app }, { notePath }) => {
        await app.fileManager.processFrontMatter(
          app.vault.getFileByPath(notePath)!,
          (fm: Record<string, unknown>) => {
            delete fm.collections;
          },
        );
      },
      { notePath: note.path! },
    );
    await obRun(
      freshId,
      async ({ app, page }, { notePath, updateButtonText }) => {
        const { press } = page;
        const view = (function () {
          const leaves = app.workspace.getLeavesOfType(
            "zotlit-template-workbench",
          ) as (import("obsidian").WorkspaceLeaf & {
            view: import("@zotlit/template-workbench/desktop/view/view.tsx").TemplateWorkbenchView;
          })[];
          return (
            leaves.find(
              (leaf) => leaf.view.originatingNote?.path === notePath,
            ) ?? leaves[0]
          )?.view;
        })()!;
        press(
          Array.from(
            view.contentEl.querySelectorAll<HTMLButtonElement>("button"),
          ).find((button) => button.innerText.trim() === updateButtonText),
          "Update this note",
        );
      },
      {
        notePath: note.path!,
        updateButtonText: run.m.template_workbench_update_this_note(),
      },
    );
    await obRunUntil(
      freshId,
      async ({ app }, { notePath }) => {
        return !(function () {
          const leaves = app.workspace.getLeavesOfType(
            "zotlit-template-workbench",
          ) as (import("obsidian").WorkspaceLeaf & {
            view: import("@zotlit/template-workbench/desktop/view/view.tsx").TemplateWorkbenchView;
          })[];
          return (
            leaves.find(
              (leaf) => leaf.view.originatingNote?.path === notePath,
            ) ?? leaves[0]
          )?.view;
        })()!.updatingNote;
      },
      { notePath: note.path! },
      { what: "the Template Workbench to clear its updating-note flag" },
    );
    expect(
      await waitFor(async () =>
        /^collections:/m.test(
          (await readFile(join(freshPath, note.path!), "utf-8")).split(
            "---",
          )[1]!,
        ),
      ),
    ).toBe(true);
    expect(
      await waitFor(
        async () =>
          (await readFile(join(freshPath, note.path!), "utf-8")).split(
            "[!quote]",
          ).length -
            1 ===
          annotationKeys.length,
      ),
    ).toBe(true);
    const updated = run.m.template_workbench_updated_note({
      name: basename(note.path!, ".md"),
    });
    await obRunUntil(
      freshId,
      async ({ app }, { notePath, updated }) => {
        const view = (function () {
          const leaves = app.workspace.getLeavesOfType(
            "zotlit-template-workbench",
          ) as (import("obsidian").WorkspaceLeaf & {
            view: import("@zotlit/template-workbench/desktop/view/view.tsx").TemplateWorkbenchView;
          })[];
          return (
            leaves.find(
              (leaf) => leaf.view.originatingNote?.path === notePath,
            ) ?? leaves[0]
          )?.view;
        })()!;
        return [view.contentEl.ownerDocument, document].some((doc) =>
          Array.from(doc.querySelectorAll<HTMLElement>(".notice")).some(
            (notice) => notice.textContent.includes(updated),
          ),
        );
      },
      { notePath: note.path!, updated },
      {
        what: "an Obsidian notice with the note update confirmation text to appear",
      },
    );
    const after = await readFile(join(freshPath, note.path!), "utf-8");
    expect(after.split("---")[1]).toMatch(/^collections:/m);
    expect(noteBody(after).replace(managedRegion(after), "")).toBe(
      noteBody(before).replace(managedRegion(before), ""),
    );
    expect(after).toContain(personal);
    expect(await readFile(join(freshPath, other.path), "utf-8")).toBe(
      otherBefore,
    );
  }, 180000);

  it("keeps one Literature Note when create runs twice for one Item", async () => {
    const noteName =
      createTargetItem.literatureNoteName ?? createTargetItem.key;
    const profile = LITERATURE_NOTE_PROFILES.find(
      ({ id }) => id === createTargetItem.literatureNoteProfile,
    );
    const folder = profile?.bindings["note.literature-folder"] ?? "literatures";
    const notePath = `${folder}/${noteName}.md`;
    await cli([`vault=${run.vaultId}`, "delete", `path=${notePath}`]);

    await obRunUntil(
      run.vaultId,
      async ({ zotlit }, { createTargetItemKey }) => {
        return zotlit.services.bridge.runSync(
          zotlit.services.noteIndex.getNotesByItemKey(createTargetItemKey),
        ).length;
      },
      { createTargetItemKey: createTargetItem.key },
      {
        ready: (value) => value === 0,
        what: "Literature Notes indexed for the create target item to reach 0",
      },
    );

    const first = await createFixtureNote(run.vaultId, createTargetItem.itemID);
    expect(first.outcome).toBe("created");
    if (first.outcome !== "created") {
      throw new Error("The first create did not create a Literature Note");
    }

    await obRunUntil(
      run.vaultId,
      async ({ zotlit }, { createTargetItemKey }) => {
        return zotlit.services.bridge.runSync(
          zotlit.services.noteIndex.getNotesByItemKey(createTargetItemKey),
        ).length;
      },
      { createTargetItemKey: createTargetItem.key },
      {
        ready: (value) => value === 1,
        what: "Literature Notes indexed for the create target item to reach 1",
      },
    );

    const second = await createFixtureNote(
      run.vaultId,
      createTargetItem.itemID,
    );
    expect(second).toEqual({
      outcome: "refused",
      diagnostic: {
        code: "literature-note-exists",
        hint: "Open the existing Literature Note instead of creating another.",
        indexedKey: createTargetItem.key,
        paths: [first.path],
      },
    });

    await waitForOneIndexedNote(run.vaultId, createTargetItem.key);
  });

  it("creates a default note whose body renders once and imports no Child Note", async () => {
    const item = ITEMS.find(({ itemID }) => itemID === 1)!;
    const childNoteKey = "NNNNAAAA";

    await obRunUntil(
      run.vaultId,
      async ({ zotlit }) => {
        return (
          zotlit.services.bridge.runSync(
            zotlit.services.profile.resolveProfile("default"),
          )?.document === undefined
        );
      },
      undefined,
      { what: "the default Profile to resolve without a document" },
    );
    await using cleanup = new AsyncDisposableStack();
    const seeded = (await obRun(
      run.vaultId,
      async ({ app, zotlit }, { itemKey }) => {
        await zotlit.services.bridge.runPromise(
          zotlit.services.noteIndex.whenIndexed,
        );
        const notes = [];
        for (const note of zotlit.services.bridge.runSync(
          zotlit.services.noteIndex.getNotesByItemKey(itemKey),
        )) {
          const file = app.vault.getFileByPath(note.path)!;
          notes.push({ path: note.path, text: await app.vault.read(file) });
          await app.vault.delete(file);
        }
        return notes;
      },
      { itemKey: item.key },
    )) as { path: string; text: string }[];
    let created = "";
    cleanup.defer(async () => {
      await obRun(
        run.vaultId,
        async ({ app }, { createdNotePath, seeded }) => {
          const created = app.vault.getFileByPath(createdNotePath)!;
          if (created != null) await app.vault.delete(created);
          for (const { path, text } of seeded)
            await app.vault.create(path, text);
        },
        { createdNotePath: created, seeded },
      );
    });
    await waitForIndexedNotes(run.vaultId, item.key, 0);
    const markdownFiles = () =>
      obRun(
        run.vaultId,
        async ({ app }) => {
          return String(app.vault.getMarkdownFiles().length);
        },
        undefined,
      );
    const filesBefore = await markdownFiles();
    const importedNotes = () =>
      obRun(
        run.vaultId,
        async ({ zotlit }, { childNoteKey }) => {
          return String(
            zotlit.services.bridge.runSync(
              zotlit.services.noteIndex.getImportedNoteByNoteKey(childNoteKey),
            ).length,
          );
        },
        { childNoteKey },
      );
    const importedBefore = await importedNotes();

    const result = await createFixtureNote(run.vaultId, item.itemID, "default");
    expect(result.outcome).toBe("created");
    if (result.outcome !== "created")
      throw new Error("The default Profile did not create a Literature Note");
    created = result.path;
    const text = await readFile(join(e2eVaultPath, created), "utf-8");
    expect(noteBody(text)).toContain("## Annotations\n\n```zotquery\n");
    expect(text).not.toContain("%%zt-managed%%");
    expect(text).not.toContain("## Notes");
    expect(await markdownFiles()).toBe(String(Number(filesBefore) + 1));
    expect(await importedNotes()).toBe(importedBefore);

    const personal = "\nMy own reading of this paper.\n";
    await obRun(
      run.vaultId,
      async ({ app }, { created, personal }) => {
        await app.vault.append(app.vault.getFileByPath(created)!, personal);
      },
      { created, personal },
    );
    const before = await readFile(join(e2eVaultPath, created), "utf-8");
    const update = (await obRun(
      run.vaultId,
      async ({ app, zotlit }, { created, itemKey }) => {
        const result = await zotlit.services.noteFeature.updateNote(
          app.vault.getFileByPath(created)!,
          { indexedKey: itemKey, scope: "full" },
        );
        return {
          bodyUpdated: result.bodyUpdated,
          diagnostic: result.diagnostic ?? null,
        };
      },
      { created, itemKey: item.key },
    )) as { bodyUpdated: boolean; diagnostic: unknown };
    expect(update).toEqual({ bodyUpdated: false, diagnostic: null });
    const after = await readFile(join(e2eVaultPath, created), "utf-8");
    expect(noteBody(after)).toBe(noteBody(before));
    expect(after).toContain(personal);
    expect(await markdownFiles()).toBe(String(Number(filesBefore) + 1));
  });

  it("opens the PDF of the paper in ZotLit Reader from the attachment link that the built-in template writes", async () => {
    const pdf = ATTACHMENTS.find(({ key }) => key === "IANPDF25")!;
    const paper = ITEMS.find(({ itemID }) => itemID === pdf.parentItemID)!;
    await using cleanup = new AsyncDisposableStack();
    const seeded = await obRun(
      run.vaultId,
      async ({ app, zotlit }, { itemKey }) => {
        await zotlit.services.bridge.runPromise(
          zotlit.services.noteIndex.whenIndexed,
        );
        const notes: { path: string; text: string }[] = [];
        for (const note of zotlit.services.bridge.runSync(
          zotlit.services.noteIndex.getNotesByItemKey(itemKey),
        )) {
          const file = app.vault.getFileByPath(note.path)!;
          notes.push({ path: note.path, text: await app.vault.read(file) });
          await app.vault.delete(file);
        }
        return notes;
      },
      { itemKey: paper.key },
    );
    cleanup.defer(() =>
      obRun(
        run.vaultId,
        async ({ app }, { seeded }) => {
          for (const { path, text } of seeded)
            await app.vault.create(path, text);
        },
        { seeded },
      ),
    );
    await waitForIndexedNotes(run.vaultId, paper.key, 0);
    const result = await createFixtureNote(
      run.vaultId,
      pdf.parentItemID,
      "default",
    );
    if (result.outcome !== "created")
      throw new Error("The default Profile did not create a Literature Note");
    cleanup.defer(() =>
      obRun(
        run.vaultId,
        async ({ app }, { path }) => {
          await app.vault.delete(app.vault.getFileByPath(path)!);
        },
        { path: result.path },
      ),
    );
    const url = `obsidian://zotlit/open-in-reader?attachment-key=${pdf.key}`;
    const text = await readFile(join(e2eVaultPath, result.path), "utf-8");
    expect(text).toContain(`[${pdf.path}](${url})`);
    expect(text).not.toContain("file://");

    const opened = await obRun(
      run.vaultId,
      async ({ app, page }, { path, url }) => {
        const { until } = page;
        await using cleanup = new AsyncDisposableStack();
        const leaf = cleanup.adopt(app.workspace.getLeaf("tab"), (leaf) =>
          leaf.detach(),
        );
        await leaf.setViewState({
          type: "markdown",
          state: { file: path, mode: "preview" },
          active: true,
        });
        const link = await until("the attachment link to render", () =>
          [
            ...leaf.view.containerEl.querySelectorAll<HTMLAnchorElement>(
              "a.external-link",
            ),
          ].find((anchor) => anchor.getAttribute("href") === url),
        );
        const open = window.open.bind(window);
        cleanup.defer(() => {
          window.open = open;
        });
        const followed: string[] = [];
        window.open = (target) => {
          followed.push(String(target));
          return null;
        };
        link.click();
        const [target] = followed;
        if (target === undefined) throw new Error("The click followed no link");
        const { host, pathname, searchParams } = new URL(target);
        app.workspace.protocolHandler.handlers.get(`${host}${pathname}`)!(
          Object.fromEntries(searchParams),
        );
        const readers = () =>
          app.workspace.getLeavesOfType(page.reader.viewType);
        cleanup.defer(() => {
          for (const reader of readers()) reader.detach();
        });
        return await until("ZotLit Reader to show the PDF", () => {
          const reader = readers().find(
            ({ view }) =>
              (page.reader.readerOf(view)?.state.get().pageCount ?? 0) > 0,
          );
          return reader?.getDisplayText();
        });
      },
      { path: result.path, url },
    );
    expect(opened).toContain("ioannidis-2005");
  });

  it("creates through the citekey command with an explicitly chosen Profile", async () => {
    const defaultResult = await createFixtureNote(
      run.vaultId,
      defaultProfileTargetItem.itemID,
      "default",
    );
    expect(defaultResult.outcome).toBe("created");
    if (defaultResult.outcome !== "created") {
      throw new Error("The Default scenario did not create a Literature Note");
    }
    run.booksNotePath = `books/books-${booksProfileTargetItem.citationKey}.md`;
    await obRun(
      run.vaultId,
      async ({ app, zotlit }, { citationText }) => {
        zotlit.services.bridge.runSync(
          zotlit.services.settings.update({
            "citation.pandoc-citations": true,
            "citation.open-as-links": true,
          }),
        );
        const file = await app.vault.create(
          "Profile flow source.md",
          citationText,
        );
        const leaf = app.workspace.getLeaf(false);
        await leaf.openFile(file, { state: { mode: "source", source: true } });
        (leaf.view as import("obsidian").MarkdownView).editor.setCursor({
          line: 0,
          ch: 5,
        });
      },
      { citationText: `[@${booksProfileTargetItem.citationKey}]\n` },
    );
    await obRunUntil(
      run.vaultId,
      async ({ app }) => {
        return app.commands.executeCommandById("zotlit:open-citekey");
      },
      undefined,
      { what: "the open-citekey command to run and report success" },
    );
    const preselected = await selectSuggestion(
      run.vaultId,
      run.m.modal_profile_preselected(),
    );
    expect(preselected).toContain(run.m.settings_profile_default_name());
    expect(preselected).toContain(run.m.modal_profile_preselected());
    expect(preselected).not.toContain(booksProfile.label);
    await obRun(
      run.vaultId,
      async (_context, { booksProfileLabel }) => {
        const input =
          activeDocument.querySelector<HTMLInputElement>(".prompt input");
        input!.value = booksProfileLabel;
        input!.dispatchEvent(new Event("input", { bubbles: true }));
      },
      { booksProfileLabel: booksProfile.label },
    );
    const selected = await selectSuggestion(run.vaultId, run.booksNotePath);
    expect(selected).toContain(booksProfile.label);
    expect(selected).not.toContain(run.m.modal_profile_preselected());
    expect(selected).toContain(run.booksNotePath);
    await pressPromptKey(run.vaultId, "Enter");
    expect(
      await waitFor(async () =>
        (
          await readFile(join(e2eVaultPath, run.booksNotePath), "utf-8").catch(
            () => "",
          )
        ).includes("%%zt-managed%%"),
      ),
    ).toBe(true);
    expect(defaultResult.path.startsWith("literatures/")).toBe(true);

    const defaultContent = await readFile(
      join(e2eVaultPath, defaultResult.path),
      "utf-8",
    );
    const booksContent = await readFile(
      join(e2eVaultPath, run.booksNotePath),
      "utf-8",
    );
    expect(defaultContent).not.toContain("zotlit-profile:");
    expect(booksContent).toContain("zotlit-profile: Books (V1StGXR8Z5jd)");
    expect(booksContent).toContain(
      `zotlit-csl: ${booksProfile.bindings["citation.references-style"]}`,
    );
    expect(defaultContent).toContain("# ");
    expect(defaultContent).not.toContain("# Book profile:");
    expect(booksContent).toContain("# Book profile:");
    expect(booksContent).toContain("## Book details");
    expect(booksContent).toContain(
      `fixture-spread-title: ${booksProfileTargetItem.title}`,
    );
    expect(booksContent).toContain("fixture-spread-kind: journalArticle");

    expect(managedRegion(booksContent)).toContain(
      `Citation key: ${booksProfileTargetItem.citationKey}`,
    );
    await waitForOneIndexedNote(run.vaultId, defaultResult.indexedKey);
    const { indexedKey: booksIndexedKey } = await indexedNote(
      run.vaultId,
      booksProfileTargetItem.itemID,
    );
    expect(booksContent).toContain(booksIndexedKey);
    await waitForOneIndexedNote(run.vaultId, booksIndexedKey);
  });

  it("shares a Profile, imports the shared copy from the Profile picker, and replaces it with a later one", async () => {
    if (!run.booksNotePath) {
      const created = await createFixtureNote(
        run.vaultId,
        booksProfileTargetItem.itemID,
        booksProfile.id as ProfileId,
      );
      if (created.outcome !== "created")
        throw new Error("The Books Profile note was not created");
      run.booksNotePath = created.path;
    }
    const shared = { id: "Sh4Rd2QpX9Mn", label: "Shared books" };
    const importedPath = "templates/zotlit-profile.shared-books.md";
    const imported = () =>
      readFile(join(e2eVaultPath, importedPath), "utf-8").catch(() => "");
    const authorOf = (source: string) =>
      source
        .split("\n")
        .find((line) => line.startsWith("author: "))
        ?.replaceAll('"', "");
    await using cleanup = new AsyncDisposableStack();
    cleanup.defer(() =>
      obRunUntil(
        run.vaultId,
        async ({ app, zotlit }, { importedPath, sharedId }) => {
          app.setting.close();
          const file = app.vault.getFileByPath(importedPath);
          if (file) await app.vault.delete(file);
          return !zotlit.services.bridge
            .runSync(zotlit.services.profile.profiles)
            .some(({ id }) => id === sharedId);
        },
        { importedPath, sharedId: shared.id },
        { what: "the imported Profile to leave the Profile list" },
      ).then(() => {}),
    );
    await obRun(
      run.vaultId,
      () => window.__ztMemoryClipboard!.clear(),
      undefined,
    );
    const books = await readFile(
      join(e2eVaultPath, `templates/${booksProfile.document}`),
      "utf-8",
    );

    await openProfilesSettings(run.vaultId, "settings_page_profiles");
    await obRunUntil(
      run.vaultId,
      async ({ app, page }, { profileLabel, moreActionsLabel, shareLabel }) => {
        const row = Array.from(
          app.setting.containerEl.querySelectorAll<HTMLElement>(
            ".setting-item",
          ),
        ).find(
          (row) =>
            row.querySelector(".setting-item-name")?.textContent ===
            profileLabel,
        );
        const button = row?.querySelector<HTMLElement>(
          `[aria-label="${moreActionsLabel}"]`,
        );
        if (!button) return false;
        page.press(button, moreActionsLabel);
        (await page.menu(moreActionsLabel)).press(shareLabel);
        return true;
      },
      {
        profileLabel: booksProfile.label,
        moreActionsLabel: run.m.workbench_more_actions(),
        shareLabel: run.m.settings_profile_share(),
      },
      { what: "Share in the menu of the Books Profile" },
    );
    await obRunUntil(
      run.vaultId,
      ({ app }, { authorLabel }) => {
        const modal = Array.from(
          app.setting.containerEl.ownerDocument.querySelectorAll(".modal"),
        ).at(-1);
        const input = Array.from(
          modal?.querySelectorAll<HTMLElement>(".setting-item") ?? [],
        )
          .find(
            (row) =>
              row.querySelector(".setting-item-name")?.textContent ===
              authorLabel,
          )
          ?.querySelector("input");
        if (!input) return false;
        input.value = "Research group";
        input.dispatchEvent(new Event("input", { bubbles: true }));
        return true;
      },
      { authorLabel: run.m.profile_share_author() },
      { what: "the Author field of the Share dialog" },
    );
    await clickModalButton(run.vaultId, run.m.profile_share_copy(), "settings");
    const bundle = await obRunUntil(
      run.vaultId,
      () => window.__ztMemoryClipboard!.readText(),
      undefined,
      {
        ready: (text) => text !== "",
        what: "the shared Profile to reach the clipboard",
      },
    );
    expect(bundle).toContain(`id: ${booksProfile.id}`);
    expect(authorOf(bundle)).toBe("author: Research group");
    await clickModalButton(run.vaultId, run.m.modal_cancel(), "settings");

    const received = bundle
      .replace(booksProfile.id, shared.id)
      .replace(/^name: .*$/m, `name: ${shared.label}`);
    const importToFinish = () =>
      obRunUntil(
        run.vaultId,
        () => activeDocument.querySelector(".modal") === null,
        undefined,
        { what: "the Import dialog to close after the import" },
      );
    const copyText = (text: string) =>
      obRun(
        run.vaultId,
        (_context, { text }) => window.__ztMemoryClipboard!.writeText(text),
        { text },
      );
    await copyText(received);
    await obRunUntil(
      run.vaultId,
      async ({ app }, { notePath }) => {
        app.setting.close();
        await app.workspace
          .getLeaf(false)
          .openFile(app.vault.getFileByPath(notePath)!);
        return app.commands.executeCommandById(
          "zotlit:switch-literature-note-profile",
        );
      },
      { notePath: run.booksNotePath },
      { what: "the command that switches the Profile of the open note" },
    );
    await obRunUntil(
      run.vaultId,
      (_context, { importLabel }) => {
        const button = Array.from(
          activeDocument.querySelectorAll<HTMLButtonElement>(".prompt button"),
        ).find(({ textContent }) => textContent === importLabel);
        button?.focus();
        return button !== undefined && activeDocument.activeElement === button;
      },
      { importLabel: run.m.profile_import_from_text_file() },
      { what: "the import button of the Profile picker to take focus" },
    );
    await obRun(
      run.vaultId,
      ({ page }) => page.input.sendKey("Enter"),
      undefined,
    );
    await selectSuggestion(run.vaultId, run.m.profile_import_clipboard());
    await pressPromptKey(run.vaultId, "Enter");
    await clickModalButton(run.vaultId, run.m.profile_import_confirm());
    await importToFinish();
    expect(authorOf(await imported())).toBe("author: Research group");
    expect(await imported()).toContain(`id: ${shared.id}`);
    expect(
      await readFile(join(e2eVaultPath, run.booksNotePath), "utf-8"),
    ).toContain(`zotlit-profile: ${booksProfile.label} (${booksProfile.id})`);

    await copyText(received.replace(/^author: .*$/m, "author: Second group"));
    await obRunUntil(
      run.vaultId,
      ({ app }) => app.commands.executeCommandById("zotlit:import-profile"),
      undefined,
      { what: "the command that imports a Profile" },
    );
    await selectSuggestion(run.vaultId, run.m.profile_import_clipboard());
    await pressPromptKey(run.vaultId, "Enter");
    await clickModalButton(run.vaultId, run.m.profile_import_replace());
    await importToFinish();
    expect(authorOf(await imported())).toBe("author: Second group");
    expect(
      await readFile(
        join(e2eVaultPath, `templates/${booksProfile.document}`),
        "utf-8",
      ),
    ).toBe(books);
  });

  it("refuses an update whose open note switched its Profile in unsaved text", async () => {
    const original = await readFile(
      join(e2eVaultPath, run.booksNotePath),
      "utf-8",
    );
    const stampLine = `zotlit-profile: ${booksProfile.label} (${booksProfile.id})\n`;
    expect(original).toContain(stampLine);
    const edited = original.replace(stampLine, "");
    await clearNotices(run.vaultId);
    await obRun(
      run.vaultId,
      async ({ app }, { booksNotePath, edited }) => {
        const file = app.vault.getFileByPath(booksNotePath)!;
        const leaf = app.workspace.getLeaf(false);
        await leaf.openFile(file, { state: { mode: "source", source: true } });
        (leaf.view as import("obsidian").MarkdownView).editor.setValue(edited);
        return app.commands.executeCommandById("zotlit:update-note");
      },
      { booksNotePath: run.booksNotePath, edited },
    );
    await obRunUntil(
      run.vaultId,
      async ({ page }, { noticeText }) => {
        return page
          .windowDocuments()
          .some((doc) =>
            Array.from(doc.querySelectorAll<HTMLElement>(".notice")).some(
              (notice) => notice.textContent.includes(noticeText),
            ),
          );
      },
      { noticeText: run.m.notice_literature_note_profile_changed() },
      {
        what: "a notice refusing the update over an unsaved Profile switch to appear",
      },
    );
    expect(
      await obRun(
        run.vaultId,
        async ({ app }, { edited }) => {
          return (
            (
              app.workspace.getActiveFileView() as import("obsidian").MarkdownView
            )?.getViewData() === edited
          );
        },
        { edited },
      ),
    ).toBe(true);
    await obRun(
      run.vaultId,
      async ({ app }, { original }) => {
        const view =
          app.workspace.getActiveFileView() as import("obsidian").MarkdownView;
        view.editor.setValue(original);
        await view.save();
      },
      { original },
    );
    expect(
      await waitFor(
        async () =>
          (await readFile(join(e2eVaultPath, run.booksNotePath), "utf-8")) ===
          original,
      ),
    ).toBe(true);
  });

  it("creates missing notes only when the Update notes dialog is asked to", async () => {
    const offersCreation = async (create: boolean) => {
      await obRunUntil(
        run.vaultId,
        async ({ app }) => {
          return app.commands.executeCommandById("zotlit:update-notes");
        },
        undefined,
        { tries: 20, what: "the zotlit update-notes command to run" },
      );
      if (create)
        await obRun(
          run.vaultId,
          async () => {
            activeDocument
              .querySelector<HTMLInputElement>(".modal input[type=checkbox]")
              ?.click();
          },
          undefined,
        );
      await clickModalButton(run.vaultId, run.m.modal_update_notes_all());
      const confirmation = await obRunUntil(
        run.vaultId,
        async () => {
          const modal = activeDocument.querySelector<HTMLElement>(".modal");
          if (!modal?.querySelector(".modal-button-container button.mod-cta"))
            return null;
          return {
            creates:
              modal.querySelector('[data-profile-choice-scope="all-new"]') !==
              null,
          };
        },
        undefined,
        {
          ready: (value) => value !== null,
          what: "the batch confirmation of the Update notes dialog",
        },
      );
      await clickModalButton(run.vaultId, run.m.modal_cancel());
      return confirmation;
    };
    expect(await offersCreation(false)).toEqual({ creates: false });
    expect(await offersCreation(true)).toEqual({ creates: true });
  });

  it("updates the active note from the Update notes dialog", async () => {
    await clearNotices(run.vaultId);
    await obRun(
      run.vaultId,
      async ({ app }, { booksNotePath }) => {
        await app.workspace
          .getLeaf(false)
          .openFile(app.vault.getFileByPath(booksNotePath)!);
        return app.commands.executeCommandById("zotlit:update-notes");
      },
      { booksNotePath: run.booksNotePath },
    );
    await clickModalButton(run.vaultId, run.m.modal_update_notes_active());
    await obRunUntil(
      run.vaultId,
      async ({ page }, { messages }) =>
        page
          .windowDocuments()
          .some((doc) =>
            Array.from(doc.querySelectorAll<HTMLElement>(".notice")).some(
              (notice) =>
                messages.some((text) => notice.textContent.includes(text)),
            ),
          ),
      {
        messages: [
          run.m.notice_updated_note(),
          run.m.notice_updated_note_no_managed_block(),
        ],
      },
      { what: "the notice of the active note's update" },
    );
  });

  it("opens the help page from an update that cannot write the note", async () => {
    await using cleanup = new AsyncDisposableStack();
    const path = join(e2eVaultPath, run.booksNotePath);
    await obRun(
      run.vaultId,
      async ({ app, page }, { booksNotePath }) => {
        const file = app.vault.getFileByPath(booksNotePath)!;
        await app.workspace.getLeaf(false).openFile(file);
        await app.fileManager.processFrontMatter(
          file,
          (frontmatter: Record<string, unknown>) => {
            frontmatter["fixture-spread-title"] = "stale";
          },
        );
        await page.until(
          "the metadata cache to hold the stale property",
          () =>
            app.metadataCache.getFileCache(file)?.frontmatter?.[
              "fixture-spread-title"
            ] === "stale",
        );
      },
      { booksNotePath: run.booksNotePath },
    );
    const stale = await readFile(path, "utf-8");
    expect(stale).toContain("fixture-spread-title: stale");
    const { mode } = await stat(path);
    cleanup.defer(() => chmod(path, mode));
    await chmod(path, 0o444);
    await clearNotices(run.vaultId);

    const opened = await obRun(
      run.vaultId,
      async ({ app, page }, { help }) => {
        const native = window.open;
        let url: string | null = null;
        window.open = (target) => {
          url = String(target);
          return null;
        };
        try {
          app.commands.executeCommandById("zotlit:update-note");
          page.press(
            await page.until("the failed update offers help", () =>
              [
                ...activeDocument.querySelectorAll<HTMLElement>(".notice-cta"),
              ].find((button) => button.textContent === help),
            ),
            help,
          );
          return await page.until("the help page opens", () => url);
        } finally {
          window.open = native;
        }
      },
      { help: run.m.notice_get_help() },
    );
    expect(opened).toBe("https://zotlit.com/community");
    expect(await readFile(path, "utf-8")).toBe(stale);
  });

  it("links Citations and Zotero Integration notes to Zotero and leaves other notes unchanged", async () => {
    const folder = "Migrated notes";
    const groupKey = (key: string) => {
      const item = ITEMS.find((candidate) => candidate.key === key)!;
      const { groupID } = LIBRARIES.find(
        ({ libraryID }) => libraryID === item.libraryID,
      )!;
      return {
        item,
        groupID,
        indexedKey: groupID === null ? key : `${key}g${groupID}`,
      };
    };
    const engelbart = groupKey("ENGBT62A");
    const wang = groupKey("CHNSEG5A");
    const notes = {
      citations: {
        path: `${folder}/@${engelbart.item.citationKey}.md`,
        text: "---\ntitle: Augmenting Human Intellect\ntags: [reading]\n---\n# Notes\n\nSee [[@bushAsWeMayThink1945]].\n",
      },
      integration: {
        path: `${folder}/Changjiang urbanization.md`,
        text: `---\n# Zotero Integration\ndesktopURI: zotero://select/groups/${wang.groupID}/items/CHNSEG5A\nyear: 2015\n---\n> [!cite]\n> Wang 2015\n`,
      },
      ambiguous: {
        path: `${folder}/@duplicateAcross2019.md`,
        text: "# Duplicate\n",
      },
      unknown: {
        path: `${folder}/@nonexistentCitekeyForSmokeTest2099.md`,
        text: "# Missing\n",
      },
    };
    await using cleanup = new AsyncDisposableStack();
    cleanup.defer(() =>
      obRun(
        run.vaultId,
        async ({ app }, { folder }) => {
          const held = app.vault.getFolderByPath(folder);
          if (held) await app.vault.delete(held, true);
        },
        { folder },
      ),
    );
    await obRun(
      run.vaultId,
      async ({ app, page }, { folder, notes }) => {
        await app.vault.createFolder(folder);
        for (const { path, text } of notes) await app.vault.create(path, text);
        await page.until("the migrated notes indexed", () =>
          notes.every(
            ({ path }) =>
              app.metadataCache.getCache(path) !== null &&
              app.metadataCache.getCache(path) !== undefined,
          ),
        );
      },
      { folder, notes: Object.values(notes) },
    );

    await obRun(
      run.vaultId,
      async ({ app }) => {
        app.vault.setConfig("settingsPopoutWindow", false);
        app.setting.open();
        app.setting.openTabById("zotlit");
      },
      undefined,
    );
    cleanup.defer(() =>
      obRun(run.vaultId, async ({ app }) => app.setting.close(), undefined),
    );
    await clickModalButton(
      run.vaultId,
      run.m.settings_link_notes_action(),
      "settings",
    );
    const settingsFolder = await obRunUntil(
      run.vaultId,
      async ({ app }) =>
        app.setting.containerEl.ownerDocument.querySelector<HTMLInputElement>(
          ".modal [data-link-notes-field=folder]",
        )?.value ?? null,
      undefined,
      {
        ready: (value) => value !== null,
        what: "the link dialog opened from the settings button",
      },
    );
    expect(settingsFolder).toBe("literatures");
    await clickModalButton(run.vaultId, run.m.modal_cancel(), "settings");
    await obRun(run.vaultId, async ({ app }) => app.setting.close(), undefined);

    await obRun(
      run.vaultId,
      async ({ app }) =>
        app.commands.executeCommandById("zotlit:link-existing-notes"),
      undefined,
    );
    await obRunUntil(
      run.vaultId,
      async (_context, { folder }) => {
        const input = activeDocument.querySelector<HTMLInputElement>(
          ".modal [data-link-notes-field=folder]",
        );
        if (!input) return false;
        input.value = folder;
        input.dispatchEvent(new Event("input", { bubbles: true }));
        return true;
      },
      { folder },
      { what: "the folder field of the link dialog" },
    );
    await clickModalButton(run.vaultId, run.m.link_notes_folder_continue());

    await clearNotices(run.vaultId);
    await clickModalButton(
      run.vaultId,
      run.m.link_notes_confirm_button({ count: 2 }),
    );
    const summary = run.m.link_notes_summary({
      linked: 2,
      alreadyLinked: 0,
      skipped: 2,
      failed: 0,
    });
    await obRunUntil(
      run.vaultId,
      async ({ page }, { summary }) =>
        page
          .windowDocuments()
          .some((doc) =>
            Array.from(doc.querySelectorAll(".notice")).some((notice) =>
              notice.textContent.includes(summary),
            ),
          ),
      { summary },
      { what: "the notice with the link counts" },
    );
    await clickModalButton(run.vaultId, run.m.batch_update_close());

    const read = (path: string) => readFile(join(e2eVaultPath, path), "utf-8");
    const withKey = (text: string, indexedKey: string) =>
      text.replace(/\n---\n/, `\nzotero-key: ${indexedKey}\n---\n`);
    expect(await read(notes.citations.path)).toBe(
      withKey(notes.citations.text, engelbart.indexedKey),
    );
    expect(await read(notes.integration.path)).toBe(
      withKey(notes.integration.text, wang.indexedKey),
    );
    expect(await read(notes.ambiguous.path)).toBe(notes.ambiguous.text);
    expect(await read(notes.unknown.path)).toBe(notes.unknown.text);
  });

  it("renders a Literature Note via the update-all-notes batch operation", async () => {
    const noteName = targetItem.literatureNoteName ?? targetItem.key;
    const notePath = join(e2eVaultPath, "literatures", `${noteName}.md`);
    if (run.booksNotePath === "") {
      throw new Error("The Books Profile note was not created");
    }

    await obRunUntil(
      run.vaultId,
      async ({ app }, { booksNotePath }) => {
        const file = app.vault.getFileByPath(booksNotePath)!;
        if (file == null || file.extension !== "md") {
          return "missing";
        }
        await app.fileManager.processFrontMatter(
          file,
          function (frontmatter: Record<string, unknown>) {
            frontmatter["fixture-obsolete"] = "stale";
            frontmatter["fixture-spread-title"] = "stale";
            frontmatter["fixture-spread-kind"] = "stale";
            frontmatter["fixture-manual"] = "mine";
          },
        );
        return "seeded";
      },
      { booksNotePath: run.booksNotePath },
      {
        ready: (value) => value === "seeded",
        what: "the Books note front matter to be seeded with stale fixture values",
      },
    );
    await obRunUntil(
      run.vaultId,
      async ({ app }, { booksNotePath }) => {
        return (
          app.metadataCache.getFileCache(
            app.vault.getFileByPath(booksNotePath)!,
          )?.frontmatter?.["fixture-manual"] === "mine"
        );
      },
      { booksNotePath: run.booksNotePath },
      {
        what: "the metadata cache to hold fixture-manual as mine on the Books note",
      },
    );

    await using notices = await observeNotices(run.vaultId);
    await using frames = await recordFrames(run.vaultId);
    await obRunUntil(
      run.vaultId,
      async ({ app }) => {
        return app.commands.executeCommandById("zotlit:update-all-notes");
      },
      undefined,
      {
        tries: 20,
        what: "the zotlit update-all-notes command to run and report success",
      },
    );

    await clickModalButton(run.vaultId, run.m.batch_update_confirm_button());
    await obRunUntil(
      run.vaultId,
      async (_context, { closeButtonText }) => {
        return Array.from(
          activeDocument.querySelectorAll<HTMLElement>(".modal button"),
        ).some((button) => button.textContent.trim() === closeButtonText);
      },
      { closeButtonText: run.m.batch_update_close() },
      { what: "the update-all-notes result modal to show its Close button" },
    );
    const defaultCount =
      ITEMS.filter((item) => item.libraryID === 1 && !DEMO_ITEMS.includes(item))
        .length + 1;
    const demoBookCount = DEMO_ITEMS.filter(
      (item) => item.itemType === "book",
    ).length;
    for (const [label, count] of [
      [run.m.settings_profile_default_name(), defaultCount],
      [booksProfile.label, 1],
    ] as const) {
      const updated = run.m.batch_profile_updated({ count, label });
      expect((await notices.read()).join("\n")).toContain(updated);
    }
    for (const [label, count] of [
      [
        run.m.settings_profile_default_name(),
        5 + DEMO_ITEMS.length - demoBookCount,
      ],
      [booksProfile.label, demoBookCount],
    ] as const) {
      const created = run.m.batch_profile_created({ count, label });
      expect((await notices.read()).join("\n")).toContain(created);
    }
    await clickModalButton(run.vaultId, run.m.batch_update_close());
    const painted = await frames.read();
    console.info("update-all frame gaps", painted);
    expect(painted.frames).toBeGreaterThan(1);
    checkPerformanceBudgets(() => {
      expect(painted.maxFrameGapMs).toBeLessThan(250);
      expect(painted.longestTaskMs).toBeLessThan(250);
    });

    let content = "";
    const rendered = await waitFor(async () => {
      content = await readFile(notePath, "utf-8").catch(() => "");
      return content.includes("related:");
    }, 40);

    expect(rendered).toBe(true);
    expect(content).toContain(`zotero-key: ${targetItem.key}`);
    expect(content).toContain(`citekey: ${targetItem.citationKey}`);
    expect(content).toContain(`# ${targetItem.title}`);
    expect(content).toContain("related:");
    expect(content).toContain("collections:");

    let managedFrontmatter: ManagedFrontmatterReport | undefined;
    const managedFrontmatterApplied = await waitFor(async () => {
      const response = await obRun(
        run.vaultId,
        async ({ app }, { booksNotePath }) => {
          const file = app.vault.getFileByPath(booksNotePath)!;
          const frontmatter: Record<string, unknown> | undefined =
            file != null
              ? app.metadataCache.getFileCache(file)?.frontmatter
              : undefined;
          return JSON.stringify({
            title: frontmatter?.["fixture-title"],
            kind: frontmatter?.["fixture-kind"],
            spreadTitle: frontmatter?.["fixture-spread-title"],
            spreadKind: frontmatter?.["fixture-spread-kind"],
            manual: frontmatter?.["fixture-manual"],
            obsolete: frontmatter
              ? Object.prototype.hasOwnProperty.call(
                  frontmatter,
                  "fixture-obsolete",
                )
              : false,
          });
        },
        { booksNotePath: run.booksNotePath },
      ).catch(() => "");
      if (response === "") return false;
      managedFrontmatter = JSON.parse(response) as ManagedFrontmatterReport;
      return (
        managedFrontmatter.title === booksProfileTargetItem.title &&
        managedFrontmatter.kind === "reference/article" &&
        managedFrontmatter.spreadTitle === booksProfileTargetItem.title &&
        managedFrontmatter.spreadKind === "journalArticle" &&
        !managedFrontmatter.obsolete
      );
    }, 40);

    expect(managedFrontmatterApplied).toBe(true);
    expect(managedFrontmatter).toEqual({
      title: booksProfileTargetItem.title,
      kind: "reference/article",
      spreadTitle: booksProfileTargetItem.title,
      spreadKind: "journalArticle",
      manual: "mine",
      obsolete: false,
    });

    await waitForOneIndexedNote(run.vaultId, createTargetItem.key);
  });

  it("creates under a document match and reports the matched Profile and path", async () => {
    const bookItem = ITEMS.find((item) => item.itemID === 61)!;
    const seededPath = `literatures/${bookItem.literatureNoteName ?? bookItem.key}.md`;
    const notePath = `books/books-${bookItem.citationKey}.md`;
    await cli([`vault=${run.vaultId}`, "delete", `path=${seededPath}`]);
    await waitForIndexedNotes(run.vaultId, bookItem.key, 0);
    await suite.openMatchEditor();
    await suite.shapeCondition(0, "item-type", "book");
    await suite.addLibraryCondition("personal");
    await suite.saveMatch(suite.bookMatch);
    const description = run.m.settings_profile_match_status({
      state: "evaluable",
    });
    await obRunUntil(
      run.vaultId,
      async ({ app }, { booksProfileLabel, description }) => {
        return Array.from(
          app.setting.containerEl.querySelectorAll<HTMLElement>(
            ".setting-item",
          ),
        ).some(
          (el) =>
            el.querySelector<HTMLElement>(".setting-item-name")?.textContent ===
              booksProfileLabel &&
            el
              .querySelector<HTMLElement>(".setting-item-description")
              ?.textContent?.includes(description),
        );
      },
      { booksProfileLabel: booksProfile.label, description },
      {
        what: "the Books Profile row in settings to show the matched document description",
      },
    );
    await obRun(
      run.vaultId,
      async ({ app }) => {
        app.setting.close();
      },
      undefined,
    );
    await using notices = await observeNotices(run.vaultId);
    await suite.quickSwitchCreate(bookItem);
    expect(
      await waitFor(async () =>
        (
          await readFile(join(e2eVaultPath, notePath), "utf-8").catch(() => "")
        ).includes("%%zt-managed%%"),
      ),
    ).toBe(true);
    expect(
      await obRun(
        run.vaultId,
        async (_context) => {
          return !!activeDocument.querySelector<HTMLElement>(".prompt");
        },
        undefined,
      ),
    ).toBe(false);
    await expect
      .poll(() => notices.read(), { timeout: 5000 })
      .toContain(
        run.m.notice_created_note_from_match({
          reason: run.m.profile_match_selected({ profile: booksProfile.label }),
          path: notePath,
        }),
      );
    expect(await readFile(join(e2eVaultPath, notePath), "utf-8")).toContain(
      `zotlit-profile: Books (${booksProfile.id})`,
    );
    await waitForOneIndexedNote(run.vaultId, bookItem.key);

    await cli([`vault=${run.vaultId}`, "delete", `path=${notePath}`]);
    await waitForIndexedNotes(run.vaultId, bookItem.key, 0);
    await obRun(
      run.vaultId,
      async ({ app, zotlit }, { fileContent }) => {
        zotlit.services.bridge.runSync(
          zotlit.services.settings.update({
            "citation.pandoc-citations": true,
            "citation.open-as-links": true,
          }),
        );
        const file = await app.vault.create(
          "Match flow source.md",
          fileContent,
        );
        const leaf = app.workspace.getLeaf(false);
        await leaf.openFile(file, { state: { mode: "source", source: true } });
        (leaf.view as import("obsidian").MarkdownView).editor.setCursor({
          line: 0,
          ch: 5,
        });
      },
      { fileContent: `[@${bookItem.citationKey}]\n` },
    );
    await obRunUntil(
      run.vaultId,
      async ({ app }) => {
        return app.commands.executeCommandById("zotlit:open-citekey");
      },
      undefined,
      {
        what: "the open-citekey command to run from the document-match creation flow",
      },
    );
    expect(
      await waitFor(async () =>
        (
          await readFile(join(e2eVaultPath, notePath), "utf-8").catch(() => "")
        ).includes("%%zt-managed%%"),
      ),
    ).toBe(true);
    expect(
      await obRun(
        run.vaultId,
        async (_context) => {
          return !!activeDocument.querySelector<HTMLElement>(".prompt");
        },
        undefined,
      ),
    ).toBe(false);
    await expect
      .poll(() => notices.read(), { timeout: 5000 })
      .toContain(
        run.m.notice_created_note_from_match({
          reason: run.m.profile_match_selected({ profile: booksProfile.label }),
          path: notePath,
        }),
      );
    await waitForOneIndexedNote(run.vaultId, bookItem.key);
    await cli([`vault=${run.vaultId}`, "delete", `path=${notePath}`]);
    await waitForIndexedNotes(run.vaultId, bookItem.key, 0);
  });

  it("checks a Profile Match against a chosen Item and marks a mistake on its row", async () => {
    const bookItem = ITEMS.find((item) => item.itemID === 61)!;
    const articleItem = ITEMS.find((item) => item.itemID === 1)!;
    await using cleanup = new AsyncDisposableStack();
    await suite.restoreWorkbenchDocument(
      cleanup,
      `templates/${booksProfile.document}`,
    );
    cleanup.defer(() =>
      obRun(run.vaultId, ({ app }) =>
        app.workspace.detachLeavesOfType("zotlit-template-data-explorer"),
      ),
    );
    await suite.writeMatch(booksProfile, suite.bookMatch);
    await suite.openMatchEditor();
    const resultFor = async (key: string) => {
      let text = "";
      await waitFor(async () => {
        text = await obRun(
          run.vaultId,
          async ({ app }, { key }) => {
            const view = app.workspace.activeLeaf!
              .view as import("@zotlit/template-workbench/desktop/view/view.tsx").TemplateWorkbenchView;
            if (view.getState().itemIndexedKey !== key)
              await view.setState(
                { ...view.getState(), itemIndexedKey: key },
                { history: false },
              );
            const result = view.contentEl.querySelector<HTMLElement>(
              '[data-part="result"]',
            );
            return result?.getAttribute("data-state") === "loading"
              ? "loading"
              : (result?.textContent ?? "loading");
          },
          { key },
        );
        return text !== "loading";
      });
      return text;
    };
    expect(await resultFor(bookItem.key)).toBe(
      run.m.workbench_match_result_yes(),
    );
    expect(await resultFor(articleItem.key)).toBe(
      run.m.workbench_match_result_no(),
    );
    await suite.writeMatch(booksProfile, {
      and: ['itemType == "book"', 'tags.contain("Read")'],
    });
    let rows: (string | null)[] = [];
    expect(
      await waitFor(async () => {
        rows = await obRun(
          run.vaultId,
          async ({ page }) => {
            return Array.from(
              page
                .workbench()
                ?.contentEl?.querySelectorAll<HTMLElement>(
                  "[data-condition-row]",
                ) ?? [],
            ).map(
              (row) =>
                row.querySelector<HTMLElement>("[role=alert]")?.textContent ??
                null,
            );
          },
          undefined,
        );
        return rows.length === 2 && rows[1] !== null;
      }),
    ).toBe(true);
    expect(rows[0]).toBeNull();
    expect(rows[1]).toContain("contain");
    const underlines = async (expected: string) => {
      let marks: string[][] = [];
      await waitFor(async () => {
        marks = await obRun(
          run.vaultId,
          async ({ page }) => {
            return Array.from(
              page
                .workbench()
                ?.contentEl?.querySelectorAll<HTMLElement>(
                  "[data-condition-row]",
                ) ?? [],
            ).map((row) =>
              Array.from(
                row.querySelectorAll<HTMLElement>(".cm-lintRange-error"),
              ).map((n) => n.textContent),
            );
          },
          undefined,
        );
        return marks[1]?.join() === expected;
      });
      return marks;
    };
    expect(await underlines("contain")).toEqual([[], ["contain"]]);
    await suite.writeMatch(booksProfile, {
      and: ['itemType == "book"', "title =="],
    });
    expect(await underlines("==")).toEqual([[], ["=="]]);
    expect(
      await obRun(
        run.vaultId,
        async ({ app, page }) => {
          const { press, until } = page;
          const { trusted } = page;
          const view = app.workspace.activeLeaf!
            .view as import("@zotlit/template-workbench/desktop/view/view.tsx").TemplateWorkbenchView;
          const el = view.contentEl;
          const input = trusted(el.win);
          const contents = (
            el.win as Window & {
              electronWindow: { webContents: import("electron").WebContents };
            }
          ).electronWindow.webContents;
          const mod = process.platform === "darwin" ? "meta" : "control";
          const rows = el.querySelectorAll<HTMLElement>("[data-condition-row]");
          const content =
            rows[1]?.querySelector<CodeMirrorElement>(".cm-content");
          if (!content) throw new Error("Missing: expression field");
          const editor = content.cmTile!.root.view;
          await input.click(content);
          editor.dispatch({ selection: { anchor: editor.state.doc.length } });
          await contents.insertText(" x");
          await until("the typing reaches the Match", () =>
            view.controller.source.includes("title == x"),
          );
          await input.key("z", [mod]);
          await until(
            "undo takes the typing out of the field and the Match",
            () =>
              editor.state.doc.toString() === "title ==" &&
              !view.controller.source.includes("title == x"),
          );
          const select =
            rows[0]!.querySelector<HTMLButtonElement>("[role=combobox]");
          press(select, "the first select");
          const popup = await until("the select opens", () =>
            el.doc.querySelector<HTMLElement>("[data-select-popup]"),
          );
          const search = await until(
            "focus in its search",
            () =>
              el.doc.activeElement ===
                popup.querySelector<HTMLInputElement>("input") &&
              (el.doc.activeElement as HTMLInputElement),
          );
          await contents.insertText("ab");
          await until("the search is typed", () => search.value === "ab");
          const before = view.controller.source;
          await input.key("z", [mod]);
          contents.undo();
          await until(
            "the search undoes its own text",
            () => search.value !== "ab",
          );
          const kept = view.controller.source === before;
          await input.key("Escape");
          return kept;
        },
        undefined,
      ),
    ).toBe(true);
  });

  it("keeps per-Item matches in a mixed-Library batch with one unmatched-or-overlap fallback", async () => {
    const bookItem = ITEMS.find((item) => item.itemID === 61)!;
    const sharedItem = ITEMS.find((item) => item.itemID === 6)!;
    const preprintItem = ITEMS.find((item) => item.itemID === 57)!;
    const labItem = ITEMS.find((item) => item.itemID === 9)!;
    const sharedLibrary = LIBRARIES.find(
      ({ libraryID }) => libraryID === sharedItem.libraryID,
    )!;
    const labLibrary = LIBRARIES.find(
      ({ libraryID }) => libraryID === labItem.libraryID,
    )!;
    const creating = [bookItem, sharedItem, preprintItem, labItem];
    const booksProfileTargetExists =
      (await indexedNote(run.vaultId, booksProfileTargetItem.itemID)).path !==
      null;
    for (const item of creating) {
      const note = await indexedNote(run.vaultId, item.itemID);
      if (note.path)
        await cli([`vault=${run.vaultId}`, "delete", `path=${note.path}`]);
      await waitForIndexedNotes(run.vaultId, note.indexedKey, 0);
    }
    const articlesSource = (
      await readFile(
        join(e2eVaultPath, "templates", booksProfile.document),
        "utf-8",
      )
    )
      .replace(`id: ${booksProfile.id}`, `id: ${suite.articlesProfile.id}`)
      .replace("name: Books", "name: Articles")
      .replace("folder: books", "folder: articles")
      .replace("filename: 'books-", "filename: 'articles-");
    await writeFile(
      join(e2eVaultPath, "templates", suite.articlesProfile.document),
      articlesSource,
    );
    const labMatch = `library == "group:${labLibrary.groupID}"`;
    await suite.writeMatch(booksProfile, { or: [suite.bookMatch, labMatch] });
    await suite.writeMatch(suite.articlesProfile, {
      or: [
        {
          and: [
            'itemType == "journalArticle"',
            `library == "group:${sharedLibrary.groupID}"`,
          ],
        },
        labMatch,
      ],
    });
    const server = (await obRun(
      run.vaultId,
      async ({ app, zotlit }) => {
        const services = zotlit.services;
        const settings = services.bridge.runSync(services.settings.current);
        const token = await services.bridge.runPromise(
          services.zoteroPref.get("zotlit.localToken"),
        );
        return {
          hostname: settings["server.hostname"],
          port: services.bridge.runSync(services.localServer.effectivePort),
          token: typeof token === "string" ? token : "",
          version: app.plugins.plugins.zotlit?.manifest.version ?? "",
        };
      },
      undefined,
    )) as { hostname: string; port: number; token: string; version: string };
    const pushed = await fetch(
      `http://${server.hostname}:${server.port}/zotlit/v1/literature-notes`,
      {
        method: "PUT",
        headers: {
          "content-type": "application/json",
          "x-zotlit-client-version": server.version,
          authorization: `Bearer ${server.token}`,
        },
        body: JSON.stringify({
          items: [...creating, booksProfileTargetItem, targetItem].map(
            ({ itemID }) => itemID,
          ),
        }),
      },
    );
    expect(pushed.status).toBe(204);
    await obRunUntil(
      run.vaultId,
      async (_context, { confirmButtonText }) => {
        return Array.from(
          Array.from(activeDocument.querySelectorAll<HTMLElement>(".modal"))
            .at(-1)
            ?.querySelectorAll<HTMLButtonElement>("button") ?? [],
        ).some((button) => button.textContent.trim() === confirmButtonText);
      },
      { confirmButtonText: run.m.batch_update_confirm_button() },
      { what: "the topmost modal to show the batch confirm button" },
    );
    const bookPath = `books/books-${bookItem.citationKey}.md`;
    const articlesPath = `articles/articles-${sharedItem.citationKey}.md`;
    const preprintPath = `books/books-${preprintItem.citationKey}.md`;
    const labPath = `books/books-${labItem.citationKey}.md`;
    for (const scope of ["unresolved", "all-new"])
      expect(
        await obRun(
          run.vaultId,
          (_context, { scope }) =>
            Array.from(activeDocument.querySelectorAll<HTMLElement>(".modal"))
              .at(-1)!
              .querySelectorAll<HTMLElement>(
                `[data-profile-choice-scope=${scope}]`,
              ).length,
          { scope },
        ),
      ).toBe(1);
    await obRun(
      run.vaultId,
      async ({ page }) => {
        const { press } = page;
        press(
          Array.from(activeDocument.querySelectorAll<HTMLElement>(".modal"))
            .at(-1)!
            .querySelector<HTMLElement>(
              "[data-profile-choice-scope=unresolved] [data-profile-choice]",
            ),
          "unresolved Profile choice",
        );
      },
      undefined,
    );
    const candidate = await selectSuggestion(
      run.vaultId,
      `articles/articles-${preprintItem.citationKey}.md`,
    );
    expect(candidate).toContain(run.m.modal_profile_match_batch_candidate());
    expect(candidate).not.toContain(run.m.modal_profile_match_candidate());
    expect(candidate).toContain(suite.articlesProfile.label);
    await obRun(
      run.vaultId,
      async (_context, { booksProfileLabel }) => {
        const input = Array.from(
          activeDocument.querySelectorAll<HTMLElement>(".prompt"),
        )
          .at(-1)!
          .querySelector<HTMLInputElement>("input");
        input!.value = booksProfileLabel;
        input!.dispatchEvent(new Event("input", { bubbles: true }));
      },
      { booksProfileLabel: booksProfile.label },
    );
    await selectSuggestion(run.vaultId, preprintPath);
    await pressPromptKey(run.vaultId, "Enter");
    await obRunUntil(
      run.vaultId,
      async (_context, { unresolvedDestinationLabel }) => {
        return (
          Array.from(activeDocument.querySelectorAll<HTMLElement>(".modal"))
            .at(-1)
            ?.querySelector<HTMLElement>(
              "[data-profile-choice-scope=unresolved] [data-profile-choice]",
            )
            ?.getAttribute("aria-label") === unresolvedDestinationLabel
        );
      },
      {
        unresolvedDestinationLabel: run.m.batch_profile_unresolved_destination({
          count: 2,
          label: booksProfile.label,
        }),
      },
      {
        what: "the unresolved Profile choice in the topmost modal to show its label",
      },
    );
    await using notices = await observeNotices(run.vaultId);
    await clickModalButton(run.vaultId, run.m.batch_update_confirm_button());
    await obRunUntil(
      run.vaultId,
      async (_context, { closeButtonText }) => {
        return Array.from(
          Array.from(activeDocument.querySelectorAll<HTMLElement>(".modal"))
            .at(-1)
            ?.querySelectorAll<HTMLButtonElement>("button") ?? [],
        ).some((button) => button.textContent.trim() === closeButtonText);
      },
      { closeButtonText: run.m.batch_update_close() },
      { what: "the close button in the topmost modal to appear" },
    );
    for (const text of [
      run.m.batch_profile_created({ count: 3, label: booksProfile.label }),
      run.m.batch_profile_created({
        count: booksProfileTargetExists ? 1 : 2,
        label: suite.articlesProfile.label,
      }),
      ...(booksProfileTargetExists
        ? [run.m.batch_profile_updated({ count: 1, label: booksProfile.label })]
        : []),
      run.m.batch_profile_updated({
        count: 1,
        label: run.m.settings_profile_default_name(),
      }),
    ]) {
      expect((await notices.read()).join("\n")).toContain(text);
    }
    await clickModalButton(run.vaultId, run.m.batch_update_close());
    for (const [item, path, label, id] of [
      [bookItem, bookPath, booksProfile.label, booksProfile.id],
      [preprintItem, preprintPath, booksProfile.label, booksProfile.id],
      [labItem, labPath, booksProfile.label, booksProfile.id],
      [
        sharedItem,
        articlesPath,
        suite.articlesProfile.label,
        suite.articlesProfile.id,
      ],
    ] as const) {
      const content = await readFile(join(e2eVaultPath, path), "utf-8");
      expect(content).toContain(`zotlit-profile: ${label} (${id})`);
      const note = await indexedNote(run.vaultId, item.itemID);
      await waitForOneIndexedNote(run.vaultId, note.indexedKey);
      await cli([`vault=${run.vaultId}`, "delete", `path=${path}`]);
      await waitForIndexedNotes(run.vaultId, note.indexedKey, 0);
    }
    await cli([
      `vault=${run.vaultId}`,
      "delete",
      `path=templates/${suite.articlesProfile.document}`,
    ]);
    await obRunUntil(
      run.vaultId,
      async ({ zotlit }, { articlesProfileId }) => {
        return !zotlit.services.bridge
          .runSync(zotlit.services.profile.profiles)
          .some((p) => p.id === articlesProfileId);
      },
      { articlesProfileId: suite.articlesProfile.id },
      { what: "the articles Profile to be removed from the Profile list" },
    );
    await suite.writeMatch(booksProfile, suite.bookMatch);
  });

  it("matches a Collection path through descendants and keeps direct filing separate", async () => {
    const childItem = ITEMS.find(({ itemID }) => itemID === 11)!;
    const childCollection = COLLECTIONS.find(({ key }) => key === "PERSCHLD")!;
    const parent = COLLECTIONS.find(
      ({ collectionID }) => collectionID === childCollection.parentCollectionID,
    )!;
    expect(childItem.collectionIDs).toEqual([childCollection.collectionID]);
    const seededPath = `literatures/${childItem.literatureNoteName ?? childItem.key}.md`;
    const notePath = `books/books-${childItem.citationKey}.md`;
    await cli([`vault=${run.vaultId}`, "delete", `path=${seededPath}`]);
    await waitForIndexedNotes(run.vaultId, childItem.key, 0);
    await suite.writeMatch(
      booksProfile,
      `collections.within(${JSON.stringify(parent.name)})`,
    );
    await suite.quickSwitchCreate(childItem);
    expect(
      await waitFor(async () =>
        (
          await readFile(join(e2eVaultPath, notePath), "utf-8").catch(() => "")
        ).includes("%%zt-managed%%"),
      ),
    ).toBe(true);
    expect(await readFile(join(e2eVaultPath, notePath), "utf-8")).toContain(
      `zotlit-profile: Books (${booksProfile.id})`,
    );
    await cli([`vault=${run.vaultId}`, "delete", `path=${notePath}`]);
    await waitForIndexedNotes(run.vaultId, childItem.key, 0);
    await suite.openMatchEditor();
    await suite.conditionReady({
      kind: "collection",
      operator: "within",
      value: parent.name,
    });
    await obRun(
      run.vaultId,
      async ({ page }, { filterOperator }) => {
        const { pick } = page;
        const editor = page.workbench()!.contentEl;
        await pick(
          editor.querySelector<HTMLSelectElement>(
            `[data-condition-row] select[aria-label=${JSON.stringify(
              filterOperator,
            )}]`,
          ),
          "contains",
          "Operator",
        );
      },
      { filterOperator: run.m.workbench_filter_operator() },
    );
    await suite.conditionReady({
      kind: "collection",
      operator: "contains",
      value: parent.name,
    });
    await suite.saveMatch({
      and: [`collections.contains(${JSON.stringify(parent.name)})`],
    });
    await obRun(
      run.vaultId,
      async ({ app }) => {
        app.setting.close();
      },
      undefined,
    );
    await suite.quickSwitchCreate(childItem);
    const fallback = await selectSuggestion(
      run.vaultId,
      run.m.modal_profile_preselected(),
    );
    expect(fallback).toContain(run.m.settings_profile_default_name());
    expect(fallback).toContain(`literatures/${childItem.citationKey}.md`);
    await pressPromptKey(run.vaultId, "Escape");
    await obRunUntil(
      run.vaultId,
      async (_context) => {
        return !activeDocument.querySelector<HTMLElement>(".prompt");
      },
      undefined,
      {
        what: "the suggestion prompt to close after the Collection path match",
      },
    );
    await waitForIndexedNotes(run.vaultId, childItem.key, 0);
    await suite.writeMatch(booksProfile, suite.bookMatch);
  });

  it("deletes Books into Default and applies Default on the next update", async () => {
    const profilePath = `templates/${booksProfile.document}`;
    const profileSource = await readFile(
      join(e2eVaultPath, profilePath),
      "utf-8",
    );
    const exterior = "My discussion stays outside the managed region.";
    await obRun(
      run.vaultId,
      async ({ app }, { booksNotePath, appendedContent }) => {
        app.workspace.detachLeavesOfType("zotlit-template-workbench");
        app.vault.setConfig("trashOption", "local");
        const file = app.vault.getFileByPath(booksNotePath)!;
        await app.vault.append(file, appendedContent);
      },
      { booksNotePath: run.booksNotePath, appendedContent: `\n${exterior}\n` },
    );
    await openProfilesSettings(run.vaultId, "settings_page_profiles");
    const profileNoteCount = (await obRunUntil(
      run.vaultId,
      async ({ app }, { profileLabelPrefix }) => {
        const caches = app.vault
          .getMarkdownFiles()
          .map((file) => app.metadataCache.getFileCache(file));
        if (caches.includes(null)) return null;
        return caches.filter((cache) =>
          String(cache?.frontmatter?.["zotlit-profile"] ?? "").startsWith(
            profileLabelPrefix,
          ),
        ).length;
      },
      { profileLabelPrefix: `${booksProfile.label} (` },
      {
        ready: (count) => count !== null,
        what: "Obsidian to index every note after the append",
      },
    ))!;
    expect(profileNoteCount).toBeGreaterThan(0);
    const beforeMove = await readFile(
      join(e2eVaultPath, run.booksNotePath),
      "utf-8",
    );
    await obRunUntil(
      run.vaultId,
      async ({ app, page }, { booksProfileLabel, moreActionsLabel }) => {
        const { press } = page;
        const settings = app.setting.containerEl;
        const row = Array.from(
          settings.querySelectorAll<HTMLElement>(".setting-item"),
        ).find(
          (row) =>
            row.querySelector<HTMLElement>(".setting-item-name")
              ?.textContent === booksProfileLabel,
        );
        const button =
          row &&
          (Array.from(row.querySelectorAll<HTMLButtonElement>("button")).find(
            (button) => button.getAttribute("aria-label") === moreActionsLabel,
          ) ??
            row.querySelector<HTMLElement>(".extra-setting-button"));
        if (!button) return false;
        press(button, "More actions");
        return true;
      },
      {
        booksProfileLabel: booksProfile.label,
        moreActionsLabel: run.m.workbench_more_actions(),
      },
      {
        what: "the Books Profile row's More actions button to be found and pressed",
      },
    );
    await obRun(
      run.vaultId,
      async ({ page }, { deleteLabel }) => {
        (await page.menu("More actions")).press(deleteLabel);
      },
      { deleteLabel: run.m.settings_profile_delete() },
    );
    await obRunUntil(
      run.vaultId,
      async ({ app }) => {
        return !!app.setting.containerEl.ownerDocument.querySelector<HTMLInputElement>(
          'input[name="zotlit-delete-profile-target"]:checked',
        );
      },
      undefined,
      {
        what: "a delete-target radio button to be checked in the delete Profile dialog",
      },
    );
    const movedPath = `literatures/${run.booksNotePath.slice(run.booksNotePath.lastIndexOf("/") + 1)}`;
    expect(
      await obRun(
        run.vaultId,
        async ({ app, page }) => {
          const checkbox =
            app.setting.containerEl.ownerDocument.querySelector<HTMLInputElement>(
              ".modal input[type=checkbox]",
            );
          if (!checkbox || checkbox.checked) return false;
          page.press(checkbox, "Move files");
          return checkbox.checked;
        },
        undefined,
      ),
    ).toBe(true);
    await clickModalButton(
      run.vaultId,
      run.m.settings_profile_delete_move_confirm({ count: profileNoteCount }),
      "settings",
    );
    expect(
      await waitFor(async () =>
        readFile(join(e2eVaultPath, movedPath), "utf-8")
          .then((source) => !source.includes("zotlit-profile:"))
          .catch(() => false),
      ),
    ).toBe(true);
    const afterMove = await readFile(join(e2eVaultPath, movedPath), "utf-8");
    expect(
      await readFile(join(e2eVaultPath, run.booksNotePath), "utf-8").catch(
        () => null,
      ),
    ).toBeNull();
    expect(managedRegion(afterMove)).toBe(managedRegion(beforeMove));
    expect(noteBody(afterMove)).toBe(noteBody(beforeMove));
    expect(afterMove).not.toContain("zotlit-profile:");
    expect(afterMove).toContain(
      `fixture-title: ${booksProfileTargetItem.title}`,
    );
    expect(
      await waitFor(async () =>
        readFile(join(e2eVaultPath, profilePath), "utf-8")
          .then(() => false)
          .catch(() => true),
      ),
    ).toBe(true);
    const trashedPaths = await readdir(join(e2eVaultPath, ".trash"), {
      recursive: true,
    });
    const trashed = await Promise.all(
      trashedPaths
        .filter((path) => path.endsWith(".md"))
        .map((path) => readFile(join(e2eVaultPath, ".trash", path), "utf-8")),
    );
    expect(trashed).toContain(profileSource);
    await obRun(
      run.vaultId,
      async ({ app }, { movedPath }) => {
        app.setting.close();
        const file = app.vault.getFileByPath(movedPath)!;
        await app.fileManager.processFrontMatter(
          file,
          (frontmatter: Record<string, unknown>) => {
            frontmatter.title = "Not the Zotero title";
          },
        );
        await app.workspace.getLeaf(false).openFile(file);
      },
      { movedPath },
    );
    await obRunUntil(
      run.vaultId,
      async ({ app }) => {
        return app.commands.executeCommandById("zotlit:update-note");
      },
      undefined,
      { what: "the zotlit update-note command to run and report success" },
    );
    let updated = "";
    expect(
      await waitFor(async () => {
        updated = await readFile(join(e2eVaultPath, movedPath), "utf-8");
        return (
          updated.includes(`\ntitle: ${booksProfileTargetItem.title}\n`) &&
          !managedRegion(updated).includes("## Book details")
        );
      }),
    ).toBe(true);
    expect(updated).toContain(`\ntitle: ${booksProfileTargetItem.title}\n`);
    expect(updated).toContain(`citekey: ${booksProfileTargetItem.citationKey}`);
    expect(updated).toContain("collections:");
    expect(managedRegion(updated)).toBe(
      [
        "%%zt-managed%%",
        "## Annotations",
        "",
        "```zotquery",
        "views:",
        "  - type: annotations",
        "    name: Annotations",
        "    from: annotations",
        "    filters: item == this.item",
        "    sort:",
        "      - property: attachment.dateAdded",
        "        direction: ASC",
        "      - property: sortIndex",
        "        direction: ASC",
        "```",
        "",
        "%%/zt-managed%%",
      ].join("\n"),
    );
    expect(noteBody(updated).replace(managedRegion(updated), "")).toBe(
      noteBody(afterMove).replace(managedRegion(afterMove), ""),
    );
    expect(updated).toContain(exterior);

    await obRunUntil(
      run.vaultId,
      async ({ zotlit }, { booksProfileId }) => {
        return !zotlit.services.bridge
          .runSync(zotlit.services.profile.profiles)
          .some((p) => p.id === booksProfileId);
      },
      { booksProfileId: booksProfile.id },
      {
        what: "the Books Profile to drop out of the Profile list after delete",
      },
    );
    await obRun(
      run.vaultId,
      async ({ app }) => {
        app.setting.close();
      },
      undefined,
    );
  });

  it("keeps desktop editing and Live Update available", async () => {
    await using cleanup = new AsyncDisposableStack();
    cleanup.defer(async () => {
      await obRun(
        run.vaultId,
        async ({ app }) => {
          app.setting.close();
        },
        undefined,
      );
    });
    await obRun(
      run.vaultId,
      async ({ zotlit }) => {
        zotlit.services.bridge.runSync(
          zotlit.services.settings.update({
            "server.enabled": true,
            "server.live-update": true,
          }),
        );
      },
      undefined,
    );
    await obRunUntil(
      run.vaultId,
      async ({ zotlit }) => {
        return (
          zotlit.services.bridge.runSync(
            zotlit.services.localServer.effectivePort,
          ) !== null
        );
      },
      undefined,
      { what: "the local server port to resolve through the bridge" },
    );
    const server = (await obRun(
      run.vaultId,
      async ({ app, zotlit }) => {
        const services = zotlit.services;
        const token = await services.bridge.runPromise(
          services.zoteroPref.get("zotlit.localToken"),
        );
        return {
          port: services.bridge.runSync(services.localServer.effectivePort),
          token: typeof token === "string" ? token : "",
          version: app.plugins.plugins.zotlit?.manifest.version ?? "",
        };
      },
      undefined,
    )) as { port: number; token: string; version: string };
    const liveUpdate = await fetch(
      `http://127.0.0.1:${server.port}/zotlit/v1/literature-notes`,
      {
        headers: {
          "x-zotlit-client-version": server.version,
          authorization: `Bearer ${server.token}`,
        },
      },
    );
    expect(liveUpdate.status).toBe(200);

    await suite.mainSettings();
    await suite.clickTemplateCustomize();
    await obRunUntil(
      run.vaultId,
      async ({ app }) => {
        return (
          app.workspace.activeLeaf?.view.getViewType() ===
          "zotlit-template-workbench"
        );
      },
      undefined,
      { what: "the Template Workbench to be the active leaf" },
    );
  });
});
