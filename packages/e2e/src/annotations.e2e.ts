import { mkdir, rm } from "node:fs/promises";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { describe, expect, it } from "vitest";

import { regex } from "@zotlit/config/regex";
import { ANNOTATIONS, ATTACHMENTS, ITEMS } from "@zotlit/scripts/fixture";

import { reachable } from "./e2e-run-fixture.ts";
import {
  annotationAttachment,
  annotationItem,
  annotationKeys,
  annotationKeysByPage,
  attachmentAnnotations,
  attachmentTags,
  e2eFixture,
} from "./e2e-run-fixture.ts";
import { registerEndToEndRunHooks, run } from "./e2e-run-lifecycle.ts";
import { readQueryViewUntil, revealQueryView } from "./note-query-view.ts";
import { obRun, obRunUntil } from "./obsidian-cli.ts";
import type {
  AnnotationLeaf,
  PagePdfReaderView,
  CodeMirrorElement,
} from "./page-notes-types.ts";
import { reloadWindow } from "./window-reload.ts";

function pickSidebarColor(color: string | null) {
  return obRun(
    run.vaultId,
    async ({ app, page }, { color, labels }) => {
      const el = (
        app.workspace.getLeavesOfType(
          "zotero-annotation-view",
        ) as AnnotationLeaf[]
      )[0]?.view.containerEl;
      const trigger = Array.from(
        el?.querySelectorAll<HTMLButtonElement>("button[aria-label]") ?? [],
      ).find(
        (button) =>
          button.getAttribute("aria-label") === labels.trigger ||
          button.getAttribute("aria-label")!.startsWith(labels.active),
      );
      if (!trigger) return "no chooser";
      page.press(trigger, "colour Chooser");
      const list = await page.until("colour list opens", () => {
        const list = Array.from(
          document.querySelectorAll<HTMLElement>('[role="listbox"]'),
        ).find(
          (list) =>
            document.getElementById(list.getAttribute("aria-labelledby")!)
              ?.textContent === labels.list,
        );
        return list?.checkVisibility() ? list : null;
      });
      const row = Array.from(
        list.querySelectorAll<HTMLElement>('[role="option"]'),
      ).find((option) =>
        color === null
          ? option.textContent === labels.clear
          : option
              .querySelector<HTMLElement>('[style*="--zt-swatch-color"]')
              ?.style.getPropertyValue("--zt-swatch-color")
              .trim()
              .toLowerCase() === color.toLowerCase(),
      );
      if (row) {
        page.press(row, "colour row");
        await page.until("colour filter applies", () =>
          color === null
            ? trigger.getAttribute("aria-label") === labels.trigger
            : row.getAttribute("aria-selected") === "true",
        );
      }
      (document.activeElement ?? document.body).dispatchEvent(
        new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
      );
      return row ? "picked" : "no row";
    },
    {
      color,
      labels: {
        trigger: run.m.annot_view_filter_color_trigger(),
        active: run.m.annot_view_filter_color_trigger_active({
          colors: "",
        }),
        list: run.m.annot_view_filter_color_list(),
        clear: run.m.annot_view_filter_color_clear(),
      },
    },
  );
}

describe.skipIf(!reachable)("End-to-end Run", () => {
  registerEndToEndRunHooks();

  it("shows the same Fixture Annotations in both surfaces with Zotero closed", async () => {
    const layout = await obRun(
      run.vaultId,
      async ({ app }) => {
        return JSON.stringify(app.workspace.getLayout());
      },
      undefined,
    );
    try {
      await obRun(
        run.vaultId,
        async ({ app, page }, { annotationAttachmentPath }) => {
          const file = app.vault.getFileByPath(annotationAttachmentPath)!;
          const leaf = app.workspace.getLeaf("tab");
          await leaf.setViewState({
            type: page.reader.viewType,
            state: { file: file.path },
            active: true,
          });
          app.workspace.setActiveLeaf(leaf, { focus: true });
          app.commands.executeCommandById("zotlit:open-annot-view");
          app.commands.executeCommandById(
            "zotlit:annot-view-follow-active-tab",
          );
        },
        { annotationAttachmentPath: annotationAttachment.path! },
      );
      const expected = [...annotationKeys].sort();

      await obRunUntil(
        run.vaultId,
        async ({ zotlit }, { annotationAttachmentKey }) => {
          const { annotationRepository: repository, bridge } = zotlit.services;
          const list = await bridge.runPromise(
            repository.read(annotationAttachmentKey),
          );
          return {
            source: list?.source.kind ?? null,
            keys: (list?.annotations ?? []).map(({ key }) => key).sort(),
          };
        },
        { annotationAttachmentKey: annotationAttachment.key },
        {
          ready: (value) =>
            isDeepStrictEqual(value, { source: "zotero-db", keys: expected }),
          what: "the Zotero DB annotation list for the attachment to match the expected keys",
        },
      );
      expect(
        await obRun(
          run.vaultId,
          async ({ zotlit }, { annotationAttachmentKey }) => {
            const { annotationRepository: repository, bridge } =
              zotlit.services;
            const list = await bridge.runPromise(
              repository.read(annotationAttachmentKey),
            );
            return {
              source: list?.source.kind ?? null,
              keys: (list?.annotations ?? []).map(({ key }) => key).sort(),
            };
          },
          { annotationAttachmentKey: annotationAttachment.key },
        ),
      ).toEqual({
        source: "zotero-db",
        keys: expected,
      });

      try {
        await obRunUntil(
          run.vaultId,
          async ({ app }) => {
            return (() => {
              const annotationView = (
                app.workspace.getLeavesOfType(
                  "zotero-annotation-view",
                ) as AnnotationLeaf[]
              )[0]?.view;
              const cards = Array.from(
                annotationView?.containerEl.querySelectorAll<HTMLElement>(
                  ".zt-annot-card[data-zotero-annotation-key]",
                ) ?? [],
                (el) => el.getAttribute("data-zotero-annotation-key"),
              ).filter(Boolean);
              return [...new Set(cards)].sort((a, b) =>
                String(a) < String(b) ? -1 : String(a) > String(b) ? 1 : 0,
              );
            })();
          },
          undefined,
          {
            ready: (value) => isDeepStrictEqual(value, expected),
            what: "the Annotation View card keys to match the expected fixture keys",
          },
        );
      } catch (error) {
        const state = await obRun(
          run.vaultId,
          async ({ app, zotlit, require }) => {
            return JSON.stringify(
              (() => {
                const services = zotlit.services;
                const leaves = app.workspace.getLeavesOfType(
                  "zotero-annotation-view",
                ) as AnnotationLeaf[];
                const active = app.workspace.getActiveFile();
                const full = active
                  ? (
                      app.vault.adapter as import("obsidian").FileSystemAdapter
                    ).getFullPath(active.path)
                  : null;
                const session = active
                  ? services.bridge
                      .runSync(services.pdfAnnotationEditor.bindings)
                      .find((b) => b.filePath === active.path)?.session
                  : null;
                return {
                  count: leaves.length,
                  snapshot: leaves[0]?.view.snapshot ?? null,
                  active: active?.path ?? null,
                  session: session
                    ? { filePath: active?.path, target: session.target }
                    : null,
                  resolution: full
                    ? services.bridge.runSync(
                        services.attachmentResolver.resolve(full),
                      )
                    : null,
                  fullPath: full,
                  exists: full ? require("fs").existsSync(full) : false,
                  profileDir: services.bridge.runSync(
                    services.zoteroPref.current,
                  ).resolvedProfileDir,
                  dataDir: services.bridge.runSync(services.zoteroPref.current)
                    .dataDir,
                };
              })(),
            );
          },
          undefined,
        );
        throw new Error(`Annotation cards did not render: ${state}`, {
          cause: error,
        });
      }
      expect(
        await obRun(
          run.vaultId,
          async ({ app }) => {
            return (() => {
              const annotationView = (
                app.workspace.getLeavesOfType(
                  "zotero-annotation-view",
                ) as AnnotationLeaf[]
              )[0]?.view;
              const cards = Array.from(
                annotationView?.containerEl.querySelectorAll<HTMLElement>(
                  ".zt-annot-card[data-zotero-annotation-key]",
                ) ?? [],
                (el) => el.getAttribute("data-zotero-annotation-key"),
              ).filter(Boolean);
              return [...new Set(cards)].sort((a, b) =>
                String(a) < String(b) ? -1 : String(a) > String(b) ? 1 : 0,
              );
            })();
          },
          undefined,
        ),
      ).toEqual(expected);

      const cardGrid = await obRun(
        run.vaultId,
        async ({ app, page }) => {
          const view = (
            app.workspace.getLeavesOfType(
              "zotero-annotation-view",
            ) as AnnotationLeaf[]
          )[0]!.view;
          const root = view.containerEl;
          const rows = [
            ...root.querySelectorAll<HTMLElement>(
              '[data-annot-view-list] [role="row"]',
            ),
          ];
          const other = rows.find((row) => row.tabIndex < 0)!;
          const later = other.createEl("button");
          try {
            await page.until(
              "late card control leaves the tab order",
              () => later.tabIndex < 0,
            );
            later.remove();
            const grid = other.closest<HTMLElement>('[role="grid"]')!;
            const tabStops = () => rows.filter((row) => row.tabIndex === 0);
            const controlsConfinedTo = (active: HTMLElement) => {
              const controls = rows.flatMap((row) =>
                [...row.querySelectorAll<HTMLElement>("*")].filter(
                  (el) => el.tabIndex >= 0 && !el.hasAttribute("disabled"),
                ),
              );
              return (
                controls.length > 0 &&
                controls.every((el) => active.contains(el))
              );
            };
            page.press(other, "select another Annotation Card");
            await page.until(
              "the selected row takes the tab stop",
              () =>
                other.getAttribute("aria-selected") === "true" &&
                tabStops()[0] === other &&
                controlsConfinedTo(other),
            );
            page.press(grid, "clear the Card Selection");
            await page.until(
              "the first row takes the tab stop",
              () =>
                rows.every(
                  (row) => row.getAttribute("aria-selected") === "false",
                ) &&
                tabStops()[0] === rows[0] &&
                controlsConfinedTo(rows[0]!),
            );
            return {
              stops: tabStops().length,
              multiselect: grid.getAttribute("aria-multiselectable"),
              explicitLabel: grid.hasAttribute("aria-label"),
              rowOrder:
                rows
                  .map((row) => row.dataset["zoteroAnnotationKey"])
                  .join(",") ===
                view.snapshot.annotations?.map((annot) => annot.key).join(","),
              gridcells: rows.every(
                (row) =>
                  row.parentElement === grid &&
                  row.children.length === 1 &&
                  row.firstElementChild?.getAttribute("role") === "gridcell",
              ),
            };
          } finally {
            later.remove();
          }
        },
        undefined,
      );
      expect(cardGrid).toEqual({
        stops: 1,
        multiselect: "true",
        explicitLabel: false,
        rowOrder: true,
        gridcells: true,
      });

      expect(
        await obRun(
          run.vaultId,
          async ({ app }) => {
            return JSON.stringify(
              (() => {
                const root = (
                  app.workspace.getLeavesOfType(
                    "zotero-annotation-view",
                  ) as AnnotationLeaf[]
                )[0]?.view.containerEl;
                const block =
                  root?.querySelector<HTMLElement>(".zt-annot-header")
                    ?.parentElement ?? null;
                return {
                  focusable: block
                    ? [
                        ...block.querySelectorAll<HTMLButtonElement>(
                          'button, [tabindex]:not([tabindex="-1"]), a[href], input',
                        ),
                      ].filter(
                        (el) => !el.closest("[data-annot-view-more-options]"),
                      ).length
                    : -1,
                  titled: root
                    ? root.querySelectorAll<HTMLElement>("[title]").length
                    : -1,
                };
              })(),
            );
          },
          undefined,
        ),
      ).toBe(JSON.stringify({ focusable: 1, titled: 0 }));

      await obRun(
        run.vaultId,
        async ({ app, page }, { tagTriggerLabel, activeTriggerPrefix }) => {
          const { press } = page;
          const trigger = (() => {
            const root = (
              app.workspace.getLeavesOfType(
                "zotero-annotation-view",
              ) as AnnotationLeaf[]
            )[0]?.view.containerEl;
            return Array.from(
              root?.querySelectorAll<HTMLButtonElement>(
                "button[aria-expanded]",
              ) ?? [],
            ).find((b) => {
              const label = b.getAttribute("aria-label") ?? "";
              return (
                label === tagTriggerLabel ||
                label.startsWith(activeTriggerPrefix)
              );
            });
          })();
          if (!trigger)
            throw new Error("No tag Chooser in the Annotation View");
          if (trigger.getAttribute("aria-expanded") !== "true")
            press(trigger, "tag Chooser");
        },
        {
          tagTriggerLabel: run.m.annot_view_filter_tag_trigger(),
          activeTriggerPrefix: run.m.annot_view_filter_tag_trigger_active({
            tags: "",
          }),
        },
      );

      await obRunUntil(
        run.vaultId,
        async ({ app }, { tagTriggerLabel, activeTriggerPrefix }) => {
          return (() => {
            const trigger = (() => {
              const root = (
                app.workspace.getLeavesOfType(
                  "zotero-annotation-view",
                ) as AnnotationLeaf[]
              )[0]?.view.containerEl;
              return Array.from(
                root?.querySelectorAll<HTMLButtonElement>(
                  "button[aria-expanded]",
                ) ?? [],
              ).find((b) => {
                const label = b.getAttribute("aria-label") ?? "";
                return (
                  label === tagTriggerLabel ||
                  label.startsWith(activeTriggerPrefix)
                );
              });
            })();
            const popup =
              trigger?.ownerDocument.querySelector<HTMLElement>(
                ".zt-chooser",
              ) ?? null;
            if (!popup)
              return {
                open: false,
                rows: [],
                rowsInsidePopup: false,
                menuChrome: false,
              };
            const box = popup.getBoundingClientRect();
            const rows = Array.from(
              popup.querySelectorAll<HTMLElement>('[role="option"]'),
            );
            const probe = popup.parentElement!.appendChild(
              document.createElement("div"),
            );
            probe.style.cssText =
              "position:absolute;left:-9999px;visibility:hidden;background-color:var(--menu-background);border:var(--menu-border-width) solid var(--menu-border-color);border-radius:var(--menu-radius);corner-shape:var(--menu-corner-shape);padding:var(--menu-padding);box-shadow:var(--menu-shadow)";
            const got = getComputedStyle(popup) as CSSStyleDeclaration & {
                cornerShape: string;
              },
              want = getComputedStyle(probe) as CSSStyleDeclaration & {
                cornerShape: string;
              };
            const list = popup.querySelector<HTMLElement>('[role="listbox"]')!;
            const reads = [
              "backgroundColor",
              "borderTopWidth",
              "borderTopColor",
              "borderTopLeftRadius",
              "cornerShape",
            ] as const;
            const chrome =
              reads.every((name) => got[name] === want[name]) &&
              list !== null &&
              getComputedStyle(list).paddingTop === want.paddingTop &&
              got.boxShadow.endsWith(want.boxShadow) &&
              want.backgroundColor !== "rgba(0, 0, 0, 0)" &&
              Number.parseFloat(want.borderTopWidth) > 0 &&
              Number.parseFloat(want.borderTopLeftRadius) > 0 &&
              Number.parseFloat(want.paddingTop) > 0 &&
              want.cornerShape !== "" &&
              want.boxShadow !== "none";
            probe.remove();
            return {
              open: popup.isConnected,
              rows: rows.map((row) => row.textContent).sort(),
              rowsInsidePopup:
                rows.length > 0 &&
                rows.every((row) => {
                  const r = row.getBoundingClientRect();
                  return (
                    r.height > 0 &&
                    r.top >= box.top &&
                    r.bottom <= box.bottom &&
                    r.left >= box.left &&
                    r.right <= box.right
                  );
                }),
              menuChrome: chrome,
            };
          })();
        },
        {
          tagTriggerLabel: run.m.annot_view_filter_tag_trigger(),
          activeTriggerPrefix: run.m.annot_view_filter_tag_trigger_active({
            tags: "",
          }),
        },
        {
          ready: (value) =>
            isDeepStrictEqual(value, {
              open: true,
              rows: attachmentTags,
              rowsInsidePopup: true,
              menuChrome: true,
            }),
          what: "the tag popup to list the attachment tags as rows inside the open popup",
        },
      );
      const selectedTags = await obRun(
        run.vaultId,
        async ({ app, page }, { tags, clear }) => {
          const view = (
            app.workspace.getLeavesOfType(
              "zotero-annotation-view",
            ) as AnnotationLeaf[]
          )[0]!.view;
          const option = (label: string) =>
            [
              ...view.containerEl.doc.querySelectorAll<HTMLElement>(
                '.zt-chooser [role="option"]',
              ),
            ].find((el) => el.textContent === label);
          for (const tag of tags) {
            page.press(
              await page.until("tag option", () => option(tag)),
              "select tag",
            );
            await page.until("tag enters the filter", () =>
              view.snapshot.selectedTags.includes(tag),
            );
          }
          const selected = [...view.snapshot.selectedTags];
          page.press(
            await page.until("clear action", () => option(clear)),
            "clear tag filter",
          );
          await page.until(
            "tag filter cleared",
            () => view.snapshot.selectedTags.length === 0,
          );
          return selected;
        },
        {
          tags: attachmentTags.slice(0, 2),
          clear: run.m.annot_view_filter_tag_clear(),
        },
      );
      expect(selectedTags).toEqual(attachmentTags.slice(0, 2));
      await obRun(
        run.vaultId,
        async ({ app, page }, { tagTriggerLabel, activeTriggerPrefix }) => {
          const trigger = (() => {
            const root = (
              app.workspace.getLeavesOfType(
                "zotero-annotation-view",
              ) as AnnotationLeaf[]
            )[0]?.view.containerEl;
            return Array.from(
              root?.querySelectorAll<HTMLButtonElement>(
                "button[aria-expanded]",
              ) ?? [],
            ).find((b) => {
              const label = b.getAttribute("aria-label") ?? "";
              return (
                label === tagTriggerLabel ||
                label.startsWith(activeTriggerPrefix)
              );
            });
          })();
          const popup =
            trigger?.ownerDocument.querySelector<HTMLElement>(".zt-chooser") ??
            null;
          if (popup) page.closePopovers(popup.ownerDocument);
        },
        {
          tagTriggerLabel: run.m.annot_view_filter_tag_trigger(),
          activeTriggerPrefix: run.m.annot_view_filter_tag_trigger_active({
            tags: "",
          }),
        },
      );
      await obRunUntil(
        run.vaultId,
        async ({ app }, { tagTriggerLabel, activeTriggerPrefix }) => {
          return (() => {
            const trigger = (() => {
              const root = (
                app.workspace.getLeavesOfType(
                  "zotero-annotation-view",
                ) as AnnotationLeaf[]
              )[0]?.view.containerEl;
              return Array.from(
                root?.querySelectorAll<HTMLButtonElement>(
                  "button[aria-expanded]",
                ) ?? [],
              ).find((b) => {
                const label = b.getAttribute("aria-label") ?? "";
                return (
                  label === tagTriggerLabel ||
                  label.startsWith(activeTriggerPrefix)
                );
              });
            })();
            const popup =
              trigger?.ownerDocument.querySelector<HTMLElement>(
                ".zt-chooser",
              ) ?? null;
            return { open: popup !== null, hidden: popup === null };
          })();
        },
        {
          tagTriggerLabel: run.m.annot_view_filter_tag_trigger(),
          activeTriggerPrefix: run.m.annot_view_filter_tag_trigger_active({
            tags: "",
          }),
        },
        {
          ready: (value) =>
            isDeepStrictEqual(value, { open: false, hidden: true }),
          what: "the tag popup to close and be hidden",
        },
      );
      for (const [pageIndex, annotations] of annotationKeysByPage) {
        const pageKeys = annotations.map(({ key }) => key).sort();
        await obRunUntil(
          run.vaultId,
          async (
            { app, page },
            { annotationAttachmentPath, pageNumber, pageKeys },
          ) => {
            const pdfView = (
              app.workspace.getLeavesOfType(
                page.reader.viewType,
              ) as (import("obsidian").WorkspaceLeaf & {
                view: PagePdfReaderView;
              })[]
            ).find(
              ({ view }) => view.file?.path === annotationAttachmentPath,
            )?.view;
            const pdfPage = pdfView?.containerEl.querySelector<HTMLElement>(
              `.page[data-page-number="${JSON.stringify(pageNumber)}"]`,
            );
            pdfPage?.scrollIntoView({ block: "center" });
            const marks = Array.from(
              pdfView?.containerEl.querySelectorAll<HTMLElement>(
                ".zt-pdf-annotation-mark[data-zotero-annotation-key]",
              ) ?? [],
              (el) => el.getAttribute("data-zotero-annotation-key"),
            ).filter((key) => pageKeys.includes(key!));
            return [...new Set(marks)].sort((a, b) =>
              String(a) < String(b) ? -1 : String(a) > String(b) ? 1 : 0,
            );
          },
          {
            annotationAttachmentPath: annotationAttachment.path,
            pageNumber: pageIndex + 1,
            pageKeys,
          },
          {
            ready: (value) => isDeepStrictEqual(value, pageKeys),
            what: "the PDF page marks to list the expected annotation keys",
          },
        );
      }
      expect(
        await obRun(
          run.vaultId,
          async ({ zotlit }, { annotationAttachmentKey }) => {
            const { annotationRepository: repository, bridge } =
              zotlit.services;
            return JSON.stringify({
              capability: bridge.runSync(
                repository.capabilityFor(annotationAttachmentKey),
              ),
            });
          },
          { annotationAttachmentKey: annotationAttachment.key },
        ),
      ).toBe(JSON.stringify({ capability: { kind: "writable" } }));
    } finally {
      await obRun(
        run.vaultId,
        async ({ app }, { layout }) => {
          await app.workspace.changeLayout(JSON.parse(layout));
        },
        { layout },
      );
    }
  }, 120000);

  it("follows a Literature Note again after a plain note, and follows a key added after open", async () => {
    const keyedPath = "Annotation follow keyed.md";
    const plainPath = "Annotation follow plain.md";
    const deferredPath = "Annotation follow deferred.md";
    const paths = [keyedPath, plainPath, deferredPath];
    const layout = await obRun(
      run.vaultId,
      async ({ app }) => JSON.stringify(app.workspace.getLayout()),
      undefined,
    );
    await using cleanup = new AsyncDisposableStack();
    cleanup.defer(async () => {
      await obRun(
        run.vaultId,
        async ({ app }, { layout, paths }) => {
          await app.workspace.changeLayout(JSON.parse(layout));
          for (const path of paths) {
            const file = app.vault.getFileByPath(path)!;
            if (file != null) await app.vault.delete(file);
          }
        },
        { layout, paths },
      );
    });

    await obRun(
      run.vaultId,
      async ({ app }, { keyedPath, plainPath, deferredPath, itemKey }) => {
        await app.vault.create(
          keyedPath,
          `---\nzotero-key: ${itemKey}\n---\nKeyed note.\n`,
        );
        await app.vault.create(plainPath, "Plain note.\n");
        await app.vault.create(deferredPath, "Deferred note.\n");
        const leaf = app.workspace.getLeaf("tab");
        await leaf.openFile(app.vault.getFileByPath(keyedPath)!, {
          state: { mode: "preview" },
        });
        app.workspace.setActiveLeaf(leaf, { focus: true });
        app.commands.executeCommandById("zotlit:open-annot-view");
        app.commands.executeCommandById("zotlit:annot-view-follow-active-tab");
      },
      { keyedPath, plainPath, deferredPath, itemKey: annotationItem.key },
    );
    const sidebar = () =>
      obRunUntil(
        run.vaultId,
        async ({ app }) => {
          const view = (
            app.workspace.getLeavesOfType(
              "zotero-annotation-view",
            ) as AnnotationLeaf[]
          )[0]?.view;
          if (!view) return { item: null, cards: [] as string[] };
          await view.read;
          return {
            item: view.snapshot.itemKey,
            cards: [
              ...view.contentEl.querySelectorAll<HTMLElement>(
                ".zt-annot-card[data-zotero-annotation-key]",
              ),
            ].map((card) => card.dataset.zoteroAnnotationKey!),
          };
        },
        undefined,
        {
          ready: ({ item, cards }) =>
            item === annotationItem.key &&
            isDeepStrictEqual(cards.toSorted(), [...annotationKeys].toSorted()),
          what: "the Annotation View to follow the keyed note",
          tries: 120,
        },
      );
    expect((await sidebar()).cards.toSorted()).toEqual(
      [...annotationKeys].toSorted(),
    );

    const open = (path: string) =>
      obRun(
        run.vaultId,
        async ({ app }, { path }) => {
          const leaf = app.workspace.getLeavesOfType("markdown")[0]!;
          await leaf.openFile(app.vault.getFileByPath(path)!, {
            state: { mode: "preview" },
          });
          app.workspace.setActiveLeaf(leaf, { focus: true });
        },
        { path },
      );
    await open(plainPath);
    await obRunUntil(
      run.vaultId,
      async ({ app }) => {
        const view = (
          app.workspace.getLeavesOfType(
            "zotero-annotation-view",
          ) as AnnotationLeaf[]
        )[0]!.view;
        await view.read;
        return {
          item: view.snapshot.itemKey,
          cards: view.contentEl.querySelectorAll(".zt-annot-card").length,
        };
      },
      undefined,
      {
        ready: ({ item, cards }) => item === null && cards === 0,
        what: "the Annotation View to clear for a plain note",
        tries: 120,
      },
    );

    await open(keyedPath);
    expect((await sidebar()).cards.toSorted()).toEqual(
      [...annotationKeys].toSorted(),
    );

    await open(deferredPath);
    await obRun(
      run.vaultId,
      async ({ app }, { deferredPath, itemKey }) => {
        await app.fileManager.processFrontMatter(
          app.vault.getFileByPath(deferredPath)!,
          (frontmatter: Record<string, unknown>) => {
            frontmatter["zotero-key"] = itemKey;
          },
        );
      },
      { deferredPath, itemKey: annotationItem.key },
    );
    expect((await sidebar()).cards.toSorted()).toEqual(
      [...annotationKeys].toSorted(),
    );
  }, 120000);

  it("groups the sidebar Annotation View by colour from More options", async () => {
    const layout = await obRun(
      run.vaultId,
      async ({ app }) => {
        return JSON.stringify(app.workspace.getLayout());
      },
      undefined,
    );
    await using cleanup = new AsyncDisposableStack();
    cleanup.defer(async () => {
      await obRun(
        run.vaultId,
        async ({ app }, { layout }) => {
          await app.workspace.changeLayout(JSON.parse(layout));
        },
        { layout },
      );
    });
    await obRun(
      run.vaultId,
      async ({ app, page }, { annotationAttachmentPath }) => {
        const file = app.vault.getFileByPath(annotationAttachmentPath)!;
        const leaf = app.workspace.getLeaf("tab");
        await leaf.setViewState({
          type: page.reader.viewType,
          state: { file: file.path },
          active: true,
        });
        app.workspace.setActiveLeaf(leaf, { focus: true });
        app.commands.executeCommandById("zotlit:open-annot-view");
        app.commands.executeCommandById("zotlit:annot-view-follow-active-tab");
      },
      { annotationAttachmentPath: annotationAttachment.path! },
    );

    interface Sidebar {
      cards: { key: string; color: string; group: string | null }[];
      query: string | null;
    }
    const sidebarWhen = async (
      ready: (state: Sidebar) => boolean,
    ): Promise<Sidebar> => {
      let state: Sidebar | null = null;
      await expect
        .poll(
          async () => {
            const text = await obRun(
              run.vaultId,
              async ({ app }) => {
                const view = (
                  app.workspace.getLeavesOfType(
                    "zotero-annotation-view",
                  ) as AnnotationLeaf[]
                )[0]?.view;
                if (!view) return "null";
                await view.read;
                const grid =
                  view.contentEl.querySelector<HTMLElement>('[role="grid"]')!;
                let group = null;
                const cards = [];
                for (const node of grid?.querySelectorAll<HTMLElement>(
                  "[data-query-group], .zt-annot-card[data-zotero-annotation-key]",
                ) ?? []) {
                  if (node.hasAttribute("data-query-group")) {
                    group = node.getAttribute("data-query-group");
                    continue;
                  }
                  cards.push({
                    key: node.getAttribute("data-zotero-annotation-key"),
                    color: node.getAttribute("data-annot-color"),
                    group,
                  });
                }
                return JSON.stringify({
                  cards,
                  query: view.getState().query ?? null,
                });
              },
              undefined,
            );
            state = text === "null" ? null : (JSON.parse(text) as Sidebar);
            return state !== null && ready(state);
          },
          { timeout: 30_000, interval: 250 },
        )
        .toBe(true);
      return state!;
    };
    const expected = [...annotationKeys].sort();
    const before = await sidebarWhen(
      ({ cards }) =>
        JSON.stringify(cards.map(({ key }) => key).sort()) ===
        JSON.stringify(expected),
    );
    expect(before.cards.every(({ group }) => group === null)).toBe(true);
    const colors = new Set(before.cards.map(({ color }) => color));
    expect(colors.size).toBeGreaterThan(1);

    await obRun(
      run.vaultId,
      async ({ app, page }) => {
        const { press } = page;
        press(
          (
            app.workspace.getLeavesOfType(
              "zotero-annotation-view",
            ) as AnnotationLeaf[]
          )[0]?.view.contentEl.querySelector<HTMLElement>(
            "[data-annot-view-more-options]",
          ),
          "More options",
        );
      },
      undefined,
    );

    await obRun(
      run.vaultId,
      async ({ page }, { groupByLabel, propertyColorLabel }) => {
        const menu = await page.menu("More options");
        (await menu.submenu(groupByLabel)).press(propertyColorLabel);
      },
      {
        groupByLabel: run.m.annot_view_group_by(),
        propertyColorLabel: run.m.query_view_property_color(),
      },
    );

    const grouped = await sidebarWhen(({ cards }) =>
      cards.some(({ group }) => group !== null),
    );
    expect(grouped.cards.map(({ key }) => key).sort()).toEqual(expected);
    const headings = new Map<string, string>();
    for (const { color, group } of grouped.cards) {
      expect(group).not.toBeNull();
      expect(headings.get(color) ?? group).toBe(group);
      headings.set(color, group!);
    }
    expect(new Set(headings.values()).size).toBe(colors.size);
    expect(grouped.query).toContain("attachment == this.attachment");
    expect(grouped.query).toContain("colorName");

    expect(
      await obRun(
        run.vaultId,
        async ({ app, page }) => {
          const { press } = page;
          press(
            (
              app.workspace.getLeavesOfType(
                "zotero-annotation-view",
              ) as AnnotationLeaf[]
            )[0]?.view.contentEl.querySelector<HTMLElement>(
              "[data-annot-view-more-options]",
            ),
            "More options",
          );
          return "true";
        },
        undefined,
      ),
    ).toBe("true");
    await obRun(
      run.vaultId,
      async ({ page }, { filterLabel }) => {
        (await page.menu("More options")).press(filterLabel);
      },
      { filterLabel: run.m.annot_view_filter() },
    );

    await obRunUntil(
      run.vaultId,
      () =>
        Array.from(
          document.querySelectorAll<HTMLElement>(
            ".modal.zt-annot-filter-modal [data-filter-section]",
          ),
          (el) => el.dataset.filterSection,
        ),
      undefined,
      {
        ready: (sections) => isDeepStrictEqual(sections, ["view"]),
        what: "the annotation filter to offer only the view section",
      },
    );
    const escapes = await obRun(
      run.vaultId,
      async (
        { app, page },
        {
          addConditionLabel,
          removeConditionLabel,
          editExpressionLabel,
          expressionPlaceholder,
        },
      ) => {
        const { press, until } = page;
        await using cleanup = new AsyncDisposableStack();
        const key = async (keyCode: string) => {
          const up = new Promise<Event>((r) =>
            window.addEventListener("keyup", r, {
              once: true,
              capture: true,
            }),
          );
          page.input.sendKey(keyCode, { char: keyCode.length === 1 });
          await up;
        };
        const modal = () =>
          document.querySelector<HTMLElement>(".modal.zt-annot-filter-modal")!;
        const section = modal().querySelector<HTMLElement>(
          '[data-filter-section="view"]',
        )!;
        const before = section.querySelectorAll<HTMLElement>(
          "[data-condition-row]",
        ).length;
        const focusMoves: string[] = [];
        const recordFocus = new AbortController();
        cleanup.defer(() => recordFocus.abort());
        const focusTarget = (target: EventTarget | null) => {
          if (target === window) return "window";
          if (!(target instanceof HTMLElement)) return "other";
          if (target.matches(".cm-content")) return "field";
          const where = modal()?.contains(target) ? "dialog" : "outside";
          return `${where} ${target.tagName.toLowerCase()}.${[...target.classList].slice(0, 2).join(".")}`;
        };
        for (const move of ["focus", "blur"])
          window.addEventListener(
            move,
            ({ target }) => focusMoves.push(`${move} ${focusTarget(target)}`),
            { capture: true, signal: recordFocus.signal },
          );
        press(
          [...section.querySelectorAll<HTMLButtonElement>("button")].find(
            (button) => button.textContent.trim() === addConditionLabel,
          ),
          "Add condition",
        );
        const row = await until(
          "new row",
          () =>
            section.querySelectorAll<HTMLElement>("[data-condition-row]")[
              before
            ],
        );
        focusMoves.push("row added");
        cleanup.defer(() => {
          const rows = modal()?.querySelectorAll<HTMLElement>(
            '[data-filter-section="view"] [data-condition-row]',
          );
          const remove = rows?.[before]?.querySelector<HTMLElement>(
            `button[aria-label=${JSON.stringify(removeConditionLabel)}]`,
          );
          if (remove) press(remove, "Remove condition");
        });
        press(
          row.querySelector<HTMLElement>(
            `button[aria-label=${JSON.stringify(editExpressionLabel)}]`,
          ),
          "Edit as expression",
        );
        const content = await until("expression field", () => {
          const rows = section.querySelectorAll<HTMLElement>(
            "[data-condition-row]",
          );
          return rows[before]?.querySelector<CodeMirrorElement>(".cm-content");
        });
        await until("hint in the empty field", () =>
          content.textContent.includes(expressionPlaceholder),
        );
        const editor = content.cmTile!.root.view;
        await page.activateMainWindow();
        editor.focus();
        await until(
          "focus in the field",
          () => document.activeElement === content && document.hasFocus(),
          5000,
        );
        focusMoves.push("field focused");
        const type = (text: string) => {
          editor.dispatch({
            selection: { anchor: 0, head: editor.state.doc.length },
          });
          page.input.insertText(document, text);
        };
        type("te");
        const listOpen = () =>
          document.querySelector<HTMLElement>(".cm-tooltip-autocomplete");
        await until("list opens", listOpen);
        focusMoves.push("list opened");
        // The key of a user goes only to the focused window, but sendKey sends it to this page in all cases.
        await page.activateMainWindow();
        focusMoves.push("window activated");
        const shown = await until(
          "list open with the focus in the field",
          () =>
            document.hasFocus() &&
            document.activeElement === content &&
            listOpen(),
        ).catch((error: unknown) => {
          const active = document.activeElement;
          throw new Error(
            `${error instanceof Error ? error.message : String(error)}; ${JSON.stringify(
              {
                windowFocus: document.hasFocus(),
                activeWindow: activeWindow === window,
                focus:
                  active === content
                    ? "field"
                    : (active?.outerHTML.slice(0, 120) ?? null),
                listOpen: listOpen() != null,
                doc: editor.state.doc.toString(),
                focusMoves,
              },
            )}`,
            { cause: error },
          );
        });
        const beforeEscape = {
          selected: shown.querySelector("[aria-selected]") !== null,
          updating: shown.matches(".cm-tooltip-autocomplete-disabled"),
          fieldFocus: document.activeElement === content,
          windowFocus: document.hasFocus(),
          focusMoves: [...focusMoves],
        };
        await key("Escape");
        await until(
          "Escape closes the list",
          () =>
            document.querySelector<HTMLElement>(".cm-tooltip-autocomplete") ==
            null,
        );
        const list = { dialog: modal() != null };
        if (modal() == null)
          return { list: { ...list, beforeEscape, focusMoves } };
        type("text.slice(1, ");
        await until("Signature Hint", () =>
          document.querySelector<HTMLElement>(".zt-signature-hint")!,
        );
        await page.observeFor(
          200,
          "CodeMirror opens a completion list 100 ms after typing stops and shows no pending state, so the window lets a list that will open do so",
        );
        if (
          document.querySelector<HTMLElement>(".cm-tooltip-autocomplete") !=
          null
        ) {
          await key("Escape");
          await until(
            "Escape closes the list over the hint",
            () =>
              document.querySelector<HTMLElement>(".cm-tooltip-autocomplete") ==
              null,
          );
        }
        await key("Escape");
        await until(
          "Escape closes the hint",
          () =>
            document.querySelector<HTMLElement>(".zt-signature-hint") == null,
        );
        const hint = { dialog: modal() != null };
        type("text.sli");
        await until("list opens", () =>
          document.querySelector<HTMLElement>(
            ".cm-tooltip-autocomplete li[aria-selected]",
          )!,
        );
        await page.observeFor(
          100,
          "CodeMirror's completion list ignores Tab and Enter for 75 ms after it opens and shows no state for that delay",
        );
        await key("Tab");
        await until(
          "Tab closes the list",
          () =>
            document.querySelector<HTMLElement>(".cm-tooltip-autocomplete") ==
            null,
        );
        const tab = {
          hintClosed: false,
          doc: editor.state.doc.toString(),
          dialog: modal() != null,
          focus: document.activeElement === content,
        };
        await until("Signature Hint of the method", () =>
          document.querySelector<HTMLElement>(".zt-signature-hint")!,
        );
        await key("Escape");
        await until(
          "Escape closes the hint",
          () =>
            document.querySelector<HTMLElement>(".zt-signature-hint") == null,
        );
        tab.hintClosed = modal() != null;
        const saved = () =>
          ((
            app.workspace.getLeavesOfType(
              "zotero-annotation-view",
            ) as AnnotationLeaf[]
          )[0]?.view.getState().query as string) ?? "";
        const settled = () =>
          new Promise<void>((r) => requestAnimationFrame(() => setTimeout(r)));
        const typed: Record<
          string,
          { doc: string; focus: boolean; dialog: boolean }
        > = {};
        for (const [name, keyCode] of [
          ["enter", "Enter"],
          ["tab", "Tab"],
        ] as const) {
          type("te");
          await until(`${name} list opens`, () =>
            document.querySelector<HTMLElement>(
              ".cm-tooltip-autocomplete li[aria-selected]",
            )!,
          );
          await page.observeFor(
            100,
            "CodeMirror's completion list ignores Tab and Enter for 75 ms after it opens and shows no state for that delay",
          );
          await key(keyCode);
          await key(".");
          await until(`${name} saves the typed text`, () =>
            saved()
              .split(String.fromCharCode(10))
              .some((line) => /text[.]["']?$/.test(line.trimEnd())),
          );
          await settled();
          typed[name] = {
            doc: editor.state.doc.toString(),
            focus: document.activeElement === content,
            dialog: modal() != null,
          };
          for (
            let left = 5;
            document.querySelector<HTMLElement>(
              ".cm-tooltip-autocomplete, .zt-signature-hint",
            ) != null;
            left--
          ) {
            if (left === 0)
              throw new Error(`Escape leaves a popup open after ${name}`);
            await key("Escape");
          }
        }
        return { list, hint, tab, typed };
      },
      {
        addConditionLabel: run.m.workbench_match_add_condition(),
        removeConditionLabel: run.m.workbench_match_remove_condition(),
        editExpressionLabel: run.m.workbench_match_edit_as_expression(),
        expressionPlaceholder: run.m.workbench_match_expression_placeholder(),
      },
    );
    expect(escapes).toEqual({
      list: { dialog: true },
      tab: {
        doc: "text.slice()",
        dialog: true,
        focus: true,
        hintClosed: true,
      },
      hint: { dialog: true },
      typed: {
        enter: { doc: "text.", focus: true, dialog: true },
        tab: { doc: "text.", focus: true, dialog: true },
      },
    });
    await obRun(
      run.vaultId,
      async (_context) => {
        const target = document.activeElement ?? document.body;
        target.dispatchEvent(
          new KeyboardEvent("keydown", {
            key: "Escape",
            code: "Escape",
            bubbles: true,
          }),
        );
      },
      undefined,
    );
    await obRunUntil(
      run.vaultId,
      async (_context) => {
        return document.querySelectorAll<HTMLElement>(".menu, .modal-container")
          .length;
      },
      undefined,
      {
        ready: (value) => value === 0,
        what: "the menus and modal containers to clear from the window",
      },
    );
  }, 120000);

  it("saves the sidebar filtered by one colour as a Query File, and a Literature Note that embeds it shows its Annotations of that colour", async () => {
    const savedPath = "query-files/Saved colour.zotquery";
    const notePath = `literatures/${annotationItem.literatureNoteName ?? annotationItem.key}.md`;
    const layout = await obRun(
      run.vaultId,
      async ({ app }) => {
        return JSON.stringify(app.workspace.getLayout());
      },
      undefined,
    );
    const noteText = await obRun(
      run.vaultId,
      async ({ app }, { notePath }) => {
        return await app.vault.read(app.vault.getFileByPath(notePath)!);
      },
      { notePath },
    );

    let picked = false;
    await using cleanup = new AsyncDisposableStack();
    cleanup.defer(async () => {
      if (picked) await pickSidebarColor(null);
      await obRun(
        run.vaultId,
        async ({ app }, { layout, notePath, noteText, savedPath }) => {
          await app.workspace.changeLayout(JSON.parse(layout));
          await app.vault.modify(app.vault.getFileByPath(notePath)!, noteText);
          const saved = app.vault.getFileByPath(savedPath)!;
          if (saved != null) await app.vault.delete(saved);
        },
        { layout, notePath, noteText, savedPath },
      );
    });
    await obRun(
      run.vaultId,
      async ({ app, page }, { annotationAttachmentPath }) => {
        const file = app.vault.getFileByPath(annotationAttachmentPath)!;
        const leaf = app.workspace.getLeaf("tab");
        await leaf.setViewState({
          type: page.reader.viewType,
          state: { file: file.path },
          active: true,
        });
        app.workspace.setActiveLeaf(leaf, { focus: true });
        app.commands.executeCommandById("zotlit:open-annot-view");
        app.commands.executeCommandById("zotlit:annot-view-follow-active-tab");
      },
      { annotationAttachmentPath: annotationAttachment.path! },
    );

    const expected = [...annotationKeys].sort();
    await obRunUntil(
      run.vaultId,
      async ({ app }) => {
        const view = (
          app.workspace.getLeavesOfType(
            "zotero-annotation-view",
          ) as AnnotationLeaf[]
        )[0]?.view;
        if (!view) return "null";
        await view.read;
        return [
          ...view.contentEl.querySelectorAll<HTMLElement>(
            ".zt-annot-card[data-zotero-annotation-key]",
          ),
        ]
          .map((n) => n.getAttribute("data-zotero-annotation-key"))
          .sort((a, b) =>
            String(a) < String(b) ? -1 : String(a) > String(b) ? 1 : 0,
          );
      },
      undefined,
      {
        ready: (value) => isDeepStrictEqual(value, expected),
        tries: 120,
        what: "the Annotation View cards to list the expected colour filtered keys",
      },
    );

    const color = attachmentAnnotations[0]!.color;
    const ofColor = attachmentAnnotations
      .filter((annotation) => annotation.color === color)
      .map(({ key }) => key)
      .sort();
    expect(ofColor.length).toBeGreaterThan(0);
    expect(ofColor.length).toBeLessThan(expected.length);
    expect(await pickSidebarColor(color)).toBe("picked");
    picked = true;
    await obRunUntil(
      run.vaultId,
      async ({ app }) => {
        const view = (
          app.workspace.getLeavesOfType(
            "zotero-annotation-view",
          ) as AnnotationLeaf[]
        )[0]?.view;
        if (!view) return "null";
        await view.read;
        return [
          ...view.contentEl.querySelectorAll<HTMLElement>(
            ".zt-annot-card[data-zotero-annotation-key]",
          ),
        ]
          .map((n) => n.getAttribute("data-zotero-annotation-key"))
          .sort((a, b) =>
            String(a) < String(b) ? -1 : String(a) > String(b) ? 1 : 0,
          );
      },
      undefined,
      {
        ready: (value) => isDeepStrictEqual(value, ofColor),
        tries: 80,
        what: "the Annotation View cards to list the expected colour keys",
      },
    );

    expect(
      await obRun(
        run.vaultId,
        async ({ app, page }) => {
          const { press } = page;
          const button = press(
            (
              app.workspace.getLeavesOfType(
                "zotero-annotation-view",
              ) as AnnotationLeaf[]
            )[0]?.view.contentEl.querySelector<HTMLElement>(
              "[data-annot-view-more-options]",
            ),
            "More options",
          );
          return {
            label: button.getAttribute("aria-label"),
          };
        },
        undefined,
      ),
    ).toEqual({ label: run.m.annot_view_more_tooltip() });

    await obRun(
      run.vaultId,
      async ({ page }, { saveQueryLabel }) => {
        (await page.menu("More options")).press(saveQueryLabel);
      },
      { saveQueryLabel: run.m.annot_view_save_as_query_file() },
    );

    const dialog = (await obRun(
      run.vaultId,
      async (_context) => {
        const modal = document.querySelector<HTMLElement>(
          ".modal.zt-save-query-file-modal",
        )!;
        return modal != null
          ? {
              fields: [
                ...modal.querySelectorAll<HTMLElement>("[data-save-field]"),
              ].map((n) => n.getAttribute("data-save-field")),
              records: [
                ...modal.querySelectorAll<HTMLInputElement>(
                  "[data-save-records]",
                ),
              ].map((n) => ({
                value: n.getAttribute("data-save-records"),
                checked: n.checked,
              })),
            }
          : null;
      },
      undefined,
    )) as {
      fields: string[];
      records: { value: string; checked: boolean }[];
    } | null;
    expect(dialog).toMatchObject({
      fields: ["name", "folder"],
      records: [
        {
          value: "this-item",
          checked: true,
        },
        {
          value: "note-item",
          checked: false,
        },
      ],
    });
    await obRun(
      run.vaultId,
      async ({ page }) => {
        const { press } = page;
        const modal = document.querySelector<HTMLElement>(
          ".modal.zt-save-query-file-modal",
        )!;
        const set = (field: string, value: string) => {
          const input = modal.querySelector<HTMLInputElement>(
            `[data-save-field="${field}"]`,
          )!;
          input.value = value;
          input.dispatchEvent(new Event("input", { bubbles: true }));
        };
        set("name", "Saved colour");
        set("folder", "query-files");
        press(
          modal
            .querySelector<HTMLInputElement>('[data-save-records="note-item"]')!
            .closest("label"),
          "note-item records",
        );
        press(
          modal.querySelector<HTMLElement>(
            ".modal-button-container button.mod-cta",
          ),
          "Save",
        );
      },
      undefined,
    );

    await obRunUntil(
      run.vaultId,
      async ({ app }, { savedPath }) => {
        const view = app.workspace.getMostRecentLeaf()?.view as
          | import("@zotlit/query-views/obsidian/query-view/file-view.ts").QueryFileView
          | undefined;
        if (
          view?.getViewType() !== "zotlit-query-file" ||
          view.file?.path !== savedPath
        )
          return "null";
        await view.query.settled;
        return {
          diagnostic:
            view.contentEl
              .querySelector<HTMLElement>("[data-query-diagnostic]")
              ?.getAttribute("data-query-diagnostic") ?? null,
          cards:
            view.contentEl.querySelectorAll<HTMLElement>(".zt-annot-card")
              .length,
        };
      },
      { savedPath },
      {
        ready: (value) =>
          isDeepStrictEqual(value, { diagnostic: "unbound-context", cards: 0 }),
        tries: 120,
        what: "the saved Query File to report the unbound-context diagnostic with no cards",
      },
    );
    const saved = await obRun(
      run.vaultId,
      async ({ app }, { savedPath }) => {
        return await app.vault.read(app.vault.getFileByPath(savedPath)!);
      },
      { savedPath },
    );
    expect(saved).toMatch(/^filters: item == this\.item$/m);
    expect(saved).toMatch(/^ {4}filters: color/m);

    await obRun(
      run.vaultId,
      async ({ app }, { notePath, updatedNoteText }) => {
        const file = app.vault.getFileByPath(notePath)!;
        await app.vault.modify(file, updatedNoteText);
        const leaf = app.workspace.getLeaf("tab");
        await leaf.openFile(file, { state: { mode: "preview" } });
        app.workspace.setActiveLeaf(leaf, { focus: true });
      },
      {
        notePath,
        updatedNoteText: noteText.replace(
          regex("^(---\n[\\s\\S]*?\n---\n)"),
          "$1\n![[Saved colour.zotquery]]\n\n",
        ),
      },
    );
    const savedEmbed = await revealQueryView(run.vaultId, notePath, {
      embed: "Saved colour.zotquery",
    });
    await readQueryViewUntil(
      run.vaultId,
      async ({ page }, { savedEmbed }) => {
        const el = await page.revealQueryView(savedEmbed);
        return {
          cards: [
            ...el.querySelectorAll(
              ".zt-annot-card[data-zotero-annotation-key]",
            ),
          ]
            .map((node) => node.getAttribute("data-zotero-annotation-key"))
            .sort((a, b) =>
              String(a) < String(b) ? -1 : String(a) > String(b) ? 1 : 0,
            ),
          diagnostic:
            el
              .querySelector("[data-query-diagnostic]")
              ?.getAttribute("data-query-diagnostic") ?? null,
        };
      },
      { savedEmbed },
      {
        ready: ({ cards }) => JSON.stringify(cards) === JSON.stringify(ofColor),
        what: "Query File embed",
        tries: 120,
      },
    );
  }, 180000);

  it("keeps the colour filter of the next Item when the sidebar moves to it from an Item with a colour filter", async () => {
    const itemA = annotationItem.key;
    const itemB = "DMIANART";
    const annotationsOf = (itemKey: string) => {
      const item = ITEMS.find(({ key }) => key === itemKey)!;
      const attachments = new Set(
        ATTACHMENTS.filter(
          ({ parentItemID }) => parentItemID === item.itemID,
        ).map(({ itemID }) => itemID),
      );
      return ANNOTATIONS.filter(({ parentItemID }) =>
        attachments.has(parentItemID),
      );
    };
    const keysOf = (itemKey: string, color?: string) =>
      annotationsOf(itemKey)
        .filter(
          (annotation) => color === undefined || annotation.color === color,
        )
        .map(({ key }) => key)
        .sort();
    const colorA = attachmentAnnotations[0]!.color;
    const colorB = annotationsOf(itemB).find(
      ({ color }) => color !== colorA,
    )!.color;
    expect(keysOf(itemB, colorB).length).toBeLessThan(keysOf(itemB).length);
    const filterKeys = [itemA, itemB].map(
      (key) => `zotlit-annot-filter-${key}`,
    );

    const saved = await obRun(
      run.vaultId,
      async ({ app }, { filterKeys }) => {
        const saved = JSON.stringify({
          layout: app.workspace.getLayout(),
          filters: filterKeys.map((key) => app.loadLocalStorage(key) ?? null),
        });
        for (const key of filterKeys) app.saveLocalStorage(key, null);
        return saved;
      },
      { filterKeys },
    );
    await using cleanup = new AsyncDisposableStack();
    cleanup.defer(async () => {
      await obRun(
        run.vaultId,
        async ({ app }, { saved, filterKeys }) => {
          const { layout, filters } = JSON.parse(saved) as {
            layout: unknown;
            filters: unknown[];
          };
          await app.workspace.changeLayout(layout);
          filterKeys.forEach((key, index) =>
            app.saveLocalStorage(key, filters[index]),
          );
        },
        { saved, filterKeys },
      );
    });

    const showItem = (itemKey: string) =>
      obRun(
        run.vaultId,
        async ({ app }, { itemKey }) => {
          const type = "zotero-annotation-view";
          let leaf = app.workspace.getLeavesOfType(type)[0] as
            | AnnotationLeaf
            | undefined;
          if (!leaf) {
            leaf = app.workspace.getRightLeaf(false)! as AnnotationLeaf;
            await leaf.setViewState({
              type,
              state: { followMode: "pinned", pinnedItemKey: itemKey },
              active: true,
            });
          } else leaf.view.pinItem(itemKey);
          await app.workspace.revealLeaf(leaf);
        },
        { itemKey },
      );
    const cardsShow = (keys: string[], what: string) =>
      obRunUntil(
        run.vaultId,
        async ({ app }) => {
          const view = (
            app.workspace.getLeavesOfType(
              "zotero-annotation-view",
            ) as AnnotationLeaf[]
          )[0]?.view;
          if (!view) return null;
          await view.read;
          return [
            ...view.contentEl.querySelectorAll<HTMLElement>(
              ".zt-annot-card[data-zotero-annotation-key]",
            ),
          ]
            .map((card) => card.getAttribute("data-zotero-annotation-key")!)
            .sort();
        },
        undefined,
        { ready: (shown) => isDeepStrictEqual(shown, keys), tries: 80, what },
      );

    await showItem(itemB);
    await cardsShow(
      keysOf(itemB),
      "the sidebar to show the Annotations of Item B",
    );
    expect(await pickSidebarColor(colorB)).toBe("picked");
    await cardsShow(
      keysOf(itemB, colorB),
      "the sidebar to show the Annotations of Item B in its chosen colour",
    );

    await showItem(itemA);
    await cardsShow(
      keysOf(itemA),
      "the sidebar to show the Annotations of Item A",
    );
    expect(await pickSidebarColor(colorA)).toBe("picked");
    await cardsShow(
      keysOf(itemA, colorA),
      "the sidebar to show the Annotations of Item A in its chosen colour",
    );

    await showItem(itemB);
    await cardsShow(
      keysOf(itemB, colorB),
      "the sidebar to show Item B again in the colour chosen for it",
    );
  });

  it("recovers when the data directory is corrected after a start without Zotero data", async () => {
    const plainPath = "Annotation recovery plain.md";
    const keyedPath = "Annotation recovery keyed.md";
    const paths = [plainPath, keyedPath];
    const saved = await obRun(
      run.vaultId,
      ({ app, zotlit }) => ({
        layout: JSON.stringify(app.workspace.getLayout()),
        dataDir: zotlit.services.bridge.runSync(
          zotlit.services.zoteroPref.current,
        ).dataDirOverride,
      }),
      undefined,
    );
    const emptyDir = join(e2eFixture.root, "annotations-not-found");
    const setDataDir = (dataDir: string | null) =>
      obRun(
        run.vaultId,
        ({ zotlit }, { dataDir }) => {
          zotlit.services.bridge.runSync(
            zotlit.services.zoteroPref.setDataDir(dataDir),
          );
        },
        { dataDir },
      );
    await using cleanup = new AsyncDisposableStack();
    await mkdir(emptyDir, { recursive: true });
    cleanup.defer(() => rm(emptyDir, { recursive: true, force: true }));
    cleanup.defer(async () => {
      await setDataDir(saved.dataDir);
      await obRun(
        run.vaultId,
        async ({ app }, { layout, paths }) => {
          await app.workspace.changeLayout(JSON.parse(layout));
          for (const path of paths) {
            const file = app.vault.getFileByPath(path);
            if (file) await app.vault.delete(file);
          }
        },
        { layout: saved.layout, paths },
      );
    });

    await obRun(
      run.vaultId,
      async ({ app }, { plainPath, keyedPath, itemKey }) => {
        const file = await app.vault.create(plainPath, "Plain note.\n");
        await app.vault.create(
          keyedPath,
          `---\nzotero-key: ${itemKey}\n---\nKeyed note.\n`,
        );
        const leaf = app.workspace.getLeaf("tab");
        await leaf.openFile(file, { state: { mode: "preview" } });
        app.workspace.setActiveLeaf(leaf, { focus: true });
        app.commands.executeCommandById("zotlit:open-annot-view");
        app.commands.executeCommandById("zotlit:annot-view-follow-active-tab");
      },
      { plainPath, keyedPath, itemKey: annotationItem.key },
    );
    await setDataDir(emptyDir);
    await reloadWindow(run.vaultId);

    const sidebar = (
      what: string,
      ready: (shown: {
        item: string | null;
        problem: boolean;
        cards: string[];
      }) => boolean,
    ) =>
      obRunUntil(
        run.vaultId,
        async ({ app }) => {
          const view = (
            app.workspace.getLeavesOfType(
              "zotero-annotation-view",
            ) as AnnotationLeaf[]
          )[0]?.view;
          if (!view?.snapshot) return null;
          await view.read;
          return {
            item: view.snapshot.itemKey,
            problem: view.snapshot.queryProblem !== null,
            cards: [
              ...view.contentEl.querySelectorAll<HTMLElement>(
                ".zt-annot-card[data-zotero-annotation-key]",
              ),
            ]
              .map((card) => card.dataset.zoteroAnnotationKey!)
              .toSorted(),
          };
        },
        undefined,
        { ready: (shown) => shown !== null && ready(shown), tries: 80, what },
      );
    await sidebar(
      "the Annotation View to say that ZotLit cannot read Zotero",
      ({ problem, cards }) => problem && cards.length === 0,
    );

    await setDataDir(saved.dataDir);
    await sidebar(
      "the Annotation View to ask for a paper again",
      ({ item, problem }) => !problem && item === null,
    );
    await obRun(
      run.vaultId,
      async ({ app }, { keyedPath }) => {
        const leaf = app.workspace.getLeavesOfType("markdown")[0]!;
        await leaf.openFile(app.vault.getFileByPath(keyedPath)!, {
          state: { mode: "preview" },
        });
        app.workspace.setActiveLeaf(leaf, { focus: true });
      },
      { keyedPath },
    );
    await sidebar(
      "the Annotation View to show the Annotations of the opened note",
      ({ problem, cards }) =>
        !problem && isDeepStrictEqual(cards, [...annotationKeys].toSorted()),
    );
  }, 180_000);
});
