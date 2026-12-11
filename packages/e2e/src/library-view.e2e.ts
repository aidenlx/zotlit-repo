import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { isDeepStrictEqual } from "node:util";
import type { WorkspaceLeaf, MarkdownView } from "obsidian";
import { describe, expect, it } from "vitest";

import type { StoredLibraryViewDocument } from "@zotlit/library-view/obsidian/library/document.ts";
import type { QueryFileView } from "@zotlit/query-views/obsidian/query-view/file-view.ts";
import {
  ANNOTATIONS,
  ATTACHMENTS,
  COLLECTIONS,
  DEMO_ITEMS,
  ITEMS,
  LIBRARIES,
  LIBRARY_SCOPE_SETTING_KEY,
  NOTES,
} from "@zotlit/scripts/fixture";
import type { FixtureItem } from "@zotlit/scripts/fixture";
import { arrayContaining } from "@zotlit/shared/__fixtures__/matchers";

import { annotationOpenKeys } from "./annotation-open-subpath.ts";
import { prepareRunWindow } from "./background-throttling.ts";
import type { LibraryView } from "./desktop-library-view.ts";
import { reachable } from "./e2e-run-fixture.ts";
import {
  MY_LIBRARY_DOCUMENT,
  annotationAttachment,
  annotationItem,
  e2eFixture,
  e2eVaultPath,
  fixtureActivity,
} from "./e2e-run-fixture.ts";
import { registerEndToEndRunHooks, run } from "./e2e-run-lifecycle.ts";
import { startDatabaseRefresh } from "./e2e-run-note-helpers.ts";
import * as suite from "./e2e-run-suite-helpers.ts";
import { obRun, obRunUntil } from "./obsidian-cli.ts";
import { cli } from "./obsidian-cli.ts";
import type { LibraryLeaf } from "./page-library-types.ts";
import type { LibraryWorkerMessage } from "./page-library-types.ts";
import type {} from "./page-library-types.ts";
import type { PagePdfReaderView } from "./page-notes-types.ts";
import { verifyPdfReads } from "./pdf-reads.ts";
import { verifyRecentUses } from "./recent-uses.ts";
import { e2eResultsDir } from "./results-dir.ts";
import { writeLastReadAsZoteroSaves } from "./zotero-save-form.ts";

async function waitForLibraryDocument(
  vaultId: string,
  expected: unknown,
  what: string,
): Promise<void> {
  await obRunUntil(
    vaultId,
    async ({ zotlit }) => {
      return JSON.stringify(
        zotlit.services.bridge.runSync(zotlit.services.settings.current)[
          "library.document"
        ],
        [
          "node",
          "kind",
          "library",
          "type",
          "path",
          "sort",
          "property",
          "direction",
        ],
      );
    },
    undefined,
    { ready: (value) => value === JSON.stringify(expected), what },
  );
}

describe.skipIf(!reachable)("End-to-end Run", () => {
  registerEndToEndRunHooks();

  it("opens the Library View from the ribbon and the command, lists My Library newest first, and keeps a sort change across a plugin reload, with Zotero closed", async () => {
    const layout = await obRun(
      run.vaultId,
      async ({ app }) => {
        return JSON.stringify(app.workspace.getLayout());
      },
      undefined,
    );
    const stored = await obRun(
      run.vaultId,
      async ({ zotlit }) => {
        return zotlit.services.bridge.runSync(zotlit.services.settings.current)[
          "library.document"
        ] as StoredLibraryViewDocument | null;
      },
      undefined,
    );
    await using cleanup = new AsyncDisposableStack();
    cleanup.defer(async () => {
      await obRun(
        run.vaultId,
        async ({ app, zotlit }, { stored, layout }) => {
          const { settings, bridge } = zotlit.services;
          bridge.runSync(settings.update({ "library.document": stored }));
          await bridge.runPromise(settings.flush);
          await app.workspace.changeLayout(JSON.parse(layout));
        },
        { stored: stored, layout: layout },
      );
    });
    await obRun(
      run.vaultId,
      async ({ app, zotlit }, { myLibraryDocument }) => {
        (
          app.workspace.getLeavesOfType("zotlit-library") as (WorkspaceLeaf & {
            view: LibraryView;
          })[]
        ).forEach((leaf) => leaf.detach());
        const { settings, bridge } = zotlit.services;
        bridge.runSync(
          settings.update({ "library.document": myLibraryDocument }),
        );
        await bridge.runPromise(settings.flush);
      },
      { myLibraryDocument: MY_LIBRARY_DOCUMENT },
    );

    interface Library {
      leaves: number;
      active: string | null;
      title: string;
      phase: string;
      failure: string | null;
      count: string | null;
      rows: string[];
    }

    const personal = ITEMS.filter(
      ({ libraryID }) =>
        libraryID === LIBRARIES.find(({ type }) => type === "user")!.libraryID,
    );
    const modified = new Map(
      personal.map(({ key, dateModified }) => [key, dateModified]),
    );
    const times = (direction: 1 | -1) =>
      personal
        .map(({ dateModified }) => dateModified)
        .toSorted((a, b) => direction * a.localeCompare(b));
    const expectSeedOrder = (library: Library, direction: 1 | -1) => {
      expect(library.count).toBe(String(personal.length));
      expect(library.rows.toSorted()).toEqual(
        personal.map(({ key }) => key).toSorted(),
      );
      expect(library.rows.map((key) => modified.get(key))).toEqual(
        times(direction),
      );
    };

    await obRun(
      run.vaultId,
      async ({ page }, { value }) => {
        const { press } = page;
        press(
          document.querySelector<HTMLElement>(value),
          "Library View ribbon icon",
        );
      },
      {
        value: `.side-dock-ribbon-action[aria-label="${run.m.command_open_library_view_name()}"]`,
      },
    );
    const drawn = (library: Library) =>
      library.phase === "ready" &&
      library.count !== null &&
      library.rows.length === Number(library.count);
    const opened = await obRunUntil(
      run.vaultId,
      async ({ app }) => {
        const leaves = app.workspace.getLeavesOfType(
          "zotlit-library",
        ) as (WorkspaceLeaf & { view: LibraryView })[];
        const view = leaves[0]?.view;
        if (!view?.query) return null;
        await view.query.settled;
        const el = view.contentEl;
        const state = view.query.state.getState();
        return {
          leaves: leaves.length,
          active: app.workspace.getMostRecentLeaf()?.view.getViewType() ?? null,
          title: view.getDisplayText(),
          phase: state.phase,
          failure: state.failure?.diagnostic.code ?? null,
          count:
            el
              .querySelector<HTMLElement>("[data-query-count]")
              ?.getAttribute("data-query-count") ?? null,
          rows: [
            ...el.querySelectorAll<HTMLElement>(
              'tr[data-query-table-row="item"], [data-query-papers-row]',
            ),
          ].map(
            (n) =>
              n.getAttribute("data-query-key")! ??
              n.getAttribute("data-query-papers-row")!,
          ),
        };
      },
      undefined,
      {
        what: "Library View",
        tries: 120,
        ready: (value) => value !== null && drawn(value),
      },
    );
    expect(opened).toMatchObject({
      leaves: 1,
      active: "zotlit-library",
      title: run.m.library_view_name(),
      failure: null,
    });
    expectSeedOrder(opened!, -1);
    const icons = (await obRun(
      run.vaultId,
      async ({ app }, { value }) => {
        return [
          document.querySelector<HTMLElement>(value),
          (
            (
              app.workspace.getLeavesOfType(
                "zotlit-library",
              ) as (WorkspaceLeaf & { view: LibraryView })[]
            )[0]! as LibraryLeaf & { view: LibraryView }
          ).tabHeaderInnerIconEl.querySelector<HTMLElement>("svg"),
        ].map((svg) => {
          const g = svg?.querySelector<HTMLElement>("g");
          return (
            g && {
              transform: g.getAttribute("transform"),
              fill: g.getAttribute("fill"),
              paths: [...g.querySelectorAll<HTMLElement>("path")].map((p) =>
                p.getAttribute("d"),
              ),
            }
          );
        });
      },
      {
        value: `.side-dock-ribbon-action[aria-label="${run.m.command_open_library_view_name()}"] svg`,
      },
    )) as unknown[];
    const mark = {
      transform: "scale(6.25)",
      fill: "currentColor",
      paths: [
        "M1.69 1 H12 V4 L5.97 12 H15 V15 H1.78 A0.78 0.78 0 0 1 1 14.22 V12.55 A1.65 1.65 0 0 1 1.33 11.56 L7.03 4 H1.21 A0.21 0.21 0 0 1 1 3.79 V1.69 A0.69 0.69 0 0 1 1.69 1 Z",
        "M12 1 H15 V12 L13.5 10.5 L12 12 Z",
      ],
    };
    expect(icons).toEqual([mark, mark]);

    for (const invoke of ["command", "ribbon"] as const) {
      await obRun(
        run.vaultId,
        async ({ app }) => {
          await app.workspace
            .getLeaf("tab")
            .openFile(app.vault.getMarkdownFiles()[0]!);
        },
        undefined,
      );
      expect(
        (await obRunUntil(
          run.vaultId,
          async ({ app }) => {
            const leaves = app.workspace.getLeavesOfType(
              "zotlit-library",
            ) as (WorkspaceLeaf & { view: LibraryView })[];
            const view = leaves[0]?.view;
            if (!view?.query) return null;
            await view.query.settled;
            const el = view.contentEl;
            const state = view.query.state.getState();
            return {
              leaves: leaves.length,
              active:
                app.workspace.getMostRecentLeaf()?.view.getViewType() ?? null,
              title: view.getDisplayText(),
              phase: state.phase,
              failure: state.failure?.diagnostic.code ?? null,
              count:
                el
                  .querySelector<HTMLElement>("[data-query-count]")
                  ?.getAttribute("data-query-count") ?? null,
              rows: [
                ...el.querySelectorAll<HTMLElement>(
                  'tr[data-query-table-row="item"], [data-query-papers-row]',
                ),
              ].map(
                (n) =>
                  n.getAttribute("data-query-key")! ??
                  n.getAttribute("data-query-papers-row")!,
              ),
            };
          },
          undefined,
          {
            what: "Library View",
            tries: 120,
            ready: (value) =>
              value !== null &&
              ((library) => library.active !== "zotlit-library")(value),
          },
        ))!.leaves,
      ).toBe(1);
      await obRun(
        run.vaultId,
        ({ app, page }, { invoke, ribbonLabel }) => {
          if (invoke === "command")
            app.commands.executeCommandById("zotlit:open-library-view");
          else
            page.press(
              document.querySelector<HTMLElement>(
                `.side-dock-ribbon-action[aria-label="${ribbonLabel}"]`,
              ),
              "Library View ribbon icon",
            );
          return "true";
        },
        { invoke, ribbonLabel: run.m.command_open_library_view_name() },
      );
      expect(
        await obRunUntil(
          run.vaultId,
          async ({ app }) => {
            const leaves = app.workspace.getLeavesOfType(
              "zotlit-library",
            ) as (WorkspaceLeaf & { view: LibraryView })[];
            const view = leaves[0]?.view;
            if (!view?.query) return null;
            await view.query.settled;
            const el = view.contentEl;
            const state = view.query.state.getState();
            return {
              leaves: leaves.length,
              active:
                app.workspace.getMostRecentLeaf()?.view.getViewType() ?? null,
              title: view.getDisplayText(),
              phase: state.phase,
              failure: state.failure?.diagnostic.code ?? null,
              count:
                el
                  .querySelector<HTMLElement>("[data-query-count]")
                  ?.getAttribute("data-query-count") ?? null,
              rows: [
                ...el.querySelectorAll<HTMLElement>(
                  'tr[data-query-table-row="item"], [data-query-papers-row]',
                ),
              ].map(
                (n) =>
                  n.getAttribute("data-query-key")! ??
                  n.getAttribute("data-query-papers-row")!,
              ),
            };
          },
          undefined,
          {
            what: "Library View",
            tries: 120,
            ready: (value) =>
              value !== null &&
              ((library) => library.active === "zotlit-library")(value),
          },
        ),
      ).toMatchObject({ leaves: 1 });
    }

    await obRun(
      run.vaultId,
      async ({ app, page }) => {
        const { until, pick } = page;
        const el = (
          app.workspace.getLeavesOfType("zotlit-library") as (WorkspaceLeaf & {
            view: LibraryView;
          })[]
        )[0]!.view.contentEl;
        const popover = await page.openToolbarPopover(el, "sort");
        await pick(
          await until("sort direction", () =>
            popover.querySelector<HTMLButtonElement | HTMLSelectElement>(
              "[data-sort-direction]",
            ),
          ),
          "ASC",
          "sort direction",
        );
      },
      undefined,
    );
    expectSeedOrder(
      (await obRunUntil(
        run.vaultId,
        async ({ app }) => {
          const leaves = app.workspace.getLeavesOfType(
            "zotlit-library",
          ) as (WorkspaceLeaf & { view: LibraryView })[];
          const view = leaves[0]?.view;
          if (!view?.query) return null;
          await view.query.settled;
          const el = view.contentEl;
          const state = view.query.state.getState();
          return {
            leaves: leaves.length,
            active:
              app.workspace.getMostRecentLeaf()?.view.getViewType() ?? null,
            title: view.getDisplayText(),
            phase: state.phase,
            failure: state.failure?.diagnostic.code ?? null,
            count:
              el
                .querySelector<HTMLElement>("[data-query-count]")
                ?.getAttribute("data-query-count") ?? null,
            rows: [
              ...el.querySelectorAll<HTMLElement>(
                'tr[data-query-table-row="item"], [data-query-papers-row]',
              ),
            ].map(
              (n) =>
                n.getAttribute("data-query-key")! ??
                n.getAttribute("data-query-papers-row")!,
            ),
          };
        },
        undefined,
        {
          what: "Library View",
          tries: 120,
          ready: (value) =>
            value !== null &&
            ((library) =>
              drawn(library) && library.rows[0] !== opened!.rows[0])(value),
        },
      ))!,
      1,
    );
    await obRunUntil(
      run.vaultId,
      async ({ zotlit }) => {
        return JSON.stringify(
          zotlit.services.bridge.runSync(zotlit.services.settings.current)[
            "library.document"
          ]?.sort,
        );
      },
      undefined,
      {
        ready: (value) =>
          value ===
          JSON.stringify([{ property: "dateModified", direction: "ASC" }]),
        what: "the saved library.document sort to be date modified ascending",
      },
    );

    await obRunUntil(
      run.vaultId,
      async ({ app }) => {
        return await app.plugins
          .disablePlugin("zotlit")
          .then(function () {
            return app.plugins.enablePlugin("zotlit");
          })
          .then(function () {
            return true;
          });
      },
      undefined,
      {
        tries: 20,
        what: "the zotlit plugin to finish a disable and re-enable cycle",
      },
    );
    const reloaded = await obRunUntil(
      run.vaultId,
      async ({ app }) => {
        const leaves = app.workspace.getLeavesOfType(
          "zotlit-library",
        ) as (WorkspaceLeaf & { view: LibraryView })[];
        const view = leaves[0]?.view;
        if (!view?.query) return null;
        await view.query.settled;
        const el = view.contentEl;
        const state = view.query.state.getState();
        return {
          leaves: leaves.length,
          active: app.workspace.getMostRecentLeaf()?.view.getViewType() ?? null,
          title: view.getDisplayText(),
          phase: state.phase,
          failure: state.failure?.diagnostic.code ?? null,
          count:
            el
              .querySelector<HTMLElement>("[data-query-count]")
              ?.getAttribute("data-query-count") ?? null,
          rows: [
            ...el.querySelectorAll<HTMLElement>(
              'tr[data-query-table-row="item"], [data-query-papers-row]',
            ),
          ].map(
            (n) =>
              n.getAttribute("data-query-key")! ??
              n.getAttribute("data-query-papers-row")!,
          ),
        };
      },
      undefined,
      {
        what: "Library View",
        tries: 120,
        ready: (value) => value !== null && drawn(value),
      },
    );
    expect(reloaded).toMatchObject({ leaves: 1, failure: null });
    expectSeedOrder(reloaded!, 1);
  });

  it("refreshes the empty quick switcher after a lastRead-only write without restarting Obsidian", async () => {
    const readItem = ITEMS.find((item) => item.itemID === 20)!;
    const attachment = ATTACHMENTS.find(
      (entry) => entry.parentItemID === readItem.itemID,
    )!;
    using sqlite = new DatabaseSync(e2eFixture.databasePath);
    const modified = sqlite
      .prepare("SELECT dateModified FROM items WHERE itemID = ?")
      .get(readItem.itemID);
    const [firstKeyBefore] = await obRun(
      run.vaultId,
      async ({ zotlit }) => {
        return (await zotlit.services.itemLookup.search("", { limit: 1 })).map(
          (hit) => hit.item.indexedKey,
        );
      },
      undefined,
    );
    await using cleanup = new AsyncDisposableStack();
    const lastReadBefore = writeLastReadAsZoteroSaves(
      e2eFixture.databasePath,
      attachment,
      2208988800,
    );
    cleanup.defer(async () => {
      writeLastReadAsZoteroSaves(
        e2eFixture.databasePath,
        attachment,
        lastReadBefore,
      );
      await obRun(
        run.vaultId,
        async ({ zotlit, page }) => {
          const prompt =
            activeDocument.querySelector<HTMLElement>(".prompt input");
          if (prompt !== null) page.input.legacyKeydown(prompt, "Escape");
          await zotlit.services.bridge.runPromise(
            zotlit.services.zoteroReads.refresh,
          );
        },
        undefined,
      );
      await obRunUntil(
        run.vaultId,
        async ({ zotlit }) => {
          return (
            await zotlit.services.itemLookup.search("", { limit: 1 })
          ).map((hit) => hit.item.indexedKey);
        },
        undefined,
        {
          what: "empty search to reflect the restored read",
          tries: 160,
          ready: (value) => value?.[0] === firstKeyBefore,
        },
      );
    });
    expect(
      sqlite
        .prepare("SELECT dateModified FROM items WHERE itemID = ?")
        .get(readItem.itemID),
    ).toEqual(modified);
    await obRunUntil(
      run.vaultId,
      async ({ zotlit }) => {
        return (await zotlit.services.itemLookup.search("", { limit: 1 })).map(
          (hit) => hit.item.indexedKey,
        );
      },
      undefined,
      {
        what: "empty search to reflect the Zotero read",
        tries: 160,
        ready: (value) =>
          value !== null && ((keys) => keys[0] === readItem.key)(value),
      },
    );
    await obRun(
      run.vaultId,
      async ({ app }) => {
        app.commands.executeCommandById("zotlit:note-quick-switcher");
      },
      undefined,
    );
    await obRunUntil(
      run.vaultId,
      async (_context, { readItemTitle }) => {
        return activeDocument
          .querySelector<HTMLElement>(".prompt .suggestion-item")
          ?.textContent.includes(readItemTitle);
      },
      { readItemTitle: readItem.title },
      {
        what: "the quick switcher's first suggestion to include the read item's title",
      },
    );
  });

  it("opens a new Library View on Recent, lists the Library Scope newest activity first in rows of two lines at most, keeps the tree toggle beside the search box on a narrow pane, sorts that way again when Recent is selected again, and leaves Recent's own sort behind on a Collection", async () => {
    const snapshot = await obRun(
      run.vaultId,
      async ({ app, zotlit }, { libraryScopeSettingKey }) => {
        return {
          layout: JSON.stringify(app.workspace.getLayout()),
          document: (zotlit.services.bridge.runSync(
            zotlit.services.settings.current,
          )["library.document"] ?? null) as StoredLibraryViewDocument | null,
          scope: zotlit.services.bridge.runSync(
            zotlit.services.settings.current,
          )[libraryScopeSettingKey],
        };
      },
      { libraryScopeSettingKey: LIBRARY_SCOPE_SETTING_KEY },
    );
    await using cleanup = new AsyncDisposableStack();
    cleanup.defer(async () => {
      await obRun(
        run.vaultId,
        async (
          { app, zotlit },
          { snapshot: saved, libraryScopeSettingKey },
        ) => {
          const { settings, bridge } = zotlit.services;
          bridge.runSync(
            settings.update({
              "library.document": saved.document,
              [libraryScopeSettingKey]: saved.scope,
            }),
          );
          await bridge.runPromise(settings.flush);
          await app.workspace.changeLayout(JSON.parse(saved.layout));
        },
        {
          snapshot: snapshot,
          libraryScopeSettingKey: LIBRARY_SCOPE_SETTING_KEY,
        },
      );
    });
    const library = (type: "user" | number) =>
      LIBRARIES.find((entry) =>
        type === "user" ? entry.type === "user" : entry.groupID === type,
      )!;
    const personal = library("user");
    const shared = library(4200309);

    await obRun(
      run.vaultId,
      async ({ app, zotlit }, { libraryScopeSettingKey, document }) => {
        (
          app.workspace.getLeavesOfType("zotlit-library") as (WorkspaceLeaf & {
            view: LibraryView;
          })[]
        ).forEach((leaf) => leaf.detach());
        const { settings, bridge } = zotlit.services;
        bridge.runSync(
          settings.update({
            "library.document": null,
            [libraryScopeSettingKey]: document,
          }),
        );
        await bridge.runPromise(settings.flush);
      },
      {
        libraryScopeSettingKey: LIBRARY_SCOPE_SETTING_KEY,
        document: {
          mode: "selected",
          libraries: [personal, shared].map(({ groupID }) =>
            groupID === null
              ? { type: "personal" as const }
              : { type: "group" as const, groupID },
          ),
        },
      },
    );

    const indexedKey = (item: FixtureItem) => {
      const { groupID } = LIBRARIES.find(
        (entry) => entry.libraryID === item.libraryID,
      )!;
      return groupID === null ? item.key : `${item.key}g${groupID}`;
    };
    const uses = await obRun(
      run.vaultId,
      async ({ zotlit }) => {
        return zotlit.services.bridge.runSync(zotlit.services.useLedger.uses);
      },
      undefined,
    );
    const activity = new Map(
      ITEMS.map((item) => [
        indexedKey(item),
        Math.max(
          Temporal.Instant.from(`${fixtureActivity(item).replace(" ", "T")}Z`)
            .epochMilliseconds,
          uses[indexedKey(item)] ?? 0,
        ),
      ]),
    );
    const expectRecent = (
      shown: Shown,
      libraries: readonly (typeof personal)[],
      direction: 1 | -1,
    ) => {
      const items = ITEMS.filter((item) =>
        libraries.some(({ libraryID }) => libraryID === item.libraryID),
      );
      expect(shown.rows.toSorted()).toEqual(items.map(indexedKey).toSorted());
      expect(shown.rows.map((key) => activity.get(key))).toEqual(
        items
          .map((item) => activity.get(indexedKey(item))!)
          .toSorted((a, b) => direction * (a - b)),
      );
      expect(shown.lines.every((lines) => lines <= 2)).toBe(true);
    };

    interface Shown {
      phase: string;
      header: string | null;
      recent: boolean;
      count: string | null;
      rows: string[];
      lines: number[];
      sort: { set: boolean; text: string | null };
    }

    const listing = (count: number) => (shown: Shown) =>
      shown.phase === "ready" &&
      shown.count === String(count) &&
      shown.rows.length === count;

    const size = (libraries: readonly (typeof personal)[]) =>
      ITEMS.filter((item) =>
        libraries.some(({ libraryID }) => libraryID === item.libraryID),
      ).length;

    await obRun(
      run.vaultId,
      async ({ app }) => {
        app.commands.executeCommandById("zotlit:open-library-view");
      },
      undefined,
    );
    const opened = await obRunUntil(
      run.vaultId,
      async ({ app }) => {
        const view = (
          app.workspace.getLeavesOfType("zotlit-library") as (WorkspaceLeaf & {
            view: LibraryView;
          })[]
        )[0]?.view;
        if (!view?.tree) return null;
        await view.query.settled;
        await view.tree.settled;
        const el = view.contentEl;
        const rows = [
          ...el.querySelectorAll<HTMLElement>("[data-query-papers-row]"),
        ];
        const sort = el.querySelector<HTMLElement>(
          '[data-query-toolbar="sort"]',
        );
        return {
          sort: {
            set: sort?.hasAttribute("data-active") ?? false,
            text: sort?.textContent ?? null,
          },
          phase: view.query.state.getState().phase,
          header: ((h: Element | null) =>
            h
              ? ["[data-library-header]", "[data-library-header-count]"]
                  .map((s) => h.querySelector(s)?.textContent ?? "")
                  .filter((t) => t !== "")
                  .join(" | ")
              : null)(el.querySelector("[data-library-heading]")),
          recent: [
            ...el.querySelectorAll<HTMLElement>("[data-library-node]"),
          ].some(
            (n) =>
              n.getAttribute("data-library-node") === '["recent"]' &&
              n.getAttribute("aria-selected") === "true",
          ),
          count:
            el
              .querySelector<HTMLElement>("[data-query-count]")
              ?.getAttribute("data-query-count") ?? null,
          rows: rows.map((n) => n.getAttribute("data-query-papers-row")!),
          lines: rows.map(
            (n) =>
              n.querySelector<HTMLElement>("[data-query-papers-title]")!
                .parentElement!.childElementCount,
          ),
        };
      },
      undefined,
      {
        what: "Library View",
        tries: 120,
        ready: (value) =>
          value !== null && listing(size([personal, shared]))(value),
      },
    );
    expect(opened).toMatchObject({
      recent: true,
      header: `${run.m.library_view_recent()} | ${run.m.library_view_heading_papers({ count: size([personal, shared]) })}`,
    });
    expectRecent(opened!, [personal, shared], -1);
    const reasons = await obRun(
      run.vaultId,
      async ({ app }) => {
        const view = (
          app.workspace.getLeavesOfType("zotlit-library") as (WorkspaceLeaf & {
            view: LibraryView;
          })[]
        )[0]!.view;
        return Object.fromEntries(
          [
            ...view.contentEl.querySelectorAll<HTMLElement>(
              "[data-query-papers-row]",
            ),
          ].map((row) => [
            row.getAttribute("data-query-papers-row")!,
            row.querySelector<HTMLElement>("[data-query-papers-title]")!
              .parentElement!.lastElementChild!.textContent,
          ]),
        );
      },
      undefined,
    );
    for (const [key, reason] of [
      ["SAKIMA22", "in Zotero"],
      ["AAAAAAAA", "notes edited in Zotero"],
      ["BBBB2222", "added to Zotero"],
    ]) {
      expect(reasons[key!]).toContain(
        uses[key!] === activity.get(key!) ? "in Obsidian" : reason,
      );
    }

    const emptySearch = await obRun(
      run.vaultId,
      async ({ zotlit }) => {
        return (
          await zotlit.services.itemLookup.search("", { limit: 500 })
        ).map((hit) => hit.item.indexedKey);
      },
      undefined,
    );
    expect(emptySearch).toEqual(opened!.rows);

    const narrowRow = await obRun(
      run.vaultId,
      async ({ app }) => {
        const el = (
          app.workspace.getLeavesOfType("zotlit-library") as (WorkspaceLeaf & {
            view: LibraryView;
          })[]
        )[0]!.view.contentEl;
        const width = el.style.width;
        el.style.width = "400px";
        try {
          const toggle = el.querySelector<HTMLElement>(
            "[data-library-tree-toggle]",
          );
          const input = el.querySelector<HTMLElement>(
            "[data-library-search] input",
          );
          const t = toggle!.getBoundingClientRect();
          const i = input!.getBoundingClientRect();
          return {
            toggle: toggle!.checkVisibility(),
            beside: t.top < i.bottom && t.bottom > i.top && t.right <= i.left,
          };
        } finally {
          el.style.width = width;
        }
      },
      undefined,
    );
    expect(narrowRow).toEqual({ toggle: true, beside: true });

    await obRun(
      run.vaultId,
      async ({ zotlit }, { libraryScopeSettingKey, document }) => {
        const { settings, bridge } = zotlit.services;
        bridge.runSync(settings.update({ [libraryScopeSettingKey]: document }));
        await bridge.runPromise(settings.flush);
      },
      {
        libraryScopeSettingKey: LIBRARY_SCOPE_SETTING_KEY,
        document: {
          mode: "selected",
          libraries: [personal].map(({ groupID }) =>
            groupID === null
              ? { type: "personal" as const }
              : { type: "group" as const, groupID },
          ),
        },
      },
    );
    const narrowed = await obRunUntil(
      run.vaultId,
      async ({ app }) => {
        const view = (
          app.workspace.getLeavesOfType("zotlit-library") as (WorkspaceLeaf & {
            view: LibraryView;
          })[]
        )[0]?.view;
        if (!view?.tree) return null;
        await view.query.settled;
        await view.tree.settled;
        const el = view.contentEl;
        const rows = [
          ...el.querySelectorAll<HTMLElement>("[data-query-papers-row]"),
        ];
        const sort = el.querySelector<HTMLElement>(
          '[data-query-toolbar="sort"]',
        );
        return {
          sort: {
            set: sort?.hasAttribute("data-active") ?? false,
            text: sort?.textContent ?? null,
          },
          phase: view.query.state.getState().phase,
          header: ((h: Element | null) =>
            h
              ? ["[data-library-header]", "[data-library-header-count]"]
                  .map((s) => h.querySelector(s)?.textContent ?? "")
                  .filter((t) => t !== "")
                  .join(" | ")
              : null)(el.querySelector("[data-library-heading]")),
          recent: [
            ...el.querySelectorAll<HTMLElement>("[data-library-node]"),
          ].some(
            (n) =>
              n.getAttribute("data-library-node") === '["recent"]' &&
              n.getAttribute("aria-selected") === "true",
          ),
          count:
            el
              .querySelector<HTMLElement>("[data-query-count]")
              ?.getAttribute("data-query-count") ?? null,
          rows: rows.map((n) => n.getAttribute("data-query-papers-row")!),
          lines: rows.map(
            (n) =>
              n.querySelector<HTMLElement>("[data-query-papers-title]")!
                .parentElement!.childElementCount,
          ),
        };
      },
      undefined,
      {
        what: "Library View",
        tries: 120,
        ready: (value) => value !== null && listing(size([personal]))(value),
      },
    );
    expectRecent(narrowed!, [personal], -1);

    await obRun(
      run.vaultId,
      async ({ app, page }) => {
        const { until, pick } = page;
        const el = (
          app.workspace.getLeavesOfType("zotlit-library") as (WorkspaceLeaf & {
            view: LibraryView;
          })[]
        )[0]!.view.contentEl;
        const popover = await page.openToolbarPopover(el, "sort");
        await pick(
          await until("sort direction", () =>
            popover.querySelector<HTMLButtonElement | HTMLSelectElement>(
              "[data-sort-direction]",
            ),
          ),
          "ASC",
          "sort direction",
        );
      },
      undefined,
    );
    const ascending = await obRunUntil(
      run.vaultId,
      async ({ app }) => {
        const view = (
          app.workspace.getLeavesOfType("zotlit-library") as (WorkspaceLeaf & {
            view: LibraryView;
          })[]
        )[0]?.view;
        if (!view?.tree) return null;
        await view.query.settled;
        await view.tree.settled;
        const el = view.contentEl;
        const rows = [
          ...el.querySelectorAll<HTMLElement>("[data-query-papers-row]"),
        ];
        const sort = el.querySelector<HTMLElement>(
          '[data-query-toolbar="sort"]',
        );
        return {
          sort: {
            set: sort?.hasAttribute("data-active") ?? false,
            text: sort?.textContent ?? null,
          },
          phase: view.query.state.getState().phase,
          header: ((h: Element | null) =>
            h
              ? ["[data-library-header]", "[data-library-header-count]"]
                  .map((s) => h.querySelector(s)?.textContent ?? "")
                  .filter((t) => t !== "")
                  .join(" | ")
              : null)(el.querySelector("[data-library-heading]")),
          recent: [
            ...el.querySelectorAll<HTMLElement>("[data-library-node]"),
          ].some(
            (n) =>
              n.getAttribute("data-library-node") === '["recent"]' &&
              n.getAttribute("aria-selected") === "true",
          ),
          count:
            el
              .querySelector<HTMLElement>("[data-query-count]")
              ?.getAttribute("data-query-count") ?? null,
          rows: rows.map((n) => n.getAttribute("data-query-papers-row")!),
          lines: rows.map(
            (n) =>
              n.querySelector<HTMLElement>("[data-query-papers-title]")!
                .parentElement!.childElementCount,
          ),
        };
      },
      undefined,
      {
        what: "Library View",
        tries: 120,
        ready: (value) =>
          value !== null &&
          ((shown) =>
            listing(size([personal]))(shown) &&
            shown.rows[0] !== narrowed!.rows[0])(value),
      },
    );
    expect(ascending!.recent).toBe(true);
    expectRecent(ascending!, [personal], 1);
    await obRun(
      run.vaultId,
      async ({ app, page }, { JSONStringifyResult, myLibrary }) => {
        const { press, until } = page;
        const el = (
          app.workspace.getLeavesOfType("zotlit-library") as (WorkspaceLeaf & {
            view: LibraryView;
          })[]
        )[0]!.view.contentEl;
        const pane = el.querySelector<HTMLElement>("[data-library-tree]");
        if (getComputedStyle(pane!).display === "none") {
          press(
            el.querySelector<HTMLElement>("[data-library-tree-toggle]"),
            "Library Tree button",
          );
          await until(
            "Library Tree",
            () => getComputedStyle(pane!).display !== "none",
          );
        }
        press(
          [...pane!.querySelectorAll<HTMLElement>("[data-library-node]")].find(
            (n) => n.getAttribute("data-library-node")! === JSONStringifyResult,
          ),
          myLibrary,
        );
      },
      {
        JSONStringifyResult: JSON.stringify(["personal"]),
        myLibrary: "My Library",
      },
    );
    await obRunUntil(
      run.vaultId,
      async ({ app }) => {
        const view = (
          app.workspace.getLeavesOfType("zotlit-library") as (WorkspaceLeaf & {
            view: LibraryView;
          })[]
        )[0]?.view;
        if (!view?.tree) return null;
        await view.query.settled;
        await view.tree.settled;
        const el = view.contentEl;
        const rows = [
          ...el.querySelectorAll<HTMLElement>("[data-query-papers-row]"),
        ];
        const sort = el.querySelector<HTMLElement>(
          '[data-query-toolbar="sort"]',
        );
        return {
          sort: {
            set: sort?.hasAttribute("data-active") ?? false,
            text: sort?.textContent ?? null,
          },
          phase: view.query.state.getState().phase,
          header: ((h: Element | null) =>
            h
              ? ["[data-library-header]", "[data-library-header-count]"]
                  .map((s) => h.querySelector(s)?.textContent ?? "")
                  .filter((t) => t !== "")
                  .join(" | ")
              : null)(el.querySelector("[data-library-heading]")),
          recent: [
            ...el.querySelectorAll<HTMLElement>("[data-library-node]"),
          ].some(
            (n) =>
              n.getAttribute("data-library-node") === '["recent"]' &&
              n.getAttribute("aria-selected") === "true",
          ),
          count:
            el
              .querySelector<HTMLElement>("[data-query-count]")
              ?.getAttribute("data-query-count") ?? null,
          rows: rows.map((n) => n.getAttribute("data-query-papers-row")!),
          lines: rows.map(
            (n) =>
              n.querySelector<HTMLElement>("[data-query-papers-title]")!
                .parentElement!.childElementCount,
          ),
        };
      },
      undefined,
      {
        what: "Library View",
        tries: 120,
        ready: (value) =>
          value !== null &&
          ((shown) => !shown.recent && shown.phase === "ready")(value),
      },
    );
    await obRun(
      run.vaultId,
      async ({ app, page }, { JSONStringifyResult, recent }) => {
        const { press, until } = page;
        const el = (
          app.workspace.getLeavesOfType("zotlit-library") as (WorkspaceLeaf & {
            view: LibraryView;
          })[]
        )[0]!.view.contentEl;
        const pane = el.querySelector<HTMLElement>("[data-library-tree]");
        if (getComputedStyle(pane!).display === "none") {
          press(
            el.querySelector<HTMLElement>("[data-library-tree-toggle]"),
            "Library Tree button",
          );
          await until(
            "Library Tree",
            () => getComputedStyle(pane!).display !== "none",
          );
        }
        press(
          [...pane!.querySelectorAll<HTMLElement>("[data-library-node]")].find(
            (n) => n.getAttribute("data-library-node")! === JSONStringifyResult,
          ),
          recent,
        );
      },
      { JSONStringifyResult: JSON.stringify(["recent"]), recent: "Recent" },
    );
    const again = await obRunUntil(
      run.vaultId,
      async ({ app }) => {
        const view = (
          app.workspace.getLeavesOfType("zotlit-library") as (WorkspaceLeaf & {
            view: LibraryView;
          })[]
        )[0]?.view;
        if (!view?.tree) return null;
        await view.query.settled;
        await view.tree.settled;
        const el = view.contentEl;
        const rows = [
          ...el.querySelectorAll<HTMLElement>("[data-query-papers-row]"),
        ];
        const sort = el.querySelector<HTMLElement>(
          '[data-query-toolbar="sort"]',
        );
        return {
          sort: {
            set: sort?.hasAttribute("data-active") ?? false,
            text: sort?.textContent ?? null,
          },
          phase: view.query.state.getState().phase,
          header: ((h: Element | null) =>
            h
              ? ["[data-library-header]", "[data-library-header-count]"]
                  .map((s) => h.querySelector(s)?.textContent ?? "")
                  .filter((t) => t !== "")
                  .join(" | ")
              : null)(el.querySelector("[data-library-heading]")),
          recent: [
            ...el.querySelectorAll<HTMLElement>("[data-library-node]"),
          ].some(
            (n) =>
              n.getAttribute("data-library-node") === '["recent"]' &&
              n.getAttribute("aria-selected") === "true",
          ),
          count:
            el
              .querySelector<HTMLElement>("[data-query-count]")
              ?.getAttribute("data-query-count") ?? null,
          rows: rows.map((n) => n.getAttribute("data-query-papers-row")!),
          lines: rows.map(
            (n) =>
              n.querySelector<HTMLElement>("[data-query-papers-title]")!
                .parentElement!.childElementCount,
          ),
        };
      },
      undefined,
      {
        what: "Library View",
        tries: 120,
        ready: (value) =>
          value !== null &&
          ((shown) => shown.recent && listing(size([personal]))(shown))(value),
      },
    );
    expectRecent(again!, [personal], -1);
    expect(again!.sort).toEqual({ set: false, text: "Sort" });

    await waitForLibraryDocument(
      run.vaultId,
      {
        node: { kind: "recent" },
        sort: [{ property: "lastActivity", direction: "DESC" }],
      },
      "the library.document setting to hold the expected Recent sort before the switch",
    );

    const modified = new Map(
      ITEMS.map((item) => [indexedKey(item), item.dateModified]),
    );

    const sharedKey = COLLECTIONS.find(
      (entry) =>
        entry.libraryID === personal.libraryID && entry.key === "SHAREDCL",
    )!;
    const subtree = (collectionID: number): number[] => [
      collectionID,
      ...COLLECTIONS.filter(
        (entry) => entry.parentCollectionID === collectionID,
      ).flatMap((child) => subtree(child.collectionID)),
    ];
    const inSharedKey = new Set(subtree(sharedKey.collectionID));
    const filed = ITEMS.filter(({ collectionIDs }) =>
      collectionIDs.some((id) => inSharedKey.has(id)),
    );
    const expectFiled = (shown: Shown, direction: 1 | -1) => {
      expect(shown.rows.toSorted()).toEqual(filed.map(indexedKey).toSorted());
      expect(shown.rows.map((key) => modified.get(key))).toEqual(
        filed
          .map(({ dateModified }) => dateModified)
          .toSorted((a, b) => direction * a.localeCompare(b)),
      );
    };
    const sharedKeyNode = JSON.stringify(["personal", sharedKey.name]);
    const sharedKeyPath = {
      kind: "collection",
      library: { type: "personal" },
      path: [sharedKey.name],
    };
    await obRun(
      run.vaultId,
      async ({ app, page }, { sharedkeynode, sharedKey }) => {
        const { press, until } = page;
        const el = (
          app.workspace.getLeavesOfType("zotlit-library") as (WorkspaceLeaf & {
            view: LibraryView;
          })[]
        )[0]!.view.contentEl;
        const pane = el.querySelector<HTMLElement>("[data-library-tree]");
        if (getComputedStyle(pane!).display === "none") {
          press(
            el.querySelector<HTMLElement>("[data-library-tree-toggle]"),
            "Library Tree button",
          );
          await until(
            "Library Tree",
            () => getComputedStyle(pane!).display !== "none",
          );
        }
        press(
          [...pane!.querySelectorAll<HTMLElement>("[data-library-node]")].find(
            (n) => n.getAttribute("data-library-node")! === sharedkeynode,
          ),
          sharedKey,
        );
      },
      { sharedkeynode: sharedKeyNode, sharedKey: "Shared key" },
    );
    const unsorted = await obRunUntil(
      run.vaultId,
      async ({ app }) => {
        const view = (
          app.workspace.getLeavesOfType("zotlit-library") as (WorkspaceLeaf & {
            view: LibraryView;
          })[]
        )[0]?.view;
        if (!view?.tree) return null;
        await view.query.settled;
        await view.tree.settled;
        const el = view.contentEl;
        const rows = [
          ...el.querySelectorAll<HTMLElement>("[data-query-papers-row]"),
        ];
        const sort = el.querySelector<HTMLElement>(
          '[data-query-toolbar="sort"]',
        );
        return {
          sort: {
            set: sort?.hasAttribute("data-active") ?? false,
            text: sort?.textContent ?? null,
          },
          phase: view.query.state.getState().phase,
          header: ((h: Element | null) =>
            h
              ? ["[data-library-header]", "[data-library-header-count]"]
                  .map((s) => h.querySelector(s)?.textContent ?? "")
                  .filter((t) => t !== "")
                  .join(" | ")
              : null)(el.querySelector("[data-library-heading]")),
          recent: [
            ...el.querySelectorAll<HTMLElement>("[data-library-node]"),
          ].some(
            (n) =>
              n.getAttribute("data-library-node") === '["recent"]' &&
              n.getAttribute("aria-selected") === "true",
          ),
          count:
            el
              .querySelector<HTMLElement>("[data-query-count]")
              ?.getAttribute("data-query-count") ?? null,
          rows: rows.map((n) => n.getAttribute("data-query-papers-row")!),
          lines: rows.map(
            (n) =>
              n.querySelector<HTMLElement>("[data-query-papers-title]")!
                .parentElement!.childElementCount,
          ),
        };
      },
      undefined,
      {
        what: "Library View",
        tries: 120,
        ready: (value) =>
          value !== null &&
          ((shown) => !shown.recent && listing(filed.length)(shown))(value),
      },
    );
    expect(unsorted!.sort).toEqual({ set: false, text: "Sort" });
    expectFiled(unsorted!, -1);
    await waitForLibraryDocument(
      run.vaultId,
      { node: sharedKeyPath, sort: [] },
      "the library.document setting after switching to a Collection",
    );

    await obRun(
      run.vaultId,
      async ({ app, page }, { JSONStringifyResult, recent }) => {
        const { press, until } = page;
        const el = (
          app.workspace.getLeavesOfType("zotlit-library") as (WorkspaceLeaf & {
            view: LibraryView;
          })[]
        )[0]!.view.contentEl;
        const pane = el.querySelector<HTMLElement>("[data-library-tree]");
        if (getComputedStyle(pane!).display === "none") {
          press(
            el.querySelector<HTMLElement>("[data-library-tree-toggle]"),
            "Library Tree button",
          );
          await until(
            "Library Tree",
            () => getComputedStyle(pane!).display !== "none",
          );
        }
        press(
          [...pane!.querySelectorAll<HTMLElement>("[data-library-node]")].find(
            (n) => n.getAttribute("data-library-node")! === JSONStringifyResult,
          ),
          recent,
        );
      },
      { JSONStringifyResult: JSON.stringify(["recent"]), recent: "Recent" },
    );
    await obRunUntil(
      run.vaultId,
      async ({ app }) => {
        const view = (
          app.workspace.getLeavesOfType("zotlit-library") as (WorkspaceLeaf & {
            view: LibraryView;
          })[]
        )[0]?.view;
        if (!view?.tree) return null;
        await view.query.settled;
        await view.tree.settled;
        const el = view.contentEl;
        const rows = [
          ...el.querySelectorAll<HTMLElement>("[data-query-papers-row]"),
        ];
        const sort = el.querySelector<HTMLElement>(
          '[data-query-toolbar="sort"]',
        );
        return {
          sort: {
            set: sort?.hasAttribute("data-active") ?? false,
            text: sort?.textContent ?? null,
          },
          phase: view.query.state.getState().phase,
          header: ((h: Element | null) =>
            h
              ? ["[data-library-header]", "[data-library-header-count]"]
                  .map((s) => h.querySelector(s)?.textContent ?? "")
                  .filter((t) => t !== "")
                  .join(" | ")
              : null)(el.querySelector("[data-library-heading]")),
          recent: [
            ...el.querySelectorAll<HTMLElement>("[data-library-node]"),
          ].some(
            (n) =>
              n.getAttribute("data-library-node") === '["recent"]' &&
              n.getAttribute("aria-selected") === "true",
          ),
          count:
            el
              .querySelector<HTMLElement>("[data-query-count]")
              ?.getAttribute("data-query-count") ?? null,
          rows: rows.map((n) => n.getAttribute("data-query-papers-row")!),
          lines: rows.map(
            (n) =>
              n.querySelector<HTMLElement>("[data-query-papers-title]")!
                .parentElement!.childElementCount,
          ),
        };
      },
      undefined,
      {
        what: "Library View",
        tries: 120,
        ready: (value) =>
          value !== null &&
          ((shown) => shown.recent && listing(size([personal]))(shown))(value),
      },
    );
    await obRun(
      run.vaultId,
      async ({ app, page }) => {
        const { until, pick } = page;
        const el = (
          app.workspace.getLeavesOfType("zotlit-library") as (WorkspaceLeaf & {
            view: LibraryView;
          })[]
        )[0]!.view.contentEl;
        const popover = await page.openToolbarPopover(el, "sort");
        await pick(
          await until("sort direction", () =>
            popover.querySelector<HTMLButtonElement | HTMLSelectElement>(
              "[data-sort-direction]",
            ),
          ),
          "ASC",
          "sort direction",
        );
      },
      undefined,
    );
    const resorted = await obRunUntil(
      run.vaultId,
      async ({ app }) => {
        const view = (
          app.workspace.getLeavesOfType("zotlit-library") as (WorkspaceLeaf & {
            view: LibraryView;
          })[]
        )[0]?.view;
        if (!view?.tree) return null;
        await view.query.settled;
        await view.tree.settled;
        const el = view.contentEl;
        const rows = [
          ...el.querySelectorAll<HTMLElement>("[data-query-papers-row]"),
        ];
        const sort = el.querySelector<HTMLElement>(
          '[data-query-toolbar="sort"]',
        );
        return {
          sort: {
            set: sort?.hasAttribute("data-active") ?? false,
            text: sort?.textContent ?? null,
          },
          phase: view.query.state.getState().phase,
          header: ((h: Element | null) =>
            h
              ? ["[data-library-header]", "[data-library-header-count]"]
                  .map((s) => h.querySelector(s)?.textContent ?? "")
                  .filter((t) => t !== "")
                  .join(" | ")
              : null)(el.querySelector("[data-library-heading]")),
          recent: [
            ...el.querySelectorAll<HTMLElement>("[data-library-node]"),
          ].some(
            (n) =>
              n.getAttribute("data-library-node") === '["recent"]' &&
              n.getAttribute("aria-selected") === "true",
          ),
          count:
            el
              .querySelector<HTMLElement>("[data-query-count]")
              ?.getAttribute("data-query-count") ?? null,
          rows: rows.map((n) => n.getAttribute("data-query-papers-row")!),
          lines: rows.map(
            (n) =>
              n.querySelector<HTMLElement>("[data-query-papers-title]")!
                .parentElement!.childElementCount,
          ),
        };
      },
      undefined,
      {
        what: "Library View",
        tries: 120,
        ready: (value) =>
          value !== null &&
          ((shown) =>
            shown.recent && shown.sort.set && listing(size([personal]))(shown))(
            value,
          ),
      },
    );
    expectRecent(resorted!, [personal], 1);
    await obRun(
      run.vaultId,
      async ({ app, page }, { sharedkeynode, sharedKey }) => {
        const { press, until } = page;
        const el = (
          app.workspace.getLeavesOfType("zotlit-library") as (WorkspaceLeaf & {
            view: LibraryView;
          })[]
        )[0]!.view.contentEl;
        const pane = el.querySelector<HTMLElement>("[data-library-tree]");
        if (getComputedStyle(pane!).display === "none") {
          press(
            el.querySelector<HTMLElement>("[data-library-tree-toggle]"),
            "Library Tree button",
          );
          await until(
            "Library Tree",
            () => getComputedStyle(pane!).display !== "none",
          );
        }
        press(
          [...pane!.querySelectorAll<HTMLElement>("[data-library-node]")].find(
            (n) => n.getAttribute("data-library-node")! === sharedkeynode,
          ),
          sharedKey,
        );
      },
      { sharedkeynode: sharedKeyNode, sharedKey: "Shared key" },
    );
    const kept = await obRunUntil(
      run.vaultId,
      async ({ app }) => {
        const view = (
          app.workspace.getLeavesOfType("zotlit-library") as (WorkspaceLeaf & {
            view: LibraryView;
          })[]
        )[0]?.view;
        if (!view?.tree) return null;
        await view.query.settled;
        await view.tree.settled;
        const el = view.contentEl;
        const rows = [
          ...el.querySelectorAll<HTMLElement>("[data-query-papers-row]"),
        ];
        const sort = el.querySelector<HTMLElement>(
          '[data-query-toolbar="sort"]',
        );
        return {
          sort: {
            set: sort?.hasAttribute("data-active") ?? false,
            text: sort?.textContent ?? null,
          },
          phase: view.query.state.getState().phase,
          header: ((h: Element | null) =>
            h
              ? ["[data-library-header]", "[data-library-header-count]"]
                  .map((s) => h.querySelector(s)?.textContent ?? "")
                  .filter((t) => t !== "")
                  .join(" | ")
              : null)(el.querySelector("[data-library-heading]")),
          recent: [
            ...el.querySelectorAll<HTMLElement>("[data-library-node]"),
          ].some(
            (n) =>
              n.getAttribute("data-library-node") === '["recent"]' &&
              n.getAttribute("aria-selected") === "true",
          ),
          count:
            el
              .querySelector<HTMLElement>("[data-query-count]")
              ?.getAttribute("data-query-count") ?? null,
          rows: rows.map((n) => n.getAttribute("data-query-papers-row")!),
          lines: rows.map(
            (n) =>
              n.querySelector<HTMLElement>("[data-query-papers-title]")!
                .parentElement!.childElementCount,
          ),
        };
      },
      undefined,
      {
        what: "Library View",
        tries: 120,
        ready: (value) =>
          value !== null &&
          ((shown) => !shown.recent && listing(filed.length)(shown))(value),
      },
    );
    expect(kept!.sort).toEqual({ set: true, text: "Sort1" });
    expect(kept!.rows.map((key) => activity.get(key))).toEqual(
      filed
        .map((item) => activity.get(indexedKey(item))!)
        .toSorted((a, b) => a - b),
    );
    await waitForLibraryDocument(
      run.vaultId,
      {
        node: sharedKeyPath,
        sort: [{ property: "lastActivity", direction: "ASC" }],
      },
      "the library.document setting after reselecting Recent to restore its sort",
    );
  });

  it("records PDF reads from every open route and page changes, preserves restored reads, and excludes standalone Attachments", async () => {
    await verifyPdfReads(run.vaultId, e2eFixture.databasePath, reloadWindow);
  }, 180000);

  it("ranks Literature Note opens from every route and tab returns in Recent and empty search, keeps Uses through reloads, and excludes browsing and Companion updates", async () => {
    await verifyRecentUses(run.vaultId, e2eVaultPath, reloadWindow);
  }, 180000);

  it("picks a sort property in the Library View's Sort popover from the property Select's options, and the row keeps one property Select", async () => {
    const snapshot = await obRun(
      run.vaultId,
      async ({ app, zotlit }) => {
        return {
          layout: JSON.stringify(app.workspace.getLayout()),
          document: (zotlit.services.bridge.runSync(
            zotlit.services.settings.current,
          )["library.document"] ?? null) as StoredLibraryViewDocument | null,
        };
      },
      undefined,
    );
    await using cleanup = new AsyncDisposableStack();
    cleanup.defer(async () => {
      await obRun(
        run.vaultId,
        async ({ app, zotlit }, { snapshot: saved }) => {
          const { settings, bridge } = zotlit.services;
          bridge.runSync(
            settings.update({ "library.document": saved.document }),
          );
          await bridge.runPromise(settings.flush);
          await app.workspace.changeLayout(JSON.parse(saved.layout));
        },
        { snapshot: snapshot },
      );
    });
    await obRun(
      run.vaultId,
      async ({ app, zotlit }) => {
        (
          app.workspace.getLeavesOfType("zotlit-library") as (WorkspaceLeaf & {
            view: LibraryView;
          })[]
        ).forEach((leaf) => leaf.detach());
        const { settings, bridge } = zotlit.services;
        bridge.runSync(settings.update({ "library.document": null }));
        await bridge.runPromise(settings.flush);
        app.commands.executeCommandById("zotlit:open-library-view");
      },
      undefined,
    );
    const picked = await obRun(
      run.vaultId,
      async ({ app, page }) => {
        const { until, pick } = page;
        const leaf = (
          app.workspace.getLeavesOfType("zotlit-library") as (WorkspaceLeaf & {
            view: LibraryView;
          })[]
        )[0];
        await app.workspace.revealLeaf(leaf!);
        const el = leaf!.view.contentEl;
        await until(
          "rows",
          () =>
            el.querySelectorAll<HTMLElement>("[data-query-papers-row]").length >
            0,
          20000,
        );
        const popover = await page.openToolbarPopover(el, "sort");
        await pick(
          await until("sort property", () =>
            popover.querySelector<HTMLButtonElement | HTMLSelectElement>(
              "[data-sort-property]",
            ),
          ),
          "title",
          "sort property",
        );
        const triggers = popover.querySelectorAll<HTMLElement>(
          "[data-sort-property]",
        ).length;
        await page.closeToolbarPopover(el, "sort");
        return { triggers };
      },
      undefined,
    );
    expect(picked).toEqual({ triggers: 1 });
    await obRunUntil(
      run.vaultId,
      async ({ zotlit }) => {
        return JSON.stringify(
          zotlit.services.bridge.runSync(zotlit.services.settings.current)[
            "library.document"
          ]?.sort,
        );
      },
      undefined,
      {
        ready: (value) =>
          value === JSON.stringify([{ property: "title", direction: "DESC" }]),
        what: "the saved library.document sort to be title descending",
      },
    );
  });

  it("filters the Library View from the Library Tree, with counts that match the seed and follow a database change", async () => {
    const snapshot = await obRun(
      run.vaultId,
      async ({ app, zotlit }, { libraryScopeSettingKey }) => {
        return {
          layout: JSON.stringify(app.workspace.getLayout()),
          document: (zotlit.services.bridge.runSync(
            zotlit.services.settings.current,
          )["library.document"] ?? null) as StoredLibraryViewDocument | null,
          scope: zotlit.services.bridge.runSync(
            zotlit.services.settings.current,
          )[libraryScopeSettingKey],
        };
      },
      { libraryScopeSettingKey: LIBRARY_SCOPE_SETTING_KEY },
    );
    await using cleanup = new AsyncDisposableStack();
    cleanup.defer(async () => {
      await obRun(
        run.vaultId,
        async (
          { app, zotlit },
          { snapshot: saved, libraryScopeSettingKey },
        ) => {
          const { settings, bridge } = zotlit.services;
          bridge.runSync(
            settings.update({
              "library.document": saved.document,
              [libraryScopeSettingKey]: saved.scope,
            }),
          );
          await bridge.runPromise(settings.flush);
          await app.workspace.changeLayout(JSON.parse(saved.layout));
        },
        {
          snapshot: snapshot,
          libraryScopeSettingKey: LIBRARY_SCOPE_SETTING_KEY,
        },
      );
    });
    await obRun(
      run.vaultId,
      async (
        { app, zotlit },
        { myLibraryDocument, libraryScopeSettingKey },
      ) => {
        (
          app.workspace.getLeavesOfType("zotlit-library") as (WorkspaceLeaf & {
            view: LibraryView;
          })[]
        ).forEach((leaf) => leaf.detach());
        const { settings, bridge } = zotlit.services;
        bridge.runSync(
          settings.update({
            "library.document": myLibraryDocument,
            [libraryScopeSettingKey]: {
              mode: "selected",
              libraries: [{ type: "personal" }],
            },
          }),
        );
        await bridge.runPromise(settings.flush);
      },
      {
        myLibraryDocument: MY_LIBRARY_DOCUMENT,
        libraryScopeSettingKey: LIBRARY_SCOPE_SETTING_KEY,
      },
    );

    const library = (type: "user" | number) =>
      LIBRARIES.find((entry) =>
        type === "user" ? entry.type === "user" : entry.groupID === type,
      )!;
    const personal = library("user");
    const shared = library(4200309);
    const indexedKey = (item: FixtureItem) => {
      const { groupID } = LIBRARIES.find(
        (entry) => entry.libraryID === item.libraryID,
      )!;
      return groupID === null ? item.key : `${item.key}g${groupID}`;
    };
    const subtree = (collectionID: number): number[] => [
      collectionID,
      ...COLLECTIONS.filter(
        (entry) => entry.parentCollectionID === collectionID,
      ).flatMap((child) => subtree(child.collectionID)),
    ];
    const collection = (libraryID: number, key: string) =>
      COLLECTIONS.find(
        (entry) => entry.libraryID === libraryID && entry.key === key,
      )!;
    const filed = (collectionID: number) => {
      const ids = new Set(subtree(collectionID));
      return ITEMS.filter(({ collectionIDs }) =>
        collectionIDs.some((id) => ids.has(id)),
      );
    };
    const inLibrary = (libraryID: number) =>
      ITEMS.filter((item) => item.libraryID === libraryID);
    const parent = collection(personal.libraryID, "PERSNAL2");
    const child = collection(personal.libraryID, "PERSCHLD");
    const sharedKey = collection(personal.libraryID, "SHAREDCL");
    const nodeKey = (selector: string, ...path: string[]) =>
      JSON.stringify([selector, ...path]);
    const parentKey = nodeKey("personal", parent.name);
    const childKey = nodeKey("personal", parent.name, child.name);
    const sharedNode = nodeKey(`group:${shared.groupID}`);

    interface Shown {
      phase: string;
      header: string | null;
      all: string | null;
      tree: {
        key: string;
        level: number;
        label: string;
        count: string | null;
        selected: boolean;
      }[];
      count: string | null;
      rows: string[];
    }

    const listing = (key: string) => (shown: Shown) =>
      shown.phase === "ready" &&
      shown.tree.some((node) => node.key === key && node.selected) &&
      shown.count !== null &&
      shown.rows.length === Number(shown.count);
    const node = (shown: Shown, key: string) =>
      shown.tree.find((entry) => entry.key === key);

    const press = (key: string, part: string, what: string) => {
      return obRun(
        run.vaultId,
        async ({ app, page }, { key, part, condition, what }) => {
          const { press, until } = page;
          const el = (
            app.workspace.getLeavesOfType(
              "zotlit-library",
            ) as (WorkspaceLeaf & { view: LibraryView })[]
          )[0]!.view.contentEl;
          const pane = el.querySelector<HTMLElement>("[data-library-tree]");
          if (getComputedStyle(pane!).display === "none") {
            press(
              el.querySelector<HTMLElement>("[data-library-tree-toggle]"),
              "Library Tree button",
            );
            await until(
              "Library Tree",
              () => getComputedStyle(pane!).display !== "none",
            );
          }
          press(
            condition
              ? [
                  ...pane!.querySelectorAll<HTMLElement>("[data-library-node]"),
                ].find((n) => n.getAttribute("data-library-node")! === key)
              : [...pane!.querySelectorAll<HTMLElement>("[data-library-node]")]
                  .find((n) => n.getAttribute("data-library-node")! === key)!
                  .querySelector<HTMLElement>(part),
            what,
          );
          return String(true);
        },
        { key: key, part: part, condition: part === "", what: what },
      );
    };

    await obRun(
      run.vaultId,
      async ({ app }) => {
        app.commands.executeCommandById("zotlit:open-library-view");
      },
      undefined,
    );
    const opened = await obRunUntil(
      run.vaultId,
      async ({ app }) => {
        const view = (
          app.workspace.getLeavesOfType("zotlit-library") as (WorkspaceLeaf & {
            view: LibraryView;
          })[]
        )[0]?.view;
        if (!view?.tree) return null;
        await view.query.settled;
        await view.tree.settled;
        const el = view.contentEl;
        return {
          phase: view.query.state.getState().phase,
          header: ((h: Element | null) =>
            h
              ? ["[data-library-header]", "[data-library-header-count]"]
                  .map((s) => h.querySelector(s)?.textContent ?? "")
                  .filter((t) => t !== "")
                  .join(" | ")
              : null)(el.querySelector("[data-library-heading]")),
          all:
            el
              .querySelector<HTMLElement>("[data-library-all]")
              ?.getAttribute("data-library-all") ?? null,
          tree: [
            ...el.querySelectorAll<HTMLElement>("[data-library-node]"),
          ].map((n) => ({
            key: n.getAttribute("data-library-node")!,
            level: Number(n.getAttribute("aria-level")),
            label: n.querySelector<HTMLElement>("[data-library-label]")!
              .textContent,
            count:
              n.querySelector<HTMLElement>("[data-library-count]")
                ?.textContent ?? null,
            selected: n.getAttribute("aria-selected") === "true",
          })),
          count:
            el
              .querySelector<HTMLElement>("[data-query-count]")
              ?.getAttribute("data-query-count") ?? null,
          rows: [
            ...el.querySelectorAll<HTMLElement>(
              'tr[data-query-table-row="item"], [data-query-papers-row]',
            ),
          ].map(
            (n) =>
              n.getAttribute("data-query-key")! ??
              n.getAttribute("data-query-papers-row")!,
          ),
        };
      },
      undefined,
      {
        what: "Library View",
        tries: 120,
        ready: (value) =>
          value !== null &&
          ((shown) =>
            listing(nodeKey("personal"))(shown) &&
            node(shown, parentKey)?.count != null)(value),
      },
    );
    expect(
      opened!.tree.map(({ key, level, count }) => ({ key, level, count })),
    ).toEqual([
      { key: JSON.stringify(["recent"]), level: 1, count: null },
      {
        key: nodeKey("personal"),
        level: 1,
        count: String(inLibrary(personal.libraryID).length),
      },
      ...[parent, sharedKey]
        .toSorted((a, b) => a.name.localeCompare(b.name))
        .map((entry) => ({
          key: nodeKey("personal", entry.name),
          level: 2,
          count: String(filed(entry.collectionID).length),
        })),
    ]);
    expect(opened!.header).toBe(
      suite.libraryHeader(
        run.m.settings_library_scope_personal(),
        inLibrary(personal.libraryID),
      ),
    );
    await press(parentKey, "[data-library-expand]", "Collection disclosure");
    expect(
      node(
        (await obRunUntil(
          run.vaultId,
          async ({ app }) => {
            const view = (
              app.workspace.getLeavesOfType(
                "zotlit-library",
              ) as (WorkspaceLeaf & { view: LibraryView })[]
            )[0]?.view;
            if (!view?.tree) return null;
            await view.query.settled;
            await view.tree.settled;
            const el = view.contentEl;
            return {
              phase: view.query.state.getState().phase,
              header: ((h: Element | null) =>
                h
                  ? ["[data-library-header]", "[data-library-header-count]"]
                      .map((s) => h.querySelector(s)?.textContent ?? "")
                      .filter((t) => t !== "")
                      .join(" | ")
                  : null)(el.querySelector("[data-library-heading]")),
              all:
                el
                  .querySelector<HTMLElement>("[data-library-all]")
                  ?.getAttribute("data-library-all") ?? null,
              tree: [
                ...el.querySelectorAll<HTMLElement>("[data-library-node]"),
              ].map((n) => ({
                key: n.getAttribute("data-library-node")!,
                level: Number(n.getAttribute("aria-level")),
                label: n.querySelector<HTMLElement>("[data-library-label]")!
                  .textContent,
                count:
                  n.querySelector<HTMLElement>("[data-library-count]")
                    ?.textContent ?? null,
                selected: n.getAttribute("aria-selected") === "true",
              })),
              count:
                el
                  .querySelector<HTMLElement>("[data-query-count]")
                  ?.getAttribute("data-query-count") ?? null,
              rows: [
                ...el.querySelectorAll<HTMLElement>(
                  'tr[data-query-table-row="item"], [data-query-papers-row]',
                ),
              ].map(
                (n) =>
                  n.getAttribute("data-query-key")! ??
                  n.getAttribute("data-query-papers-row")!,
              ),
            };
          },
          undefined,
          {
            what: "Library View",
            tries: 120,
            ready: (value) =>
              value !== null &&
              ((shown) => node(shown, childKey) !== undefined)(value),
          },
        ))!,
        childKey,
      ),
    ).toMatchObject({
      level: 3,
      count: String(filed(child.collectionID).length),
    });

    expect(opened!.all).toBe("off");
    await obRun(
      run.vaultId,
      async ({ app, page }, { allLibraries }) => {
        const { press, until } = page;
        const el = (
          app.workspace.getLeavesOfType("zotlit-library") as (WorkspaceLeaf & {
            view: LibraryView;
          })[]
        )[0]!.view.contentEl;
        const pane = el.querySelector<HTMLElement>("[data-library-tree]");
        if (getComputedStyle(pane!).display === "none") {
          press(
            el.querySelector<HTMLElement>("[data-library-tree-toggle]"),
            "Library Tree button",
          );
          await until(
            "Library Tree",
            () => getComputedStyle(pane!).display !== "none",
          );
        }
        press(
          pane!.querySelector<HTMLElement>("[data-library-all]"),
          allLibraries,
        );
      },
      { allLibraries: "All libraries" },
    );
    const widened = await obRunUntil(
      run.vaultId,
      async ({ app }) => {
        const view = (
          app.workspace.getLeavesOfType("zotlit-library") as (WorkspaceLeaf & {
            view: LibraryView;
          })[]
        )[0]?.view;
        if (!view?.tree) return null;
        await view.query.settled;
        await view.tree.settled;
        const el = view.contentEl;
        return {
          phase: view.query.state.getState().phase,
          header: ((h: Element | null) =>
            h
              ? ["[data-library-header]", "[data-library-header-count]"]
                  .map((s) => h.querySelector(s)?.textContent ?? "")
                  .filter((t) => t !== "")
                  .join(" | ")
              : null)(el.querySelector("[data-library-heading]")),
          all:
            el
              .querySelector<HTMLElement>("[data-library-all]")
              ?.getAttribute("data-library-all") ?? null,
          tree: [
            ...el.querySelectorAll<HTMLElement>("[data-library-node]"),
          ].map((n) => ({
            key: n.getAttribute("data-library-node")!,
            level: Number(n.getAttribute("aria-level")),
            label: n.querySelector<HTMLElement>("[data-library-label]")!
              .textContent,
            count:
              n.querySelector<HTMLElement>("[data-library-count]")
                ?.textContent ?? null,
            selected: n.getAttribute("aria-selected") === "true",
          })),
          count:
            el
              .querySelector<HTMLElement>("[data-query-count]")
              ?.getAttribute("data-query-count") ?? null,
          rows: [
            ...el.querySelectorAll<HTMLElement>(
              'tr[data-query-table-row="item"], [data-query-papers-row]',
            ),
          ].map(
            (n) =>
              n.getAttribute("data-query-key")! ??
              n.getAttribute("data-query-papers-row")!,
          ),
        };
      },
      undefined,
      {
        what: "Library View",
        tries: 120,
        ready: (value) =>
          value !== null &&
          ((shown) =>
            shown.all === "on" &&
            LIBRARIES.every(
              ({ groupID }) =>
                groupID === null ||
                node(shown, nodeKey(`group:${groupID}`))?.count != null,
            ))(value),
      },
    );
    for (const entry of LIBRARIES.filter(({ groupID }) => groupID !== null))
      expect(node(widened!, nodeKey(`group:${entry.groupID}`))).toMatchObject({
        label: entry.name,
        count: String(inLibrary(entry.libraryID).length),
      });
    await press(sharedNode, "", "group library");
    const group = await obRunUntil(
      run.vaultId,
      async ({ app }) => {
        const view = (
          app.workspace.getLeavesOfType("zotlit-library") as (WorkspaceLeaf & {
            view: LibraryView;
          })[]
        )[0]?.view;
        if (!view?.tree) return null;
        await view.query.settled;
        await view.tree.settled;
        const el = view.contentEl;
        return {
          phase: view.query.state.getState().phase,
          header: ((h: Element | null) =>
            h
              ? ["[data-library-header]", "[data-library-header-count]"]
                  .map((s) => h.querySelector(s)?.textContent ?? "")
                  .filter((t) => t !== "")
                  .join(" | ")
              : null)(el.querySelector("[data-library-heading]")),
          all:
            el
              .querySelector<HTMLElement>("[data-library-all]")
              ?.getAttribute("data-library-all") ?? null,
          tree: [
            ...el.querySelectorAll<HTMLElement>("[data-library-node]"),
          ].map((n) => ({
            key: n.getAttribute("data-library-node")!,
            level: Number(n.getAttribute("aria-level")),
            label: n.querySelector<HTMLElement>("[data-library-label]")!
              .textContent,
            count:
              n.querySelector<HTMLElement>("[data-library-count]")
                ?.textContent ?? null,
            selected: n.getAttribute("aria-selected") === "true",
          })),
          count:
            el
              .querySelector<HTMLElement>("[data-query-count]")
              ?.getAttribute("data-query-count") ?? null,
          rows: [
            ...el.querySelectorAll<HTMLElement>(
              'tr[data-query-table-row="item"], [data-query-papers-row]',
            ),
          ].map(
            (n) =>
              n.getAttribute("data-query-key")! ??
              n.getAttribute("data-query-papers-row")!,
          ),
        };
      },
      undefined,
      {
        what: "Library View",
        tries: 120,
        ready: (value) => value !== null && listing(sharedNode)(value),
      },
    );
    expect(group!.rows.toSorted()).toEqual(
      inLibrary(shared.libraryID).map(indexedKey).toSorted(),
    );

    await press(parentKey, "", "Collection");
    const expected = filed(parent.collectionID).map(indexedKey).toSorted();
    const chosen = await obRunUntil(
      run.vaultId,
      async ({ app }) => {
        const view = (
          app.workspace.getLeavesOfType("zotlit-library") as (WorkspaceLeaf & {
            view: LibraryView;
          })[]
        )[0]?.view;
        if (!view?.tree) return null;
        await view.query.settled;
        await view.tree.settled;
        const el = view.contentEl;
        return {
          phase: view.query.state.getState().phase,
          header: ((h: Element | null) =>
            h
              ? ["[data-library-header]", "[data-library-header-count]"]
                  .map((s) => h.querySelector(s)?.textContent ?? "")
                  .filter((t) => t !== "")
                  .join(" | ")
              : null)(el.querySelector("[data-library-heading]")),
          all:
            el
              .querySelector<HTMLElement>("[data-library-all]")
              ?.getAttribute("data-library-all") ?? null,
          tree: [
            ...el.querySelectorAll<HTMLElement>("[data-library-node]"),
          ].map((n) => ({
            key: n.getAttribute("data-library-node")!,
            level: Number(n.getAttribute("aria-level")),
            label: n.querySelector<HTMLElement>("[data-library-label]")!
              .textContent,
            count:
              n.querySelector<HTMLElement>("[data-library-count]")
                ?.textContent ?? null,
            selected: n.getAttribute("aria-selected") === "true",
          })),
          count:
            el
              .querySelector<HTMLElement>("[data-query-count]")
              ?.getAttribute("data-query-count") ?? null,
          rows: [
            ...el.querySelectorAll<HTMLElement>(
              'tr[data-query-table-row="item"], [data-query-papers-row]',
            ),
          ].map(
            (n) =>
              n.getAttribute("data-query-key")! ??
              n.getAttribute("data-query-papers-row")!,
          ),
        };
      },
      undefined,
      {
        what: "Library View",
        tries: 120,
        ready: (value) => value !== null && listing(parentKey)(value),
      },
    );
    expect(chosen!.rows.toSorted()).toEqual(expected);
    expect(chosen!.header).toBe(
      suite.libraryHeader(parent.name, filed(parent.collectionID)),
    );

    await obRunUntil(
      run.vaultId,
      async ({ app }) => {
        return await app.plugins
          .disablePlugin("zotlit")
          .then(function () {
            return app.plugins.enablePlugin("zotlit");
          })
          .then(function () {
            return true;
          });
      },
      undefined,
      {
        tries: 20,
        what: "the zotlit plugin reload to finish before the Collection filter is checked",
      },
    );
    const reloaded = await obRunUntil(
      run.vaultId,
      async ({ app }) => {
        const view = (
          app.workspace.getLeavesOfType("zotlit-library") as (WorkspaceLeaf & {
            view: LibraryView;
          })[]
        )[0]?.view;
        if (!view?.tree) return null;
        await view.query.settled;
        await view.tree.settled;
        const el = view.contentEl;
        return {
          phase: view.query.state.getState().phase,
          header: ((h: Element | null) =>
            h
              ? ["[data-library-header]", "[data-library-header-count]"]
                  .map((s) => h.querySelector(s)?.textContent ?? "")
                  .filter((t) => t !== "")
                  .join(" | ")
              : null)(el.querySelector("[data-library-heading]")),
          all:
            el
              .querySelector<HTMLElement>("[data-library-all]")
              ?.getAttribute("data-library-all") ?? null,
          tree: [
            ...el.querySelectorAll<HTMLElement>("[data-library-node]"),
          ].map((n) => ({
            key: n.getAttribute("data-library-node")!,
            level: Number(n.getAttribute("aria-level")),
            label: n.querySelector<HTMLElement>("[data-library-label]")!
              .textContent,
            count:
              n.querySelector<HTMLElement>("[data-library-count]")
                ?.textContent ?? null,
            selected: n.getAttribute("aria-selected") === "true",
          })),
          count:
            el
              .querySelector<HTMLElement>("[data-query-count]")
              ?.getAttribute("data-query-count") ?? null,
          rows: [
            ...el.querySelectorAll<HTMLElement>(
              'tr[data-query-table-row="item"], [data-query-papers-row]',
            ),
          ].map(
            (n) =>
              n.getAttribute("data-query-key")! ??
              n.getAttribute("data-query-papers-row")!,
          ),
        };
      },
      undefined,
      {
        what: "Library View",
        tries: 120,
        ready: (value) => value !== null && listing(parentKey)(value),
      },
    );
    expect(reloaded!.rows.toSorted()).toEqual(expected);
    expect(reloaded!.header).toBe(chosen!.header);

    const added = inLibrary(personal.libraryID).find(
      ({ collectionIDs }) =>
        !collectionIDs.some((id) => subtree(parent.collectionID).includes(id)),
    )!;
    const file = (sql: string) => {
      using database = new DatabaseSync(e2eFixture.databasePath);
      database.prepare(sql).run(child.collectionID, added.itemID);
    };
    file(
      "insert into collectionItems (collectionID, itemID, orderIndex) values (?, ?, 0)",
    );
    cleanup.defer(async () => {
      file("delete from collectionItems where collectionID = ? and itemID = ?");
      await startDatabaseRefresh(run.vaultId);
    });
    await startDatabaseRefresh(run.vaultId);
    const changed = await obRunUntil(
      run.vaultId,
      async ({ app }) => {
        const view = (
          app.workspace.getLeavesOfType("zotlit-library") as (WorkspaceLeaf & {
            view: LibraryView;
          })[]
        )[0]?.view;
        if (!view?.tree) return null;
        await view.query.settled;
        await view.tree.settled;
        const el = view.contentEl;
        return {
          phase: view.query.state.getState().phase,
          header: ((h: Element | null) =>
            h
              ? ["[data-library-header]", "[data-library-header-count]"]
                  .map((s) => h.querySelector(s)?.textContent ?? "")
                  .filter((t) => t !== "")
                  .join(" | ")
              : null)(el.querySelector("[data-library-heading]")),
          all:
            el
              .querySelector<HTMLElement>("[data-library-all]")
              ?.getAttribute("data-library-all") ?? null,
          tree: [
            ...el.querySelectorAll<HTMLElement>("[data-library-node]"),
          ].map((n) => ({
            key: n.getAttribute("data-library-node")!,
            level: Number(n.getAttribute("aria-level")),
            label: n.querySelector<HTMLElement>("[data-library-label]")!
              .textContent,
            count:
              n.querySelector<HTMLElement>("[data-library-count]")
                ?.textContent ?? null,
            selected: n.getAttribute("aria-selected") === "true",
          })),
          count:
            el
              .querySelector<HTMLElement>("[data-query-count]")
              ?.getAttribute("data-query-count") ?? null,
          rows: [
            ...el.querySelectorAll<HTMLElement>(
              'tr[data-query-table-row="item"], [data-query-papers-row]',
            ),
          ].map(
            (n) =>
              n.getAttribute("data-query-key")! ??
              n.getAttribute("data-query-papers-row")!,
          ),
        };
      },
      undefined,
      {
        what: "Library View",
        tries: 120,
        ready: (value) =>
          value !== null &&
          ((shown) =>
            listing(parentKey)(shown) &&
            node(shown, parentKey)?.count === String(expected.length + 1))(
            value,
          ),
      },
    );
    expect(changed!.rows.toSorted()).toEqual(
      [...expected, indexedKey(added)].toSorted(),
    );
    expect(changed!.header).toBe(
      suite.libraryHeader(parent.name, [...filed(parent.collectionID), added]),
    );
  });

  async function reloadWindow(): Promise<void> {
    await obRun(
      run.vaultId,
      async ({ app, zotlit, page }) => {
        page.scratch.libraryBeforeReload = true;
        await zotlit.services.bridge.runPromise(zotlit.services.settings.flush);
        void app.workspace.requestSaveLayout.run();
      },
      undefined,
    );
    await cli([`vault=${run.vaultId}`, "reload"]);
    await obRunUntil(
      run.vaultId,
      async ({ app, zotlit, page }) => {
        return (
          !page.scratch.libraryBeforeReload &&
          zotlit.services.bridge.runSync(zotlit.services.settings.current) !=
            null &&
          app.workspace.layoutReady
        );
      },
      undefined,
      {
        tries: 120,
        what: "the workspace layout and zotlit settings to finish loading after reload",
      },
    );
    await prepareRunWindow(run.vaultId);
  }

  it("puts the researcher back where they were after a window reload: the Collection left open and the Welcome View banner they asked for, with no paper selected and the item details counting the papers beside a wide list and under a narrow one, with Zotero closed", async () => {
    const snapshot = await obRun(
      run.vaultId,
      async ({ app, zotlit }, { libraryScopeSettingKey }) => {
        return {
          layout: JSON.stringify(app.workspace.getLayout()),
          document: (zotlit.services.bridge.runSync(
            zotlit.services.settings.current,
          )["library.document"] ?? null) as StoredLibraryViewDocument | null,
          scope: zotlit.services.bridge.runSync(
            zotlit.services.settings.current,
          )[libraryScopeSettingKey],
          dismissed: zotlit.services.bridge.runSync(
            zotlit.services.settings.current,
          )["welcome.dismissed"],
          requested: zotlit.services.bridge.runSync(
            zotlit.services.settings.current,
          )["welcome.requested"],
        };
      },
      { libraryScopeSettingKey: LIBRARY_SCOPE_SETTING_KEY },
    );
    await using cleanup = new AsyncDisposableStack();
    cleanup.defer(async () => {
      await obRun(
        run.vaultId,
        async (
          { app, zotlit },
          { snapshot: saved, libraryScopeSettingKey },
        ) => {
          const { settings, bridge } = zotlit.services;
          bridge.runSync(
            settings.update({
              "library.document": saved.document,
              [libraryScopeSettingKey]: saved.scope,
              "welcome.dismissed": saved.dismissed,
              "welcome.requested": saved.requested,
            }),
          );
          await bridge.runPromise(settings.flush);
          await app.workspace.changeLayout(JSON.parse(saved.layout));
        },
        {
          snapshot: snapshot,
          libraryScopeSettingKey: LIBRARY_SCOPE_SETTING_KEY,
        },
      );
    });
    await suite.wideWindow(cleanup);
    await obRun(
      run.vaultId,
      async ({ require }) => {
        require("@electron/remote")
          .getCurrentWindow()
          .setContentSize(1600, 640);
      },
      undefined,
    );
    await obRun(
      run.vaultId,
      async (
        { app, zotlit },
        { myLibraryDocument, libraryScopeSettingKey },
      ) => {
        (
          app.workspace.getLeavesOfType("zotlit-library") as (WorkspaceLeaf & {
            view: LibraryView;
          })[]
        ).forEach((leaf) => leaf.detach());
        const { settings, bridge } = zotlit.services;
        bridge.runSync(
          settings.update({
            "library.document": myLibraryDocument,
            [libraryScopeSettingKey]: {
              mode: "selected",
              libraries: [{ type: "personal" }],
            },
            "welcome.dismissed": true,
            "welcome.requested": false,
          }),
        );
        await bridge.runPromise(settings.flush);
        app.commands.executeCommandById("zotlit:open-library-view");
      },
      {
        myLibraryDocument: MY_LIBRARY_DOCUMENT,
        libraryScopeSettingKey: LIBRARY_SCOPE_SETTING_KEY,
      },
    );
    const help = run.m.library_view_help_action();

    const personal = LIBRARIES.find(({ type }) => type === "user")!;
    const parent = COLLECTIONS.find(
      (entry) =>
        entry.libraryID === personal.libraryID && entry.key === "PERSNAL2",
    )!;
    const parentKey = JSON.stringify(["personal", parent.name]);
    const first = await obRunUntil(
      run.vaultId,
      async ({ app }, { value }) => {
        const view = (
          app.workspace.getLeavesOfType("zotlit-library") as (WorkspaceLeaf & {
            view: LibraryView;
          })[]
        )[0]?.view;
        if (!view?.tree) return null;
        await view.searched;
        await view.query.settled;
        await view.tree.settled;
        await view.card.settled;
        await view.welcome.decided;
        await view.welcome.settled;
        const el = view.contentEl;
        const row = el.querySelector<HTMLElement>(
          "[data-query-item-row][data-selected]",
        );
        const card = el.querySelector<HTMLElement>("[data-library-card]");
        let inView = false;
        if (row) {
          const r = row.getBoundingClientRect();
          const hit = el.ownerDocument.elementFromPoint(
            r.left + r.width / 2,
            r.top + r.height / 2,
          );
          inView = !!hit && row.contains(hit);
        }
        const action = view.containerEl.querySelector<HTMLElement>(value);
        return {
          phase: view.query.state.getState().phase,
          open: [
            ...el.querySelectorAll<HTMLElement>(
              '[data-library-node][aria-expanded="true"]',
            ),
          ].map((n) => n.getAttribute("data-library-node")!),
          selected: row?.getAttribute("data-query-item-row") ?? null,
          card:
            card && card.hidden === false && card.checkVisibility()
              ? (card.querySelector<HTMLElement>("[data-library-card-title]")
                  ?.textContent ?? "")
              : null,
          inView,
          banner: !!el.querySelector<HTMLElement>("[data-welcome-banner]"),
          pressed: action?.getAttribute("aria-pressed") ?? null,
          rows: el.querySelectorAll<HTMLElement>("[data-query-item-row]")
            .length,
        };
      },
      { value: `.view-actions .view-action[aria-label="${help}"]` },
      {
        what: "Library View",
        tries: 120,
        ready: (value) =>
          value !== null &&
          ((kept) => kept.phase === "ready" && kept.rows > 0)(value),
      },
    );
    expect(first).toMatchObject({ banner: false, pressed: "false" });
    expect(first!.open).not.toContain(parentKey);

    const last = await obRun(
      run.vaultId,
      async ({ app, page }, { parentkey, value }) => {
        const { press, until } = page;
        const leaf = (
          app.workspace.getLeavesOfType("zotlit-library") as (WorkspaceLeaf & {
            view: LibraryView;
          })[]
        )[0];
        await app.workspace.revealLeaf(leaf!);
        app.workspace.setActiveLeaf(leaf!, { focus: true });
        const view = leaf!.view;
        const el = view.contentEl;
        press(
          [...el.querySelectorAll<HTMLElement>("[data-library-node]")]
            .find((n) => n.getAttribute("data-library-node")! === parentkey)!
            .querySelector<HTMLElement>("[data-library-expand]"),
          "Collection disclosure",
        );
        await until("Collection open", () =>
          [
            ...el.querySelectorAll<HTMLElement>(
              '[data-library-node][aria-expanded="true"]',
            ),
          ].some((n) => n.getAttribute("data-library-node")! === parentkey),
        );
        const rows = [
          ...el.querySelectorAll<HTMLElement>("[data-query-item-row]"),
        ];
        const row = rows.at(-1);
        press(row, "last paper");
        await until("card", () => {
          const card = el.querySelector<HTMLElement>("[data-library-card]");
          return card!.hidden === false && card!.checkVisibility();
        });
        press(
          view.containerEl.querySelector<HTMLElement>(value),
          "Welcome & help",
        );
        await until("banner", () =>
          el.querySelector<HTMLElement>("[data-welcome-banner]"),
        );
        return row!.getAttribute("data-query-item-row")!;
      },
      {
        parentkey: parentKey,
        value: `.view-actions .view-action[aria-label="${help}"]`,
      },
    );
    const before = await obRunUntil(
      run.vaultId,
      async ({ app }, { value }) => {
        const view = (
          app.workspace.getLeavesOfType("zotlit-library") as (WorkspaceLeaf & {
            view: LibraryView;
          })[]
        )[0]?.view;
        if (!view?.tree) return null;
        await view.searched;
        await view.query.settled;
        await view.tree.settled;
        await view.card.settled;
        await view.welcome.decided;
        await view.welcome.settled;
        const el = view.contentEl;
        const row = el.querySelector<HTMLElement>(
          "[data-query-item-row][data-selected]",
        );
        const card = el.querySelector<HTMLElement>("[data-library-card]");
        let inView = false;
        if (row) {
          const r = row.getBoundingClientRect();
          const hit = el.ownerDocument.elementFromPoint(
            r.left + r.width / 2,
            r.top + r.height / 2,
          );
          inView = !!hit && row.contains(hit);
        }
        const action = view.containerEl.querySelector<HTMLElement>(value);
        return {
          phase: view.query.state.getState().phase,
          open: [
            ...el.querySelectorAll<HTMLElement>(
              '[data-library-node][aria-expanded="true"]',
            ),
          ].map((n) => n.getAttribute("data-library-node")!),
          selected: row?.getAttribute("data-query-item-row") ?? null,
          card:
            card && card.hidden === false && card.checkVisibility()
              ? (card.querySelector<HTMLElement>("[data-library-card-title]")
                  ?.textContent ?? "")
              : null,
          inView,
          banner: !!el.querySelector<HTMLElement>("[data-welcome-banner]"),
          pressed: action?.getAttribute("aria-pressed") ?? null,
          rows: el.querySelectorAll<HTMLElement>("[data-query-item-row]")
            .length,
        };
      },
      { value: `.view-actions .view-action[aria-label="${help}"]` },
      {
        what: "Library View",
        tries: 120,
        ready: (value) =>
          value !== null &&
          ((kept) =>
            kept.selected === last &&
            kept.banner &&
            kept.pressed === "true" &&
            kept.card !== null)(value),
      },
    );
    expect(before).toMatchObject({
      open: arrayContaining([parentKey]),
      selected: last,
      banner: true,
      pressed: "true",
    });
    expect(before!.card).not.toBeNull();

    await reloadWindow();
    const after = await obRunUntil(
      run.vaultId,
      async ({ app }, { value }) => {
        const view = (
          app.workspace.getLeavesOfType("zotlit-library") as (WorkspaceLeaf & {
            view: LibraryView;
          })[]
        )[0]?.view;
        if (!view?.tree) return null;
        await view.searched;
        await view.query.settled;
        await view.tree.settled;
        await view.card.settled;
        await view.welcome.decided;
        await view.welcome.settled;
        const el = view.contentEl;
        const card = el.querySelector<HTMLElement>("[data-library-card]");
        const empty = card?.querySelector<HTMLElement>(
          "[data-library-card-empty]",
        );
        const counts = empty?.querySelector<HTMLElement>(
          "[data-library-card-stats]",
        );
        const action = view.containerEl.querySelector<HTMLElement>(value);
        return {
          phase: view.query.state.getState().phase,
          open: [
            ...el.querySelectorAll<HTMLElement>(
              '[data-library-node][aria-expanded="true"]',
            ),
          ].map((n) => n.getAttribute("data-library-node")!),
          selected:
            el
              .querySelector<HTMLElement>(
                "[data-query-item-row][data-selected]",
              )
              ?.getAttribute("data-query-item-row") ?? null,
          shown: !!card && card.hidden === false && card.checkVisibility(),
          prompt: empty?.querySelector('[role="heading"]')?.textContent ?? null,
          counts: counts?.textContent ?? null,
          banner: !!el.querySelector<HTMLElement>("[data-welcome-banner]"),
          pressed: action?.getAttribute("aria-pressed") ?? null,
          rows: el.querySelectorAll<HTMLElement>("[data-query-item-row]")
            .length,
        };
      },
      { value: `.view-actions .view-action[aria-label="${help}"]` },
      {
        what: "Library View",
        tries: 120,
        ready: (value) =>
          value !== null &&
          ((kept) =>
            kept.phase === "ready" &&
            kept.counts !== null &&
            kept.rows > 0 &&
            kept.shown &&
            kept.banner &&
            kept.pressed === "true")(value),
      },
    );
    expect(after).toMatchObject({
      open: before!.open,
      selected: null,
      shown: true,
      prompt: run.m.library_view_card_empty(),
      banner: true,
      pressed: "true",
    });
    expect(after!.counts).toBeTruthy();

    await obRun(
      run.vaultId,
      async ({ require }) => {
        require("@electron/remote").getCurrentWindow().setContentSize(900, 640);
      },
      undefined,
    );
    await reloadWindow();
    const narrow = await obRunUntil(
      run.vaultId,
      async ({ app }, { value }) => {
        const view = (
          app.workspace.getLeavesOfType("zotlit-library") as (WorkspaceLeaf & {
            view: LibraryView;
          })[]
        )[0]?.view;
        if (!view?.tree) return null;
        await view.searched;
        await view.query.settled;
        await view.tree.settled;
        await view.card.settled;
        await view.welcome.decided;
        await view.welcome.settled;
        const el = view.contentEl;
        const card = el.querySelector<HTMLElement>("[data-library-card]");
        const empty = card?.querySelector<HTMLElement>(
          "[data-library-card-empty]",
        );
        const counts = empty?.querySelector<HTMLElement>(
          "[data-library-card-stats]",
        );
        const action = view.containerEl.querySelector<HTMLElement>(value);
        return {
          phase: view.query.state.getState().phase,
          open: [
            ...el.querySelectorAll<HTMLElement>(
              '[data-library-node][aria-expanded="true"]',
            ),
          ].map((n) => n.getAttribute("data-library-node")!),
          selected:
            el
              .querySelector<HTMLElement>(
                "[data-query-item-row][data-selected]",
              )
              ?.getAttribute("data-query-item-row") ?? null,
          shown: !!card && card.hidden === false && card.checkVisibility(),
          prompt: empty?.querySelector('[role="heading"]')?.textContent ?? null,
          counts: counts?.textContent ?? null,
          banner: !!el.querySelector<HTMLElement>("[data-welcome-banner]"),
          pressed: action?.getAttribute("aria-pressed") ?? null,
          rows: el.querySelectorAll<HTMLElement>("[data-query-item-row]")
            .length,
        };
      },
      { value: `.view-actions .view-action[aria-label="${help}"]` },
      {
        what: "Library View",
        tries: 120,
        ready: (value) =>
          value !== null &&
          ((kept) =>
            kept.phase === "ready" &&
            kept.counts !== null &&
            kept.rows > 0 &&
            kept.shown &&
            kept.banner &&
            kept.pressed === "true")(value),
      },
    );
    expect(narrow).toMatchObject({
      open: before!.open,
      selected: null,
      shown: true,
      prompt: run.m.library_view_card_empty(),
      counts: after!.counts,
      banner: true,
      pressed: "true",
    });
  });

  it("keeps the Welcome View banner away after a window reload once the researcher dismissed it", async () => {
    const snapshot = await obRun(
      run.vaultId,
      async ({ app, zotlit }) => {
        return {
          layout: JSON.stringify(app.workspace.getLayout()),
          dismissed: zotlit.services.bridge.runSync(
            zotlit.services.settings.current,
          )["welcome.dismissed"],
          requested: zotlit.services.bridge.runSync(
            zotlit.services.settings.current,
          )["welcome.requested"],
        };
      },
      undefined,
    );
    await using cleanup = new AsyncDisposableStack();
    cleanup.defer(async () => {
      await obRun(
        run.vaultId,
        async ({ app, zotlit }, { snapshot: saved }) => {
          const { settings, bridge } = zotlit.services;
          bridge.runSync(
            settings.update({
              "welcome.dismissed": saved.dismissed,
              "welcome.requested": saved.requested,
            }),
          );
          await bridge.runPromise(settings.flush);
          await app.workspace.changeLayout(JSON.parse(saved.layout));
        },
        { snapshot: snapshot },
      );
    });
    const help = run.m.library_view_help_action();

    await obRun(
      run.vaultId,
      async ({ app, page }) => {
        const { press, until } = page;
        (
          app.workspace.getLeavesOfType("zotlit-library") as (WorkspaceLeaf & {
            view: LibraryView;
          })[]
        ).forEach((leaf) => leaf.detach());
        app.commands.executeCommandById("zotlit:open-welcome-view");
        const el = await until(
          "banner",
          () =>
            (
              app.workspace.getLeavesOfType(
                "zotlit-library",
              ) as (WorkspaceLeaf & { view: LibraryView })[]
            )[0]!.view.contentEl.querySelector<HTMLElement>(
              "[data-welcome-banner]",
            ),
          5000,
        );
        press(
          el.querySelector<HTMLElement>("[data-welcome-dismiss]"),
          "Dismiss the welcome banner",
        );
        await until(
          "banner gone",
          () =>
            !(
              app.workspace.getLeavesOfType(
                "zotlit-library",
              ) as (WorkspaceLeaf & { view: LibraryView })[]
            )[0]!.view.contentEl.querySelector<HTMLElement>(
              "[data-welcome-banner]",
            ),
        );
      },
      undefined,
    );
    await reloadWindow();
    const kept = await obRunUntil(
      run.vaultId,
      async ({ app }, { value }) => {
        const view = (
          app.workspace.getLeavesOfType("zotlit-library") as (WorkspaceLeaf & {
            view: LibraryView;
          })[]
        )[0]?.view;
        if (!view?.tree) return null;
        await view.searched;
        await view.query.settled;
        await view.tree.settled;
        await view.card.settled;
        await view.welcome.decided;
        await view.welcome.settled;
        const el = view.contentEl;
        const row = el.querySelector<HTMLElement>(
          "[data-query-item-row][data-selected]",
        );
        const card = el.querySelector<HTMLElement>("[data-library-card]");
        let inView = false;
        if (row) {
          const r = row.getBoundingClientRect();
          const hit = el.ownerDocument.elementFromPoint(
            r.left + r.width / 2,
            r.top + r.height / 2,
          );
          inView = !!hit && row.contains(hit);
        }
        const action = view.containerEl.querySelector<HTMLElement>(value);
        return {
          phase: view.query.state.getState().phase,
          open: [
            ...el.querySelectorAll<HTMLElement>(
              '[data-library-node][aria-expanded="true"]',
            ),
          ].map((n) => n.getAttribute("data-library-node")!),
          selected: row?.getAttribute("data-query-item-row") ?? null,
          card:
            card && card.hidden === false && card.checkVisibility()
              ? (card.querySelector<HTMLElement>("[data-library-card-title]")
                  ?.textContent ?? "")
              : null,
          inView,
          banner: !!el.querySelector<HTMLElement>("[data-welcome-banner]"),
          pressed: action?.getAttribute("aria-pressed") ?? null,
          rows: el.querySelectorAll<HTMLElement>("[data-query-item-row]")
            .length,
        };
      },
      { value: `.view-actions .view-action[aria-label="${help}"]` },
      {
        what: "Library View",
        tries: 120,
        ready: (value) =>
          value !== null && ((shown) => shown.phase === "ready")(value),
      },
    );
    expect(kept).toMatchObject({ banner: false, pressed: "false" });
    expect(
      await obRun(
        run.vaultId,
        async ({ app, zotlit }, { value }) => {
          return JSON.stringify({
            dismissed: zotlit.services.bridge.runSync(
              zotlit.services.settings.current,
            )["welcome.dismissed"],
            requested: zotlit.services.bridge.runSync(
              zotlit.services.settings.current,
            )["welcome.requested"],
            action: !!(
              app.workspace.getLeavesOfType(
                "zotlit-library",
              ) as (WorkspaceLeaf & { view: LibraryView })[]
            )[0]!.view.containerEl.querySelector<HTMLElement>(value),
          });
        },
        { value: `.view-actions .view-action[aria-label="${help}"]` },
      ),
    ).toBe(JSON.stringify({ dismissed: true, requested: false, action: true }));
  });

  it("resizes the Reading Card from its inner edge with the keys and a drag, keeps the width after a window reload, returns it to 24rem on a double click, and shows it 16rem high under the tree and the list across a narrow pane, sized from its top edge with the keys and a double click and with a close button that stays put as the details scroll, with Zotero closed", async () => {
    const snapshot = await obRun(
      run.vaultId,
      async ({ app, zotlit }) => {
        return {
          layout: JSON.stringify(app.workspace.getLayout()),
          document: (zotlit.services.bridge.runSync(
            zotlit.services.settings.current,
          )["library.document"] ?? null) as StoredLibraryViewDocument | null,
          dismissed: zotlit.services.bridge.runSync(
            zotlit.services.settings.current,
          )["welcome.dismissed"],
          requested: zotlit.services.bridge.runSync(
            zotlit.services.settings.current,
          )["welcome.requested"],
        };
      },
      undefined,
    );
    await using cleanup = new AsyncDisposableStack();
    cleanup.defer(async () => {
      await obRun(
        run.vaultId,
        async ({ app, zotlit }, { snapshot: saved }) => {
          const { settings, bridge } = zotlit.services;
          bridge.runSync(
            settings.update({
              "library.document": saved.document,
              "welcome.dismissed": saved.dismissed,
              "welcome.requested": saved.requested,
            }),
          );
          await bridge.runPromise(settings.flush);
          await app.workspace.changeLayout(JSON.parse(saved.layout));
        },
        { snapshot: snapshot },
      );
    });
    await suite.wideWindow(cleanup);
    const screenshot = async (name: string) => {
      const folder = join(e2eResultsDir(), "screenshots");
      await mkdir(folder, { recursive: true });
      await cli([
        `vault=${run.vaultId}`,
        "dev:screenshot",
        `path=${join(folder, `library-${name}.png`)}`,
      ]);
    };

    await obRun(
      run.vaultId,
      async ({ app, zotlit, page }, { myLibraryDocument }) => {
        const { press, until } = page;
        (
          app.workspace.getLeavesOfType("zotlit-library") as (WorkspaceLeaf & {
            view: LibraryView;
          })[]
        ).forEach((leaf) => leaf.detach());
        const { settings, bridge } = zotlit.services;
        bridge.runSync(
          settings.update({
            "library.document": myLibraryDocument,
            "welcome.dismissed": true,
            "welcome.requested": false,
          }),
        );
        await bridge.runPromise(settings.flush);
        app.commands.executeCommandById("zotlit:open-library-view");
        const leaf = (
          app.workspace.getLeavesOfType("zotlit-library") as (WorkspaceLeaf & {
            view: LibraryView;
          })[]
        )[0];
        await app.workspace.revealLeaf(leaf!);
        app.workspace.setActiveLeaf(leaf!, { focus: true });
        const el = leaf!.view.contentEl;
        const row = await until(
          "rows",
          () => el.querySelector<HTMLElement>("[data-query-item-row]"),
          20000,
        );
        press(row, "first paper");
        await until(
          "card",
          () => {
            const card = el.querySelector<HTMLElement>("[data-library-card]");
            return card!.hidden === false && card!.checkVisibility();
          },
          5000,
        );
      },
      { myLibraryDocument: MY_LIBRARY_DOCUMENT },
    );
    const first = await obRunUntil(
      run.vaultId,
      async ({ app, zotlit }) => {
        const view = (
          app.workspace.getLeavesOfType("zotlit-library") as (WorkspaceLeaf & {
            view: LibraryView;
          })[]
        )[0]?.view;
        if (!view?.query) return null;
        await view.query.settled;
        const el = view.contentEl;
        const card = el.querySelector<HTMLElement>("[data-library-card]");
        const edge = card!.querySelector<HTMLElement>(
          "[data-library-card-resizer]",
        );
        const num = (n: string) => Number(edge!.getAttribute(n));
        return {
          phase: view.query.state.getState().phase,
          shown: card!.hidden === false && card!.checkVisibility(),
          width: Math.round(card!.getBoundingClientRect().width),
          list: Math.round(
            el
              .querySelector<HTMLElement>("[data-library-search-row]")!
              .parentElement!.getBoundingClientRect().width,
          ),
          pane: Math.round(
            el
              .querySelector<HTMLElement>("[data-library-shell]")!
              .getBoundingClientRect().width,
          ),
          below:
            Math.round(card!.getBoundingClientRect().width) ===
            Math.round(
              el
                .querySelector<HTMLElement>("[data-library-shell]")!
                .getBoundingClientRect().width,
            ),
          now: num("aria-valuenow"),
          min: num("aria-valuemin"),
          max: num("aria-valuemax"),
          stored:
            (
              zotlit.services.bridge.runSync(zotlit.services.settings.current)[
                "library.document"
              ] as StoredLibraryViewDocument | null
            )?.cardWidth ?? null,
          label: edge!.getAttribute("aria-label"),
        };
      },
      undefined,
      {
        what: "Reading Card width",
        tries: 120,
        ready: (value) =>
          value !== null &&
          ((shown) =>
            shown.shown &&
            shown.width === 384 &&
            shown.now === 384 &&
            shown.min === 288 &&
            shown.stored === null &&
            shown.label === run.m.library_view_card_resize_hint() &&
            shown.max === shown.width + shown.list - 320)(value),
      },
    );
    expect(first).toMatchObject({
      width: 384,
      now: 384,
      min: 288,
      stored: null,
      label: run.m.library_view_card_resize_hint(),
    });
    expect(first!.max).toBe(first!.width + first!.list - 320);
    await screenshot("card-default");

    await obRun(
      run.vaultId,
      async ({ app }, { arrowLeft }) => {
        const edge = (
          app.workspace.getLeavesOfType("zotlit-library") as (WorkspaceLeaf & {
            view: LibraryView;
          })[]
        )[0]!.view.contentEl.querySelector<HTMLElement>(
          "[data-library-card] [data-library-card-resizer]",
        );
        edge!.focus();
        for (const key of arrowLeft) {
          edge!.dispatchEvent(
            new KeyboardEvent("keydown", {
              key,
              bubbles: true,
              cancelable: true,
            }),
          );
          await new Promise((r) => requestAnimationFrame(r));
        }
      },
      { arrowLeft: ["ArrowLeft", "ArrowLeft", "ArrowLeft"] },
    );
    expect(
      await obRunUntil(
        run.vaultId,
        async ({ app, zotlit }) => {
          const view = (
            app.workspace.getLeavesOfType(
              "zotlit-library",
            ) as (WorkspaceLeaf & { view: LibraryView })[]
          )[0]?.view;
          if (!view?.query) return null;
          await view.query.settled;
          const el = view.contentEl;
          const card = el.querySelector<HTMLElement>("[data-library-card]");
          const edge = card!.querySelector<HTMLElement>(
            "[data-library-card-resizer]",
          );
          const num = (n: string) => Number(edge!.getAttribute(n));
          return {
            phase: view.query.state.getState().phase,
            shown: card!.hidden === false && card!.checkVisibility(),
            width: Math.round(card!.getBoundingClientRect().width),
            list: Math.round(
              el
                .querySelector<HTMLElement>("[data-library-search-row]")!
                .parentElement!.getBoundingClientRect().width,
            ),
            pane: Math.round(
              el
                .querySelector<HTMLElement>("[data-library-shell]")!
                .getBoundingClientRect().width,
            ),
            below:
              Math.round(card!.getBoundingClientRect().width) ===
              Math.round(
                el
                  .querySelector<HTMLElement>("[data-library-shell]")!
                  .getBoundingClientRect().width,
              ),
            now: num("aria-valuenow"),
            min: num("aria-valuemin"),
            max: num("aria-valuemax"),
            stored:
              (
                zotlit.services.bridge.runSync(
                  zotlit.services.settings.current,
                )["library.document"] as StoredLibraryViewDocument | null
              )?.cardWidth ?? null,
            label: edge!.getAttribute("aria-label"),
          };
        },
        undefined,
        {
          what: "Reading Card width",
          tries: 120,
          ready: (value) =>
            value !== null &&
            ((shown) =>
              shown.stored === 432 && shown.width === 432 && shown.now === 432)(
              value,
            ),
        },
      ),
    ).toMatchObject({
      width: 432,
      now: 432,
    });
    await obRun(
      run.vaultId,
      async ({ app }, { arrowRight }) => {
        const edge = (
          app.workspace.getLeavesOfType("zotlit-library") as (WorkspaceLeaf & {
            view: LibraryView;
          })[]
        )[0]!.view.contentEl.querySelector<HTMLElement>(
          "[data-library-card] [data-library-card-resizer]",
        );
        edge!.focus();
        for (const key of arrowRight) {
          edge!.dispatchEvent(
            new KeyboardEvent("keydown", {
              key,
              bubbles: true,
              cancelable: true,
            }),
          );
          await new Promise((r) => requestAnimationFrame(r));
        }
      },
      { arrowRight: ["ArrowRight"] },
    );
    await obRunUntil(
      run.vaultId,
      async ({ app, zotlit }) => {
        const view = (
          app.workspace.getLeavesOfType("zotlit-library") as (WorkspaceLeaf & {
            view: LibraryView;
          })[]
        )[0]?.view;
        if (!view?.query) return null;
        await view.query.settled;
        const el = view.contentEl;
        const card = el.querySelector<HTMLElement>("[data-library-card]");
        const edge = card!.querySelector<HTMLElement>(
          "[data-library-card-resizer]",
        );
        const num = (n: string) => Number(edge!.getAttribute(n));
        return {
          phase: view.query.state.getState().phase,
          shown: card!.hidden === false && card!.checkVisibility(),
          width: Math.round(card!.getBoundingClientRect().width),
          list: Math.round(
            el
              .querySelector<HTMLElement>("[data-library-search-row]")!
              .parentElement!.getBoundingClientRect().width,
          ),
          pane: Math.round(
            el
              .querySelector<HTMLElement>("[data-library-shell]")!
              .getBoundingClientRect().width,
          ),
          below:
            Math.round(card!.getBoundingClientRect().width) ===
            Math.round(
              el
                .querySelector<HTMLElement>("[data-library-shell]")!
                .getBoundingClientRect().width,
            ),
          now: num("aria-valuenow"),
          min: num("aria-valuemin"),
          max: num("aria-valuemax"),
          stored:
            (
              zotlit.services.bridge.runSync(zotlit.services.settings.current)[
                "library.document"
              ] as StoredLibraryViewDocument | null
            )?.cardWidth ?? null,
          label: edge!.getAttribute("aria-label"),
        };
      },
      undefined,
      {
        what: "Reading Card width",
        tries: 120,
        ready: (value) =>
          value !== null && ((shown) => shown.stored === 416)(value),
      },
    );
    await obRun(
      run.vaultId,
      async ({ app }, { home }) => {
        const edge = (
          app.workspace.getLeavesOfType("zotlit-library") as (WorkspaceLeaf & {
            view: LibraryView;
          })[]
        )[0]!.view.contentEl.querySelector<HTMLElement>(
          "[data-library-card] [data-library-card-resizer]",
        );
        edge!.focus();
        for (const key of home) {
          edge!.dispatchEvent(
            new KeyboardEvent("keydown", {
              key,
              bubbles: true,
              cancelable: true,
            }),
          );
          await new Promise((r) => requestAnimationFrame(r));
        }
      },
      { home: ["Home"] },
    );
    expect(
      await obRunUntil(
        run.vaultId,
        async ({ app, zotlit }) => {
          const view = (
            app.workspace.getLeavesOfType(
              "zotlit-library",
            ) as (WorkspaceLeaf & { view: LibraryView })[]
          )[0]?.view;
          if (!view?.query) return null;
          await view.query.settled;
          const el = view.contentEl;
          const card = el.querySelector<HTMLElement>("[data-library-card]");
          const edge = card!.querySelector<HTMLElement>(
            "[data-library-card-resizer]",
          );
          const num = (n: string) => Number(edge!.getAttribute(n));
          return {
            phase: view.query.state.getState().phase,
            shown: card!.hidden === false && card!.checkVisibility(),
            width: Math.round(card!.getBoundingClientRect().width),
            list: Math.round(
              el
                .querySelector<HTMLElement>("[data-library-search-row]")!
                .parentElement!.getBoundingClientRect().width,
            ),
            pane: Math.round(
              el
                .querySelector<HTMLElement>("[data-library-shell]")!
                .getBoundingClientRect().width,
            ),
            below:
              Math.round(card!.getBoundingClientRect().width) ===
              Math.round(
                el
                  .querySelector<HTMLElement>("[data-library-shell]")!
                  .getBoundingClientRect().width,
              ),
            now: num("aria-valuenow"),
            min: num("aria-valuemin"),
            max: num("aria-valuemax"),
            stored:
              (
                zotlit.services.bridge.runSync(
                  zotlit.services.settings.current,
                )["library.document"] as StoredLibraryViewDocument | null
              )?.cardWidth ?? null,
            label: edge!.getAttribute("aria-label"),
          };
        },
        undefined,
        {
          what: "Reading Card width",
          tries: 120,
          ready: (value) =>
            value !== null &&
            ((shown) => shown.stored === 288 && shown.width === 288)(value),
        },
      ),
    ).toMatchObject({
      width: 288,
    });
    await obRun(
      run.vaultId,
      async ({ app }, { end }) => {
        const edge = (
          app.workspace.getLeavesOfType("zotlit-library") as (WorkspaceLeaf & {
            view: LibraryView;
          })[]
        )[0]!.view.contentEl.querySelector<HTMLElement>(
          "[data-library-card] [data-library-card-resizer]",
        );
        edge!.focus();
        for (const key of end) {
          edge!.dispatchEvent(
            new KeyboardEvent("keydown", {
              key,
              bubbles: true,
              cancelable: true,
            }),
          );
          await new Promise((r) => requestAnimationFrame(r));
        }
      },
      { end: ["End"] },
    );
    const widest = await obRunUntil(
      run.vaultId,
      async ({ app, zotlit }) => {
        const view = (
          app.workspace.getLeavesOfType("zotlit-library") as (WorkspaceLeaf & {
            view: LibraryView;
          })[]
        )[0]?.view;
        if (!view?.query) return null;
        await view.query.settled;
        const el = view.contentEl;
        const card = el.querySelector<HTMLElement>("[data-library-card]");
        const edge = card!.querySelector<HTMLElement>(
          "[data-library-card-resizer]",
        );
        const num = (n: string) => Number(edge!.getAttribute(n));
        return {
          phase: view.query.state.getState().phase,
          shown: card!.hidden === false && card!.checkVisibility(),
          width: Math.round(card!.getBoundingClientRect().width),
          list: Math.round(
            el
              .querySelector<HTMLElement>("[data-library-search-row]")!
              .parentElement!.getBoundingClientRect().width,
          ),
          pane: Math.round(
            el
              .querySelector<HTMLElement>("[data-library-shell]")!
              .getBoundingClientRect().width,
          ),
          below:
            Math.round(card!.getBoundingClientRect().width) ===
            Math.round(
              el
                .querySelector<HTMLElement>("[data-library-shell]")!
                .getBoundingClientRect().width,
            ),
          now: num("aria-valuenow"),
          min: num("aria-valuemin"),
          max: num("aria-valuemax"),
          stored:
            (
              zotlit.services.bridge.runSync(zotlit.services.settings.current)[
                "library.document"
              ] as StoredLibraryViewDocument | null
            )?.cardWidth ?? null,
          label: edge!.getAttribute("aria-label"),
        };
      },
      undefined,
      {
        what: "Reading Card width",
        tries: 120,
        ready: (value) =>
          value !== null &&
          ((shown) =>
            shown.stored === first!.max &&
            shown.width === first!.max &&
            shown.list === 320)(value),
      },
    );
    expect(widest).toMatchObject({ width: first!.max, list: 320 });

    await obRun(
      run.vaultId,
      async ({ app }) => {
        const edge = (
          app.workspace.getLeavesOfType("zotlit-library") as (WorkspaceLeaf & {
            view: LibraryView;
          })[]
        )[0]!.view.contentEl.querySelector<HTMLElement>(
          "[data-library-card] [data-library-card-resizer]",
        );
        const r = edge!.getBoundingClientRect();
        const x = r.left + r.width / 2;
        const y = r.top + r.height / 2;
        const fire = (type: string, clientX: number) =>
          edge!.dispatchEvent(
            new PointerEvent(type, {
              bubbles: true,
              cancelable: true,
              pointerId: 7,
              isPrimary: true,
              button: 0,
              buttons: type === "pointerup" ? 0 : 1,
              clientX,
              clientY: y,
            }),
          );
        fire("pointerdown", x);
        if (!document.body.classList.contains("zt-is-resizing-library-card"))
          throw new Error("No resize cursor");
        for (const step of [25, 50, 75, 100]) {
          fire("pointermove", x + step);
          await new Promise((r) => requestAnimationFrame(r));
        }
        fire("pointerup", x + 100);
      },
      undefined,
    );
    const dragged = await obRunUntil(
      run.vaultId,
      async ({ app, zotlit }) => {
        const view = (
          app.workspace.getLeavesOfType("zotlit-library") as (WorkspaceLeaf & {
            view: LibraryView;
          })[]
        )[0]?.view;
        if (!view?.query) return null;
        await view.query.settled;
        const el = view.contentEl;
        const card = el.querySelector<HTMLElement>("[data-library-card]");
        const edge = card!.querySelector<HTMLElement>(
          "[data-library-card-resizer]",
        );
        const num = (n: string) => Number(edge!.getAttribute(n));
        return {
          phase: view.query.state.getState().phase,
          shown: card!.hidden === false && card!.checkVisibility(),
          width: Math.round(card!.getBoundingClientRect().width),
          list: Math.round(
            el
              .querySelector<HTMLElement>("[data-library-search-row]")!
              .parentElement!.getBoundingClientRect().width,
          ),
          pane: Math.round(
            el
              .querySelector<HTMLElement>("[data-library-shell]")!
              .getBoundingClientRect().width,
          ),
          below:
            Math.round(card!.getBoundingClientRect().width) ===
            Math.round(
              el
                .querySelector<HTMLElement>("[data-library-shell]")!
                .getBoundingClientRect().width,
            ),
          now: num("aria-valuenow"),
          min: num("aria-valuemin"),
          max: num("aria-valuemax"),
          stored:
            (
              zotlit.services.bridge.runSync(zotlit.services.settings.current)[
                "library.document"
              ] as StoredLibraryViewDocument | null
            )?.cardWidth ?? null,
          label: edge!.getAttribute("aria-label"),
        };
      },
      undefined,
      {
        what: "Reading Card width",
        tries: 120,
        ready: (value) =>
          value !== null &&
          ((shown) =>
            shown.stored === first!.max - 100 &&
            shown.width === first!.max - 100)(value),
      },
    );
    expect(dragged).toMatchObject({ width: first!.max - 100 });
    await screenshot("card-resized");

    await reloadWindow();
    const after = await obRunUntil(
      run.vaultId,
      async ({ app, zotlit }) => {
        const view = (
          app.workspace.getLeavesOfType("zotlit-library") as (WorkspaceLeaf & {
            view: LibraryView;
          })[]
        )[0]?.view;
        if (!view?.query) return null;
        await view.query.settled;
        const el = view.contentEl;
        const card = el.querySelector<HTMLElement>("[data-library-card]");
        const edge = card!.querySelector<HTMLElement>(
          "[data-library-card-resizer]",
        );
        const num = (n: string) => Number(edge!.getAttribute(n));
        return {
          phase: view.query.state.getState().phase,
          shown: card!.hidden === false && card!.checkVisibility(),
          width: Math.round(card!.getBoundingClientRect().width),
          list: Math.round(
            el
              .querySelector<HTMLElement>("[data-library-search-row]")!
              .parentElement!.getBoundingClientRect().width,
          ),
          pane: Math.round(
            el
              .querySelector<HTMLElement>("[data-library-shell]")!
              .getBoundingClientRect().width,
          ),
          below:
            Math.round(card!.getBoundingClientRect().width) ===
            Math.round(
              el
                .querySelector<HTMLElement>("[data-library-shell]")!
                .getBoundingClientRect().width,
            ),
          now: num("aria-valuenow"),
          min: num("aria-valuemin"),
          max: num("aria-valuemax"),
          stored:
            (
              zotlit.services.bridge.runSync(zotlit.services.settings.current)[
                "library.document"
              ] as StoredLibraryViewDocument | null
            )?.cardWidth ?? null,
          label: edge!.getAttribute("aria-label"),
        };
      },
      undefined,
      {
        what: "Reading Card width",
        tries: 120,
        ready: (value) =>
          value !== null &&
          ((shown) =>
            shown.phase === "ready" &&
            shown.shown &&
            shown.width === dragged!.width &&
            shown.now === dragged!.width &&
            shown.stored === dragged!.width)(value),
      },
    );
    expect(after).toMatchObject({
      width: dragged!.width,
      now: dragged!.width,
      stored: dragged!.width,
    });

    await obRun(
      run.vaultId,
      async ({ app }) => {
        (
          app.workspace.getLeavesOfType("zotlit-library") as (WorkspaceLeaf & {
            view: LibraryView;
          })[]
        )[0]!.view.contentEl
          .querySelector<HTMLElement>(
            "[data-library-card] [data-library-card-resizer]",
          )!
          .dispatchEvent(
            new MouseEvent("dblclick", {
              bubbles: true,
              cancelable: true,
              detail: 2,
            }),
          );
      },
      undefined,
    );
    expect(
      await obRunUntil(
        run.vaultId,
        async ({ app, zotlit }) => {
          const view = (
            app.workspace.getLeavesOfType(
              "zotlit-library",
            ) as (WorkspaceLeaf & { view: LibraryView })[]
          )[0]?.view;
          if (!view?.query) return null;
          await view.query.settled;
          const el = view.contentEl;
          const card = el.querySelector<HTMLElement>("[data-library-card]");
          const edge = card!.querySelector<HTMLElement>(
            "[data-library-card-resizer]",
          );
          const num = (n: string) => Number(edge!.getAttribute(n));
          return {
            phase: view.query.state.getState().phase,
            shown: card!.hidden === false && card!.checkVisibility(),
            width: Math.round(card!.getBoundingClientRect().width),
            list: Math.round(
              el
                .querySelector<HTMLElement>("[data-library-search-row]")!
                .parentElement!.getBoundingClientRect().width,
            ),
            pane: Math.round(
              el
                .querySelector<HTMLElement>("[data-library-shell]")!
                .getBoundingClientRect().width,
            ),
            below:
              Math.round(card!.getBoundingClientRect().width) ===
              Math.round(
                el
                  .querySelector<HTMLElement>("[data-library-shell]")!
                  .getBoundingClientRect().width,
              ),
            now: num("aria-valuenow"),
            min: num("aria-valuemin"),
            max: num("aria-valuemax"),
            stored:
              (
                zotlit.services.bridge.runSync(
                  zotlit.services.settings.current,
                )["library.document"] as StoredLibraryViewDocument | null
              )?.cardWidth ?? null,
            label: edge!.getAttribute("aria-label"),
          };
        },
        undefined,
        {
          what: "Reading Card width",
          tries: 120,
          ready: (value) =>
            value !== null &&
            ((shown) =>
              shown.stored === null &&
              shown.width === 384 &&
              shown.now === 384)(value),
        },
      ),
    ).toMatchObject({
      width: 384,
      now: 384,
    });

    await obRun(
      run.vaultId,
      async ({ app, page, require }) => {
        const { until } = page;
        require("@electron/remote")
          .getCurrentWindow()
          .setContentSize(740, 1000);
        const el = (
          app.workspace.getLeavesOfType("zotlit-library") as (WorkspaceLeaf & {
            view: LibraryView;
          })[]
        )[0]!.view.contentEl;
        const card = el.querySelector<HTMLElement>("[data-library-card]");
        await until(
          "the narrow pane",
          () =>
            activeWindow.innerWidth === 740 &&
            Math.round(card!.getBoundingClientRect().width) ===
              Math.round(
                el
                  .querySelector<HTMLElement>("[data-library-shell]")!
                  .getBoundingClientRect().width,
              ),
          5000,
        );
        await until(
          "card under the tree and the list",
          () => card!.hidden === false && card!.checkVisibility(),
          5000,
        );
      },
      undefined,
    );
    const narrowBelow = {
      shown: true,
      below: true,
      spans: true,
      height: 256,
      now: 256,
      orientation: "horizontal",
      listAbove: true,
      edge: false,
      topEdge: true,
      heightStored: null,
      stored: null,
    };
    expect(
      await obRunUntil(
        run.vaultId,
        async ({ app, zotlit }) => {
          const view = (
            app.workspace.getLeavesOfType(
              "zotlit-library",
            ) as (WorkspaceLeaf & { view: LibraryView })[]
          )[0]?.view;
          if (!view?.query) return null;
          await view.query.settled;
          const el = view.contentEl;
          const card = el.querySelector<HTMLElement>("[data-library-card]");
          const edge = card!.querySelector<HTMLElement>(
            "[data-library-card-resizer]",
          );
          const top = card!.querySelector<HTMLElement>(
            "[data-library-card-height-resizer]",
          );
          const box = card!.getBoundingClientRect();
          const column = el
            .querySelector<HTMLElement>("[data-library-shell]")!
            .getBoundingClientRect();
          const list = el
            .querySelector<HTMLElement>("[data-library-search-row]")!
            .parentElement!.getBoundingClientRect();
          return {
            shown: card!.hidden === false && card!.checkVisibility(),
            below:
              Math.round(card!.getBoundingClientRect().width) ===
              Math.round(
                el
                  .querySelector<HTMLElement>("[data-library-shell]")!
                  .getBoundingClientRect().width,
              ),
            spans: Math.round(box.width) === Math.round(column.width),
            height: Math.round(box.height),
            now: Number(top!.getAttribute("aria-valuenow")),
            orientation: top!.getAttribute("aria-orientation"),
            listAbove: Math.round(list.bottom) <= Math.round(box.top),
            edge: edge!.checkVisibility(),
            topEdge: top!.checkVisibility(),
            heightStored:
              (
                zotlit.services.bridge.runSync(
                  zotlit.services.settings.current,
                )["library.document"] as StoredLibraryViewDocument | null
              )?.cardHeight ?? null,
            stored:
              (
                zotlit.services.bridge.runSync(
                  zotlit.services.settings.current,
                )["library.document"] as StoredLibraryViewDocument | null
              )?.cardWidth ?? null,
          };
        },
        undefined,
        {
          what: "Reading Card under the tree and the list",
          tries: 120,
          ready: (value) => isDeepStrictEqual(value, narrowBelow),
        },
      ),
    ).toEqual(narrowBelow);
    await screenshot("card-narrow-below");

    const cardHeight = async (
      what: string,
      ready: (value: {
        shown: boolean;
        empty: boolean;
        below: boolean;
        height: number;
        now: number;
        min: number;
        max: number;
        room: number;
        topEdge: boolean;
        edge: boolean;
        stored: number | null;
      }) => boolean,
    ) =>
      await obRunUntil(
        run.vaultId,
        async ({ app, zotlit }) => {
          const view = (
            app.workspace.getLeavesOfType(
              "zotlit-library",
            ) as (WorkspaceLeaf & { view: LibraryView })[]
          )[0]?.view;
          if (!view?.query) return null;
          await view.query.settled;
          const { settings, bridge } = zotlit.services;
          await bridge.runPromise(settings.flush);
          const el = view.contentEl;
          const card = el.querySelector<HTMLElement>("[data-library-card]");
          const top = card!.querySelector<HTMLElement>(
            "[data-library-card-height-resizer]",
          );
          const box = card!.getBoundingClientRect();
          const list = el
            .querySelector<HTMLElement>("[data-library-search-row]")!
            .parentElement!.getBoundingClientRect();
          const num = (n: string) => Number(top!.getAttribute(n));
          return {
            shown: card!.hidden === false && card!.checkVisibility(),
            empty: card!.querySelector("[data-library-card-empty]") !== null,
            below:
              Math.round(box.width) ===
              Math.round(
                el
                  .querySelector<HTMLElement>("[data-library-shell]")!
                  .getBoundingClientRect().width,
              ),
            height: Math.round(box.height),
            now: num("aria-valuenow"),
            min: num("aria-valuemin"),
            max: num("aria-valuemax"),
            room: Math.round(list.height + box.height),
            topEdge: top!.checkVisibility(),
            edge: card!
              .querySelector<HTMLElement>("[data-library-card-resizer]")!
              .checkVisibility(),
            stored:
              (
                bridge.runSync(settings.current)[
                  "library.document"
                ] as StoredLibraryViewDocument | null
              )?.cardHeight ?? null,
          };
        },
        undefined,
        {
          what,
          tries: 120,
          ready: (value) => value !== null && ready(value),
        },
      );
    const pressTopEdge = async (keys: string[]) => {
      await obRun(
        run.vaultId,
        async ({ app }, { keys }) => {
          const top = (
            app.workspace.getLeavesOfType(
              "zotlit-library",
            ) as (WorkspaceLeaf & { view: LibraryView })[]
          )[0]!.view.contentEl.querySelector<HTMLElement>(
            "[data-library-card] [data-library-card-height-resizer]",
          );
          top!.focus();
          for (const key of keys) {
            top!.dispatchEvent(
              new KeyboardEvent("keydown", {
                key,
                bubbles: true,
                cancelable: true,
              }),
            );
            await new Promise((r) => requestAnimationFrame(r));
          }
        },
        { keys: keys },
      );
    };

    await obRun(
      run.vaultId,
      async ({ app }) => {
        const leaf = app.workspace.getLeavesOfType("zotlit-library")[0]!;
        await leaf.setViewState({ type: "empty" });
        await leaf.setViewState({ type: "zotlit-library", active: true });
        await app.workspace.revealLeaf(leaf);
        app.workspace.setActiveLeaf(leaf, { focus: true });
      },
      undefined,
    );
    const empty = await cardHeight(
      "Reading Card with no paper under a narrow pane",
      (value) =>
        value.shown &&
        value.empty &&
        value.below &&
        value.height === 256 &&
        value.now === 256 &&
        value.topEdge,
    );
    expect(empty).toMatchObject({ height: 256, now: 256, topEdge: true });
    expect(
      await obRun(
        run.vaultId,
        async ({ app }) => {
          const close = (
            app.workspace.getLeavesOfType(
              "zotlit-library",
            ) as (WorkspaceLeaf & { view: LibraryView })[]
          )[0]!.view.contentEl.querySelector<HTMLElement>(
            "[data-library-card] [data-library-card-close]",
          );
          return close !== null && close.checkVisibility();
        },
        undefined,
      ),
    ).toBe(true);
    await obRun(
      run.vaultId,
      async ({ app, page }) => {
        const { press, until } = page;
        const el = (
          app.workspace.getLeavesOfType("zotlit-library") as (WorkspaceLeaf & {
            view: LibraryView;
          })[]
        )[0]!.view.contentEl;
        const row = await until(
          "rows",
          () => el.querySelector<HTMLElement>("[data-query-item-row]"),
          20000,
        );
        press(row, "first paper");
      },
      undefined,
    );
    const selected = await cardHeight(
      "Reading Card with a paper under a narrow pane",
      (value) =>
        value.shown &&
        !value.empty &&
        value.height === empty!.height &&
        value.min === 128 &&
        value.max === value.room - 320 &&
        value.stored === null,
    );
    expect(selected!.height).toBe(empty!.height);
    expect(selected).toMatchObject({
      min: 128,
      max: selected!.room - 320,
      stored: null,
    });

    await pressTopEdge(["ArrowUp"]);
    expect(
      await cardHeight(
        "Reading Card one step taller",
        (value) =>
          value.stored === 272 && value.height === 272 && value.now === 272,
      ),
    ).toMatchObject({ height: 272, now: 272, stored: 272 });

    await obRun(
      run.vaultId,
      async ({ app }) => {
        (
          app.workspace.getLeavesOfType("zotlit-library") as (WorkspaceLeaf & {
            view: LibraryView;
          })[]
        )[0]!.view.contentEl
          .querySelector<HTMLElement>(
            "[data-library-card] [data-library-card-height-resizer]",
          )!
          .dispatchEvent(
            new MouseEvent("dblclick", {
              bubbles: true,
              cancelable: true,
              detail: 2,
            }),
          );
      },
      undefined,
    );
    expect(
      await cardHeight(
        "Reading Card back at its default height",
        (value) =>
          value.stored === null && value.height === 256 && value.now === 256,
      ),
    ).toMatchObject({ height: 256, now: 256, stored: null });

    await pressTopEdge(["Home"]);
    expect(
      await cardHeight(
        "Reading Card at its lowest",
        (value) =>
          value.stored === 128 && value.height === 128 && value.now === 128,
      ),
    ).toMatchObject({ height: 128, now: 128 });
    expect(
      await obRun(
        run.vaultId,
        async ({ app }) => {
          const card = (
            app.workspace.getLeavesOfType(
              "zotlit-library",
            ) as (WorkspaceLeaf & { view: LibraryView })[]
          )[0]!.view.contentEl.querySelector<HTMLElement>(
            "[data-library-card]",
          );
          const columns = card!.querySelector<HTMLElement>(
            "[data-library-card-columns]",
          );
          const close = card!.querySelector<HTMLElement>(
            "[data-library-card-close]",
          );
          const before = close!.getBoundingClientRect().top;
          const overflow = columns!.scrollHeight - columns!.clientHeight;
          const from = columns!.scrollTop;
          const scrolled = new Promise((r) =>
            columns!.addEventListener("scroll", r, { once: true }),
          );
          columns!.scrollTop = overflow;
          if (columns!.scrollTop !== from) await scrolled;
          await new Promise((r) => requestAnimationFrame(r));
          return {
            overflows: overflow > 0,
            scrolled: columns!.scrollTop > 0,
            outside: !columns!.contains(close),
            moved: Math.round(close!.getBoundingClientRect().top - before),
            shown: close!.checkVisibility(),
          };
        },
        undefined,
      ),
    ).toEqual({
      overflows: true,
      scrolled: true,
      outside: true,
      moved: 0,
      shown: true,
    });

    await obRun(
      run.vaultId,
      async ({ require }) => {
        require("@electron/remote")
          .getCurrentWindow()
          .setContentSize(1600, 1000);
      },
      undefined,
    );
    expect(
      await obRunUntil(
        run.vaultId,
        async ({ app }) => {
          const el = (
            app.workspace.getLeavesOfType(
              "zotlit-library",
            ) as (WorkspaceLeaf & { view: LibraryView })[]
          )[0]!.view.contentEl;
          const card = el.querySelector<HTMLElement>("[data-library-card]");
          const shell = el
            .querySelector<HTMLElement>("[data-library-shell]")!
            .getBoundingClientRect();
          return {
            wide: shell.width >= 896,
            beside:
              Math.round(card!.getBoundingClientRect().width) <
              Math.round(shell.width),
            topEdge: card!
              .querySelector<HTMLElement>("[data-library-card-height-resizer]")!
              .checkVisibility(),
            edge: card!
              .querySelector<HTMLElement>("[data-library-card-resizer]")!
              .checkVisibility(),
          };
        },
        undefined,
        {
          what: "Reading Card beside a wide list",
          tries: 120,
          ready: (value) =>
            value.wide && value.beside && !value.topEdge && value.edge,
        },
      ),
    ).toEqual({ wide: true, beside: true, topEdge: false, edge: true });
  }, 180000);

  it("closes the Reading Card on a wide pane from its close button or a drag of its edge past the minimum, keeps it closed while the arrow keys move and after a window reload, and turns it on again from the Details button at the width it had, with Zotero closed", async () => {
    const snapshot = await obRun(
      run.vaultId,
      async ({ app, zotlit }) => {
        return {
          layout: JSON.stringify(app.workspace.getLayout()),
          document: (zotlit.services.bridge.runSync(
            zotlit.services.settings.current,
          )["library.document"] ?? null) as StoredLibraryViewDocument | null,
          dismissed: zotlit.services.bridge.runSync(
            zotlit.services.settings.current,
          )["welcome.dismissed"],
          requested: zotlit.services.bridge.runSync(
            zotlit.services.settings.current,
          )["welcome.requested"],
        };
      },
      undefined,
    );
    await using cleanup = new AsyncDisposableStack();
    cleanup.defer(async () => {
      await obRun(
        run.vaultId,
        async ({ app, zotlit }, { snapshot: saved }) => {
          const { settings, bridge } = zotlit.services;
          bridge.runSync(
            settings.update({
              "library.document": saved.document,
              "welcome.dismissed": saved.dismissed,
              "welcome.requested": saved.requested,
            }),
          );
          await bridge.runPromise(settings.flush);
          await app.workspace.changeLayout(JSON.parse(saved.layout));
        },
        { snapshot: snapshot },
      );
    });
    await suite.wideWindow(cleanup);
    const screenshot = async (name: string) => {
      const folder = join(e2eResultsDir(), "screenshots");
      await mkdir(folder, { recursive: true });
      await cli([
        `vault=${run.vaultId}`,
        "dev:screenshot",
        `path=${join(folder, `library-card-close-${name}.png`)}`,
      ]);
    };

    const rowKey = async (index: number) =>
      await obRun(
        run.vaultId,
        async ({ app }, { index }) => {
          return [
            ...(
              app.workspace.getLeavesOfType(
                "zotlit-library",
              ) as (WorkspaceLeaf & { view: LibraryView })[]
            )[0]!.view.contentEl.querySelectorAll<HTMLElement>(
              "[data-query-item-row]",
            ),
          ][index]!.getAttribute("data-query-item-row")!;
        },
        { index: index },
      );

    const drag = (steps: number[], { press = true, release = true } = {}) =>
      obRun(
        run.vaultId,
        async ({ app, page }, { press, steps, release }) => {
          const edge = (
            app.workspace.getLeavesOfType(
              "zotlit-library",
            ) as (WorkspaceLeaf & { view: LibraryView })[]
          )[0]!.view.contentEl.querySelector<HTMLElement>(
            "[data-library-card] [data-library-card-resizer]",
          );
          const r = edge!.getBoundingClientRect();
          page.scratch.libraryCardDrag ??= {
            x: r.left + r.width / 2,
            y: r.top + r.height / 2,
          };
          const { x, y } = page.scratch.libraryCardDrag;
          const fire = (type: string, clientX: number) =>
            edge!.dispatchEvent(
              new PointerEvent(type, {
                bubbles: true,
                cancelable: true,
                pointerId: 7,
                isPrimary: true,
                button: 0,
                buttons: type === "pointerup" ? 0 : 1,
                clientX,
                clientY: y,
              }),
            );
          if (press) fire("pointerdown", x);
          let last = 0;
          for (const step of steps) {
            last = step;
            fire("pointermove", x + step);
            await new Promise((r) => requestAnimationFrame(r));
          }
          if (release) {
            fire("pointerup", x + last);
            delete page.scratch.libraryCardDrag;
          }
          return String(true);
        },
        { press: press, steps: steps, release: release },
      );
    await obRun(
      run.vaultId,
      async ({ app, zotlit, page }, { document }) => {
        const { press, until } = page;
        (
          app.workspace.getLeavesOfType("zotlit-library") as (WorkspaceLeaf & {
            view: LibraryView;
          })[]
        ).forEach((leaf) => leaf.detach());
        const { settings, bridge } = zotlit.services;
        bridge.runSync(
          settings.update({
            "library.document": document,
            "welcome.dismissed": true,
            "welcome.requested": false,
          }),
        );
        await bridge.runPromise(settings.flush);
        app.commands.executeCommandById("zotlit:open-library-view");
        const leaf = (
          app.workspace.getLeavesOfType("zotlit-library") as (WorkspaceLeaf & {
            view: LibraryView;
          })[]
        )[0];
        await app.workspace.revealLeaf(leaf!);
        app.workspace.setActiveLeaf(leaf!, { focus: true });
        const el = leaf!.view.contentEl;
        const row = await until(
          "rows",
          () => el.querySelector<HTMLElement>("[data-query-item-row]"),
          20000,
        );
        press(row, "first paper");
        await until(
          "card",
          () => {
            const card = el.querySelector<HTMLElement>("[data-library-card]");
            return card!.hidden === false && card!.checkVisibility();
          },
          5000,
        );
      },
      { document: { ...MY_LIBRARY_DOCUMENT, cardWidth: 400 } },
    );
    const first = await rowKey(0);
    const second = await rowKey(1);
    const open = await obRunUntil(
      run.vaultId,
      async ({ app, zotlit }) => {
        const view = (
          app.workspace.getLeavesOfType("zotlit-library") as (WorkspaceLeaf & {
            view: LibraryView;
          })[]
        )[0]?.view;
        if (!view?.query) return null;
        await view.query.settled;
        const el = view.contentEl;
        const card = el.querySelector<HTMLElement>("[data-library-card]");
        const doc = zotlit.services.bridge.runSync(
          zotlit.services.settings.current,
        )["library.document"] as StoredLibraryViewDocument | null;
        return {
          phase: view.query.state.getState().phase,
          shown: card!.hidden === false && card!.checkVisibility(),
          width: Math.round(card!.getBoundingClientRect().width),
          list: Math.round(
            el
              .querySelector<HTMLElement>("[data-library-search-row]")!
              .parentElement!.getBoundingClientRect().width,
          ),
          selected: view.selected.key,
          focused:
            activeDocument.activeElement?.getAttribute("data-query-item-row") ??
            null,
          stored: doc?.cardWidth ?? null,
          closed: doc?.cardClosed ?? null,
        };
      },
      undefined,
      {
        what: "Reading Card",
        tries: 120,
        ready: (value) =>
          value !== null &&
          ((shown) =>
            shown.shown &&
            shown.width === 400 &&
            shown.selected === first &&
            shown.closed === null)(value),
      },
    );
    expect(open).toMatchObject({ width: 400, selected: first, closed: null });

    await obRun(
      run.vaultId,
      async ({ app, page }) => {
        const { press } = page;
        press(
          (
            app.workspace.getLeavesOfType(
              "zotlit-library",
            ) as (WorkspaceLeaf & { view: LibraryView })[]
          )[0]!.view.contentEl.querySelector<HTMLElement>(
            "[data-library-card] [data-library-card-close]",
          ),
          "close button",
        );
      },
      undefined,
    );
    const closed = await obRunUntil(
      run.vaultId,
      async ({ app, zotlit }) => {
        const view = (
          app.workspace.getLeavesOfType("zotlit-library") as (WorkspaceLeaf & {
            view: LibraryView;
          })[]
        )[0]?.view;
        if (!view?.query) return null;
        await view.query.settled;
        const el = view.contentEl;
        const card = el.querySelector<HTMLElement>("[data-library-card]");
        const doc = zotlit.services.bridge.runSync(
          zotlit.services.settings.current,
        )["library.document"] as StoredLibraryViewDocument | null;
        return {
          phase: view.query.state.getState().phase,
          shown: card!.hidden === false && card!.checkVisibility(),
          width: Math.round(card!.getBoundingClientRect().width),
          list: Math.round(
            el
              .querySelector<HTMLElement>("[data-library-search-row]")!
              .parentElement!.getBoundingClientRect().width,
          ),
          selected: view.selected.key,
          focused:
            activeDocument.activeElement?.getAttribute("data-query-item-row") ??
            null,
          stored: doc?.cardWidth ?? null,
          closed: doc?.cardClosed ?? null,
        };
      },
      undefined,
      {
        what: "Reading Card",
        tries: 120,
        ready: (value) =>
          value !== null &&
          ((shown) =>
            shown.closed === true &&
            !shown.shown &&
            shown.focused === first &&
            shown.list === open!.list + open!.width)(value),
      },
    );
    expect(closed).toMatchObject({
      shown: false,
      selected: first,
      focused: first,
      stored: 400,
    });
    expect(closed!.list).toBe(open!.list + open!.width);
    await screenshot("wide-closed");

    await obRun(
      run.vaultId,
      async () => {
        activeDocument.activeElement!.dispatchEvent(
          new KeyboardEvent("keydown", {
            key: "ArrowDown",
            bubbles: true,
            cancelable: true,
          }),
        );
      },
      undefined,
    );
    expect(
      await obRunUntil(
        run.vaultId,
        async ({ app, zotlit, page }, { second }) => {
          const view = (
            app.workspace.getLeavesOfType(
              "zotlit-library",
            ) as (WorkspaceLeaf & { view: LibraryView })[]
          )[0]?.view;
          if (!view?.query) return null;
          await view.query.settled;
          const el = view.contentEl;
          const card = el.querySelector<HTMLElement>("[data-library-card]");
          if (view.selected.key === second)
            await page.observeFor(
              300,
              "the closed card stays hidden after the arrow key moves the selection",
            );
          const doc = zotlit.services.bridge.runSync(
            zotlit.services.settings.current,
          )["library.document"] as StoredLibraryViewDocument | null;
          return {
            phase: view.query.state.getState().phase,
            shown: card!.hidden === false && card!.checkVisibility(),
            width: Math.round(card!.getBoundingClientRect().width),
            list: Math.round(
              el
                .querySelector<HTMLElement>("[data-library-search-row]")!
                .parentElement!.getBoundingClientRect().width,
            ),
            selected: view.selected.key,
            focused:
              activeDocument.activeElement?.getAttribute(
                "data-query-item-row",
              ) ?? null,
            stored: doc?.cardWidth ?? null,
            closed: doc?.cardClosed ?? null,
          };
        },
        { second },
        {
          what: "Reading Card",
          tries: 120,
          ready: (value) =>
            value !== null && ((shown) => shown.selected === second)(value),
        },
      ),
    ).toMatchObject({ shown: false, closed: true });

    await reloadWindow();
    expect(
      await obRunUntil(
        run.vaultId,
        async ({ app, zotlit, page }) => {
          const view = (
            app.workspace.getLeavesOfType(
              "zotlit-library",
            ) as (WorkspaceLeaf & { view: LibraryView })[]
          )[0]?.view;
          if (!view?.query) return null;
          await view.query.settled;
          const el = view.contentEl;
          const card = el.querySelector<HTMLElement>("[data-library-card]");
          if (view.query.state.getState().phase === "ready")
            await page.observeFor(
              300,
              "after the reload the closed card stays hidden and no row is selected",
            );
          const doc = zotlit.services.bridge.runSync(
            zotlit.services.settings.current,
          )["library.document"] as StoredLibraryViewDocument | null;
          return {
            phase: view.query.state.getState().phase,
            shown: card!.hidden === false && card!.checkVisibility(),
            width: Math.round(card!.getBoundingClientRect().width),
            list: Math.round(
              el
                .querySelector<HTMLElement>("[data-library-search-row]")!
                .parentElement!.getBoundingClientRect().width,
            ),
            selected: view.selected.key,
            focused:
              activeDocument.activeElement?.getAttribute(
                "data-query-item-row",
              ) ?? null,
            stored: doc?.cardWidth ?? null,
            closed: doc?.cardClosed ?? null,
          };
        },
        undefined,
        {
          what: "Reading Card",
          tries: 120,
          ready: (value) =>
            value !== null && ((shown) => shown.phase === "ready")(value),
        },
      ),
    ).toMatchObject({
      shown: false,
      closed: true,
      stored: 400,
      selected: null,
    });

    await obRun(
      run.vaultId,
      async ({ app, page }) => {
        const { press } = page;
        press(
          (
            app.workspace.getLeavesOfType(
              "zotlit-library",
            ) as (WorkspaceLeaf & {
              view: LibraryView;
            })[]
          )[0]!.view.contentEl.querySelector<HTMLElement>(
            "[data-library-details-toggle]",
          ),
          "Details",
        );
      },
      undefined,
    );
    expect(
      await obRunUntil(
        run.vaultId,
        async ({ app, zotlit }) => {
          const view = (
            app.workspace.getLeavesOfType(
              "zotlit-library",
            ) as (WorkspaceLeaf & { view: LibraryView })[]
          )[0]?.view;
          if (!view?.query) return null;
          await view.query.settled;
          const el = view.contentEl;
          const card = el.querySelector<HTMLElement>("[data-library-card]");
          const doc = zotlit.services.bridge.runSync(
            zotlit.services.settings.current,
          )["library.document"] as StoredLibraryViewDocument | null;
          return {
            phase: view.query.state.getState().phase,
            shown: card!.hidden === false && card!.checkVisibility(),
            width: Math.round(card!.getBoundingClientRect().width),
            list: Math.round(
              el
                .querySelector<HTMLElement>("[data-library-search-row]")!
                .parentElement!.getBoundingClientRect().width,
            ),
            selected: view.selected.key,
            focused:
              activeDocument.activeElement?.getAttribute(
                "data-query-item-row",
              ) ?? null,
            stored: doc?.cardWidth ?? null,
            closed: doc?.cardClosed ?? null,
          };
        },
        undefined,
        {
          what: "Reading Card",
          tries: 120,
          ready: (value) =>
            value !== null &&
            ((shown) =>
              shown.shown && shown.width === 400 && shown.closed === null)(
              value,
            ),
        },
      ),
    ).toMatchObject({
      width: 400,
      closed: null,
    });
    await obRun(
      run.vaultId,
      async ({ app, page }, { rowKey }) => {
        const { press, until } = page;
        const el = (
          app.workspace.getLeavesOfType("zotlit-library") as (WorkspaceLeaf & {
            view: LibraryView;
          })[]
        )[0]!.view.contentEl;
        const row = el.querySelector<HTMLElement>(
          `[data-query-item-row="${rowKey}"]`,
        );
        press(row, "second paper");
        await until("second paper selected", () =>
          row!.hasAttribute("data-selected"),
        );
      },
      { rowKey: second },
    );

    await drag([100, 200, 300], { release: false });
    expect(
      await obRunUntil(
        run.vaultId,
        async ({ app, zotlit, page }) => {
          const view = (
            app.workspace.getLeavesOfType(
              "zotlit-library",
            ) as (WorkspaceLeaf & { view: LibraryView })[]
          )[0]?.view;
          if (!view?.query) return null;
          await view.query.settled;
          const el = view.contentEl;
          const card = el.querySelector<HTMLElement>("[data-library-card]");
          if (!(card!.hidden === false && card!.checkVisibility()))
            await page.observeFor(
              300,
              "a drag past the collapse point writes no closed state and no width before the release",
            );
          const doc = zotlit.services.bridge.runSync(
            zotlit.services.settings.current,
          )["library.document"] as StoredLibraryViewDocument | null;
          return {
            phase: view.query.state.getState().phase,
            shown: card!.hidden === false && card!.checkVisibility(),
            width: Math.round(card!.getBoundingClientRect().width),
            list: Math.round(
              el
                .querySelector<HTMLElement>("[data-library-search-row]")!
                .parentElement!.getBoundingClientRect().width,
            ),
            selected: view.selected.key,
            focused:
              activeDocument.activeElement?.getAttribute(
                "data-query-item-row",
              ) ?? null,
            stored: doc?.cardWidth ?? null,
            closed: doc?.cardClosed ?? null,
          };
        },
        undefined,
        {
          what: "Reading Card",
          tries: 120,
          ready: (value) => value !== null && ((shown) => !shown.shown)(value),
        },
      ),
    ).toMatchObject({
      closed: null,
      stored: 400,
    });
    await screenshot("mid-drag-collapsed");
    await drag([200], { press: false, release: false });
    expect(
      await obRunUntil(
        run.vaultId,
        async ({ app, zotlit }) => {
          const view = (
            app.workspace.getLeavesOfType(
              "zotlit-library",
            ) as (WorkspaceLeaf & { view: LibraryView })[]
          )[0]?.view;
          if (!view?.query) return null;
          await view.query.settled;
          const el = view.contentEl;
          const card = el.querySelector<HTMLElement>("[data-library-card]");
          const doc = zotlit.services.bridge.runSync(
            zotlit.services.settings.current,
          )["library.document"] as StoredLibraryViewDocument | null;
          return {
            phase: view.query.state.getState().phase,
            shown: card!.hidden === false && card!.checkVisibility(),
            width: Math.round(card!.getBoundingClientRect().width),
            list: Math.round(
              el
                .querySelector<HTMLElement>("[data-library-search-row]")!
                .parentElement!.getBoundingClientRect().width,
            ),
            selected: view.selected.key,
            focused:
              activeDocument.activeElement?.getAttribute(
                "data-query-item-row",
              ) ?? null,
            stored: doc?.cardWidth ?? null,
            closed: doc?.cardClosed ?? null,
          };
        },
        undefined,
        {
          what: "Reading Card",
          tries: 120,
          ready: (value) =>
            value !== null &&
            ((shown) => shown.shown && shown.width === 288)(value),
        },
      ),
    ).toMatchObject({
      width: 288,
    });
    await drag([300], { press: false });
    expect(
      await obRunUntil(
        run.vaultId,
        async ({ app, zotlit }) => {
          const view = (
            app.workspace.getLeavesOfType(
              "zotlit-library",
            ) as (WorkspaceLeaf & { view: LibraryView })[]
          )[0]?.view;
          if (!view?.query) return null;
          await view.query.settled;
          const el = view.contentEl;
          const card = el.querySelector<HTMLElement>("[data-library-card]");
          const doc = zotlit.services.bridge.runSync(
            zotlit.services.settings.current,
          )["library.document"] as StoredLibraryViewDocument | null;
          return {
            phase: view.query.state.getState().phase,
            shown: card!.hidden === false && card!.checkVisibility(),
            width: Math.round(card!.getBoundingClientRect().width),
            list: Math.round(
              el
                .querySelector<HTMLElement>("[data-library-search-row]")!
                .parentElement!.getBoundingClientRect().width,
            ),
            selected: view.selected.key,
            focused:
              activeDocument.activeElement?.getAttribute(
                "data-query-item-row",
              ) ?? null,
            stored: doc?.cardWidth ?? null,
            closed: doc?.cardClosed ?? null,
          };
        },
        undefined,
        {
          what: "Reading Card",
          tries: 120,
          ready: (value) =>
            value !== null &&
            ((shown) =>
              shown.closed === true &&
              !shown.shown &&
              shown.focused === second)(value),
        },
      ),
    ).toMatchObject({
      shown: false,
      stored: 400,
      focused: second,
    });
    await obRun(
      run.vaultId,
      async ({ app, page }) => {
        const { press } = page;
        press(
          (
            app.workspace.getLeavesOfType(
              "zotlit-library",
            ) as (WorkspaceLeaf & {
              view: LibraryView;
            })[]
          )[0]!.view.contentEl.querySelector<HTMLElement>(
            "[data-library-details-toggle]",
          ),
          "Details",
        );
      },
      undefined,
    );
    expect(
      await obRunUntil(
        run.vaultId,
        async ({ app, zotlit }) => {
          const view = (
            app.workspace.getLeavesOfType(
              "zotlit-library",
            ) as (WorkspaceLeaf & { view: LibraryView })[]
          )[0]?.view;
          if (!view?.query) return null;
          await view.query.settled;
          const el = view.contentEl;
          const card = el.querySelector<HTMLElement>("[data-library-card]");
          const doc = zotlit.services.bridge.runSync(
            zotlit.services.settings.current,
          )["library.document"] as StoredLibraryViewDocument | null;
          return {
            phase: view.query.state.getState().phase,
            shown: card!.hidden === false && card!.checkVisibility(),
            width: Math.round(card!.getBoundingClientRect().width),
            list: Math.round(
              el
                .querySelector<HTMLElement>("[data-library-search-row]")!
                .parentElement!.getBoundingClientRect().width,
            ),
            selected: view.selected.key,
            focused:
              activeDocument.activeElement?.getAttribute(
                "data-query-item-row",
              ) ?? null,
            stored: doc?.cardWidth ?? null,
            closed: doc?.cardClosed ?? null,
          };
        },
        undefined,
        {
          what: "Reading Card",
          tries: 120,
          ready: (value) =>
            value !== null &&
            ((shown) =>
              shown.shown && shown.width === 400 && shown.closed === null)(
              value,
            ),
        },
      ),
    ).toMatchObject({
      width: 400,
      closed: null,
    });

    await drag([100, 200, 300], { release: false });
    await obRunUntil(
      run.vaultId,
      async ({ app, zotlit }) => {
        const view = (
          app.workspace.getLeavesOfType("zotlit-library") as (WorkspaceLeaf & {
            view: LibraryView;
          })[]
        )[0]?.view;
        if (!view?.query) return null;
        await view.query.settled;
        const el = view.contentEl;
        const card = el.querySelector<HTMLElement>("[data-library-card]");
        const doc = zotlit.services.bridge.runSync(
          zotlit.services.settings.current,
        )["library.document"] as StoredLibraryViewDocument | null;
        return {
          phase: view.query.state.getState().phase,
          shown: card!.hidden === false && card!.checkVisibility(),
          width: Math.round(card!.getBoundingClientRect().width),
          list: Math.round(
            el
              .querySelector<HTMLElement>("[data-library-search-row]")!
              .parentElement!.getBoundingClientRect().width,
          ),
          selected: view.selected.key,
          focused:
            activeDocument.activeElement?.getAttribute("data-query-item-row") ??
            null,
          stored: doc?.cardWidth ?? null,
          closed: doc?.cardClosed ?? null,
        };
      },
      undefined,
      {
        what: "Reading Card",
        tries: 120,
        ready: (value) => value !== null && ((shown) => !shown.shown)(value),
      },
    );
    await obRun(
      run.vaultId,
      async ({ page }) => {
        activeDocument.body.dispatchEvent(
          new KeyboardEvent("keydown", {
            key: "Escape",
            bubbles: true,
            cancelable: true,
          }),
        );
        delete page.scratch.libraryCardDrag;
      },
      undefined,
    );
    expect(
      await obRunUntil(
        run.vaultId,
        async ({ app, zotlit, page }) => {
          const view = (
            app.workspace.getLeavesOfType(
              "zotlit-library",
            ) as (WorkspaceLeaf & { view: LibraryView })[]
          )[0]?.view;
          if (!view?.query) return null;
          await view.query.settled;
          const el = view.contentEl;
          const card = el.querySelector<HTMLElement>("[data-library-card]");
          if (card!.hidden === false && card!.checkVisibility())
            await page.observeFor(
              300,
              "after Escape cancels the drag, the card writes no closed state and keeps its stored width",
            );
          const doc = zotlit.services.bridge.runSync(
            zotlit.services.settings.current,
          )["library.document"] as StoredLibraryViewDocument | null;
          return {
            phase: view.query.state.getState().phase,
            shown: card!.hidden === false && card!.checkVisibility(),
            width: Math.round(card!.getBoundingClientRect().width),
            list: Math.round(
              el
                .querySelector<HTMLElement>("[data-library-search-row]")!
                .parentElement!.getBoundingClientRect().width,
            ),
            selected: view.selected.key,
            focused:
              activeDocument.activeElement?.getAttribute(
                "data-query-item-row",
              ) ?? null,
            stored: doc?.cardWidth ?? null,
            closed: doc?.cardClosed ?? null,
          };
        },
        undefined,
        {
          what: "Reading Card",
          tries: 120,
          ready: (value) =>
            value !== null &&
            ((shown) => shown.shown && shown.width === 400)(value),
        },
      ),
    ).toMatchObject({
      width: 400,
      stored: 400,
      closed: null,
    });
  });

  it("draws My Library as two-line Papers with the seeded Literature Notes and Attachment kinds and Sort and Save as query file in its heading, and expands a paper into its seeded Attachments, Child Notes and Annotations that open their targets, with Zotero closed", async () => {
    const layout = await obRun(
      run.vaultId,
      async ({ app }) => {
        return JSON.stringify(app.workspace.getLayout());
      },
      undefined,
    );
    const stored = await obRun(
      run.vaultId,
      async ({ zotlit }) => {
        return zotlit.services.bridge.runSync(zotlit.services.settings.current)[
          "library.document"
        ] as StoredLibraryViewDocument | null;
      },
      undefined,
    );
    await using cleanup = new AsyncDisposableStack();
    cleanup.defer(async () => {
      await obRun(
        run.vaultId,
        async ({ app, zotlit }, { stored, layout }) => {
          const { settings, bridge } = zotlit.services;
          bridge.runSync(settings.update({ "library.document": stored }));
          await bridge.runPromise(settings.flush);
          await app.workspace.changeLayout(JSON.parse(layout));
        },
        { stored: stored, layout: layout },
      );
    });
    await obRun(
      run.vaultId,
      async ({ app, zotlit }, { myLibraryDocument }) => {
        (
          app.workspace.getLeavesOfType("zotlit-library") as (WorkspaceLeaf & {
            view: LibraryView;
          })[]
        ).forEach((leaf) => leaf.detach());
        const { settings, bridge } = zotlit.services;
        bridge.runSync(
          settings.update({ "library.document": myLibraryDocument }),
        );
        await bridge.runPromise(settings.flush);
      },
      { myLibraryDocument: MY_LIBRARY_DOCUMENT },
    );

    interface Paper {
      key: string;
      title: string | null;
      meta: string | null;
      lines: number;
      attachment: string | null;
      note: boolean;
      children: [string, string | null][];
    }
    interface Papers {
      phase: string;
      layout: string | null;
      toolbar: (string | null)[];
      count: string | null;
      papers: Paper[];
      tableRows: number;
    }

    const userLibrary = LIBRARIES.find(({ type }) => type === "user")!;
    const personal = ITEMS.filter(
      ({ libraryID }) => libraryID === userLibrary.libraryID,
    );
    const attachmentsOf = (item: FixtureItem) =>
      ATTACHMENTS.filter(({ parentItemID }) => parentItemID === item.itemID);
    const kindOf = ({ linkMode, contentType }: (typeof ATTACHMENTS)[number]) =>
      linkMode === "linked_url"
        ? "web"
        : (
            {
              "application/pdf": "pdf",
              "application/epub+zip": "epub",
              "text/html": "web",
            } as Record<string, string>
          )[contentType];
    const expected = (item: FixtureItem) => {
      const kinds = new Set(attachmentsOf(item).map(kindOf));
      const note = !DEMO_ITEMS.includes(item);
      return {
        key: item.key,
        title: item.title,
        attachment:
          ["pdf", "epub", "web"].find((kind) => kinds.has(kind)) ?? null,
        note,
      };
    };

    await obRun(
      run.vaultId,
      async ({ app }) => {
        app.commands.executeCommandById("zotlit:open-library-view");
      },
      undefined,
    );
    const opened = await obRunUntil(
      run.vaultId,
      async ({ app }) => {
        const view = (
          app.workspace.getLeavesOfType("zotlit-library") as (WorkspaceLeaf & {
            view: LibraryView;
          })[]
        )[0]?.view;
        if (!view?.query) return null;
        await view.query.settled;
        const el = view.contentEl;
        const state = view.query.state.getState();
        const text = (n: Element, s: string) =>
          n.querySelector<HTMLElement>(s)?.textContent ?? null;
        return {
          phase: state.phase,
          layout:
            el
              .querySelector<HTMLElement>("[data-query-layout]")
              ?.getAttribute("data-query-layout") ?? null,
          toolbar: [
            ...el.querySelectorAll<HTMLElement>('[role="toolbar"] > button'),
          ].map(
            (n) =>
              n.getAttribute("data-query-toolbar") ??
              [...n.attributes]
                .map((a) => a.name)
                .find((a) => a.startsWith("data-query-")) ??
              null,
          ),
          count:
            el
              .querySelector<HTMLElement>("[data-query-count]")
              ?.getAttribute("data-query-count") ?? null,
          papers: [
            ...el.querySelectorAll<HTMLElement>("[data-query-papers-row]"),
          ].map((n) => ({
            key: n.getAttribute("data-query-papers-row")!,
            title: text(n, "[data-query-papers-title]"),
            meta: text(n, "[data-query-papers-meta]"),
            lines: n.querySelector<HTMLElement>("[data-query-papers-title]")!
              .parentElement!.childElementCount,
            attachment:
              n
                .querySelector<HTMLElement>("[data-query-papers-attachment]")
                ?.getAttribute("data-query-papers-attachment") ?? null,
            note:
              n.querySelector<HTMLElement>("[data-query-papers-note]") !== null,
            children: [
              ...n.querySelectorAll<HTMLElement>("[data-query-papers-child]"),
            ].map(
              (c) =>
                [
                  c.getAttribute("data-query-papers-child")!,
                  c.getAttribute("data-query-key")!,
                ] as [string, string | null],
            ),
          })),
          tableRows: el.querySelectorAll<HTMLElement>(
            'tr[data-query-table-row="item"]',
          ).length,
        };
      },
      undefined,
      {
        what: "Library View",
        tries: 120,
        ready: (value) =>
          value !== null &&
          ((papers) =>
            papers.phase === "ready" &&
            papers.count !== null &&
            papers.papers.length === Number(papers.count))(value),
      },
    );
    expect(opened).toMatchObject({
      layout: "papers",
      toolbar: ["sort", "data-query-save-as"],
      count: String(personal.length),
    });
    expect(
      opened!.papers
        .map(({ key, title, attachment, note }) => ({
          key,
          title,
          attachment,
          note,
        }))
        .toSorted((a, b) => a.key.localeCompare(b.key)),
    ).toEqual(
      personal.map(expected).toSorted((a, b) => a.key.localeCompare(b.key)),
    );
    expect(opened!.papers.every(({ lines }) => lines <= 2)).toBe(true);
    const missing = personal.flatMap((item) => {
      const meta = opened!.papers.find(({ key }) => key === item.key)!.meta;
      return [
        item.creators[0]?.lastName,
        item.date.slice(0, 4),
        item.venue ?? item.publisher,
      ]
        .filter((part) => part !== undefined)
        .filter((part) => !meta?.includes(part))
        .map((part) => [item.key, part]);
    });
    expect(missing).toEqual([]);

    const paper = annotationItem;
    const pdf = annotationAttachment;
    const live = NOTES.filter(
      (note) => note.parentItemID === paper.itemID && !note.trashed,
    );

    await obRun(
      run.vaultId,
      async ({ app, page }, { paperKey }) => {
        const { press } = page;
        const leaf = (
          app.workspace.getLeavesOfType("zotlit-library") as (WorkspaceLeaf & {
            view: LibraryView;
          })[]
        )[0];
        await app.workspace.revealLeaf(leaf!);
        const el = leaf!.view.contentEl;
        press(
          el.querySelector<HTMLElement>(
            `[data-query-expand="item:${paperKey}"]`,
          ),
          "expand paper",
        );
      },
      { paperKey: paper.key },
    );
    const childrenOf = (papers: Papers) =>
      papers.papers.find(({ key }) => key === paper.key)!.children;
    const expanded = await obRunUntil(
      run.vaultId,
      async ({ app }) => {
        const view = (
          app.workspace.getLeavesOfType("zotlit-library") as (WorkspaceLeaf & {
            view: LibraryView;
          })[]
        )[0]?.view;
        if (!view?.query) return null;
        await view.query.settled;
        const el = view.contentEl;
        const state = view.query.state.getState();
        const text = (n: Element, s: string) =>
          n.querySelector<HTMLElement>(s)?.textContent ?? null;
        return {
          phase: state.phase,
          layout:
            el
              .querySelector<HTMLElement>("[data-query-layout]")
              ?.getAttribute("data-query-layout") ?? null,
          toolbar: [
            ...el.querySelectorAll<HTMLElement>('[role="toolbar"] > button'),
          ].map(
            (n) =>
              n.getAttribute("data-query-toolbar") ??
              [...n.attributes]
                .map((a) => a.name)
                .find((a) => a.startsWith("data-query-")) ??
              null,
          ),
          count:
            el
              .querySelector<HTMLElement>("[data-query-count]")
              ?.getAttribute("data-query-count") ?? null,
          papers: [
            ...el.querySelectorAll<HTMLElement>("[data-query-papers-row]"),
          ].map((n) => ({
            key: n.getAttribute("data-query-papers-row")!,
            title: text(n, "[data-query-papers-title]"),
            meta: text(n, "[data-query-papers-meta]"),
            lines: n.querySelector<HTMLElement>("[data-query-papers-title]")!
              .parentElement!.childElementCount,
            attachment:
              n
                .querySelector<HTMLElement>("[data-query-papers-attachment]")
                ?.getAttribute("data-query-papers-attachment") ?? null,
            note:
              n.querySelector<HTMLElement>("[data-query-papers-note]") !== null,
            children: [
              ...n.querySelectorAll<HTMLElement>("[data-query-papers-child]"),
            ].map(
              (c) =>
                [
                  c.getAttribute("data-query-papers-child")!,
                  c.getAttribute("data-query-key")!,
                ] as [string, string | null],
            ),
          })),
          tableRows: el.querySelectorAll<HTMLElement>(
            'tr[data-query-table-row="item"]',
          ).length,
        };
      },
      undefined,
      {
        what: "Library View",
        tries: 120,
        ready: (value) =>
          value !== null &&
          ((papers) =>
            childrenOf(papers).filter(([kind]) => kind === "attachment")
              .length === attachmentsOf(paper).length)(value),
      },
    );
    expect(childrenOf(expanded!).at(-1)?.[0]).toBe("literature-note");
    expect(
      childrenOf(expanded!)
        .filter(([kind]) => kind === "attachment")
        .map(([, key]) => key)
        .toSorted((a, b) => String(a).localeCompare(String(b))),
    ).toEqual(
      attachmentsOf(paper)
        .map(({ key }) => key)
        .toSorted((a, b) => a.localeCompare(b)),
    );
    expect(
      childrenOf(expanded!)
        .filter(([kind]) => kind === "note")
        .map(([, key]) => key),
    ).toEqual(live.map(({ key }) => key));
    await obRun(
      run.vaultId,
      async ({ app, page }, { pdfKey }) => {
        const { press } = page;
        const leaf = (
          app.workspace.getLeavesOfType("zotlit-library") as (WorkspaceLeaf & {
            view: LibraryView;
          })[]
        )[0];
        await app.workspace.revealLeaf(leaf!);
        const el = leaf!.view.contentEl;
        press(
          el.querySelector<HTMLElement>(
            `[data-query-expand="attachment:${pdfKey}"]`,
          ),
          "expand PDF",
        );
      },
      { pdfKey: pdf.key },
    );
    const pdfAnnotations = ANNOTATIONS.filter(
      ({ parentItemID }) => parentItemID === pdf.itemID,
    );
    const withAnnotations = await obRunUntil(
      run.vaultId,
      async ({ app }) => {
        const view = (
          app.workspace.getLeavesOfType("zotlit-library") as (WorkspaceLeaf & {
            view: LibraryView;
          })[]
        )[0]?.view;
        if (!view?.query) return null;
        await view.query.settled;
        const el = view.contentEl;
        const state = view.query.state.getState();
        const text = (n: Element, s: string) =>
          n.querySelector<HTMLElement>(s)?.textContent ?? null;
        return {
          phase: state.phase,
          layout:
            el
              .querySelector<HTMLElement>("[data-query-layout]")
              ?.getAttribute("data-query-layout") ?? null,
          toolbar: [
            ...el.querySelectorAll<HTMLElement>('[role="toolbar"] > button'),
          ].map(
            (n) =>
              n.getAttribute("data-query-toolbar") ??
              [...n.attributes]
                .map((a) => a.name)
                .find((a) => a.startsWith("data-query-")) ??
              null,
          ),
          count:
            el
              .querySelector<HTMLElement>("[data-query-count]")
              ?.getAttribute("data-query-count") ?? null,
          papers: [
            ...el.querySelectorAll<HTMLElement>("[data-query-papers-row]"),
          ].map((n) => ({
            key: n.getAttribute("data-query-papers-row")!,
            title: text(n, "[data-query-papers-title]"),
            meta: text(n, "[data-query-papers-meta]"),
            lines: n.querySelector<HTMLElement>("[data-query-papers-title]")!
              .parentElement!.childElementCount,
            attachment:
              n
                .querySelector<HTMLElement>("[data-query-papers-attachment]")
                ?.getAttribute("data-query-papers-attachment") ?? null,
            note:
              n.querySelector<HTMLElement>("[data-query-papers-note]") !== null,
            children: [
              ...n.querySelectorAll<HTMLElement>("[data-query-papers-child]"),
            ].map(
              (c) =>
                [
                  c.getAttribute("data-query-papers-child")!,
                  c.getAttribute("data-query-key")!,
                ] as [string, string | null],
            ),
          })),
          tableRows: el.querySelectorAll<HTMLElement>(
            'tr[data-query-table-row="item"]',
          ).length,
        };
      },
      undefined,
      {
        what: "Library View",
        tries: 120,
        ready: (value) =>
          value !== null &&
          ((papers) =>
            childrenOf(papers).filter(([kind]) => kind === "annotation")
              .length === pdfAnnotations.length)(value),
      },
    );
    expect(
      childrenOf(withAnnotations!)
        .filter(([kind]) => kind === "annotation")
        .map(([, key]) => key)
        .toSorted((a, b) => String(a).localeCompare(String(b))),
    ).toEqual(
      pdfAnnotations
        .map(({ key }) => key)
        .toSorted((a, b) => a.localeCompare(b)),
    );

    const pdfName = pdf.path!.split("/").pop()!;
    expect(
      await obRun(
        run.vaultId,
        async ({ app, page }, { paperKey, attachment, pdfKey, pdfname }) => {
          const { press, until } = page;
          const leaf = (
            app.workspace.getLeavesOfType(
              "zotlit-library",
            ) as (WorkspaceLeaf & { view: LibraryView })[]
          )[0];
          await app.workspace.revealLeaf(leaf!);
          const el = leaf!.view.contentEl;
          press(
            el.querySelector<HTMLElement>(
              `[data-query-papers-row="${paperKey}"] [data-query-papers-child="${attachment}"][data-query-key="${pdfKey}"] a`,
            ),
            "PDF link",
          );
          return (
            (await until(
              "the PDF opens",
              () =>
                (
                  app.workspace.getLeavesOfType(
                    page.reader.viewType,
                  ) as (WorkspaceLeaf & {
                    view: PagePdfReaderView;
                  })[]
                ).find((l) => l.view.file?.name === pdfname),
              10000,
            )) != null
          );
        },
        {
          paperKey: paper.key,
          attachment: "attachment",
          pdfKey: pdf.key,
          pdfname: pdfName,
        },
      ),
    ).toBe(true);
    const anchored = pdfAnnotations.find(
      (annotation) => "pageIndex" in annotation.position,
    )!;
    expect(
      await obRun(
        run.vaultId,
        async ({ app, page }, { paperKeyInput, anchoredKey }) => {
          const leaf = app.workspace.getLeavesOfType("zotlit-library")[0]!;
          await app.workspace.revealLeaf(leaf);
          const el = (leaf.view as LibraryView).contentEl;
          return await page.annotationOpenSubpath(() => {
            const link = el.querySelector<HTMLElement>(
              `[data-query-papers-row="${paperKeyInput}"] [data-query-papers-child="annotation"][data-query-key="${anchoredKey}"] a`,
            )!;
            link.dispatchEvent(
              new (
                link.ownerDocument.defaultView as Window & typeof globalThis
              ).MouseEvent("auxclick", {
                bubbles: true,
                cancelable: true,
                button: 1,
              }),
            );
          });
        },
        { paperKeyInput: paper.key, anchoredKey: anchored.key },
      ),
    ).toEqual(
      annotationOpenKeys({
        page: (anchored.position as { pageIndex: number }).pageIndex + 1,
        annotation: anchored.key,
        attachment: pdf.key,
      }),
    );

    expect(
      await obRun(
        run.vaultId,
        async ({ app, page }, { paperKey }) => {
          const { press, until } = page;
          const leaf = (
            app.workspace.getLeavesOfType(
              "zotlit-library",
            ) as (WorkspaceLeaf & { view: LibraryView })[]
          )[0];
          await app.workspace.revealLeaf(leaf!);
          const el = leaf!.view.contentEl;
          const link = el.querySelector<HTMLElement>(
            `[data-query-papers-row="${paperKey}"] [data-query-papers-child="literature-note"] [data-query-note]`,
          );
          press(link, "Literature Note link");
          const path = link!.getAttribute("data-query-note");
          return (
            (await until(
              "the Literature Note opens",
              () =>
                (
                  app.workspace.getLeavesOfType(
                    "markdown",
                  ) as (WorkspaceLeaf & {
                    view: MarkdownView;
                  })[]
                ).find((l) => l.view.file?.path === path),
              10000,
            )) != null
          );
        },
        { paperKey: paper.key },
      ),
    ).toBe(true);

    const noted = ITEMS.find(({ itemID }) => itemID === 1)!;
    const notes = NOTES.filter(
      (note) => note.parentItemID === noted.itemID && !note.trashed,
    );
    expect(notes.length, "the Fixture Item has a live Child Note").toBe(1);
    await obRun(
      run.vaultId,
      async ({ app, page }, { notedKey }) => {
        const { press } = page;
        const leaf = (
          app.workspace.getLeavesOfType("zotlit-library") as (WorkspaceLeaf & {
            view: LibraryView;
          })[]
        )[0];
        await app.workspace.revealLeaf(leaf!);
        const el = leaf!.view.contentEl;
        press(
          el.querySelector<HTMLElement>(
            `[data-query-expand="item:${notedKey}"]`,
          ),
          "expand noted paper",
        );
      },
      { notedKey: noted.key },
    );
    const withNotes = await obRunUntil(
      run.vaultId,
      async ({ app }) => {
        const view = (
          app.workspace.getLeavesOfType("zotlit-library") as (WorkspaceLeaf & {
            view: LibraryView;
          })[]
        )[0]?.view;
        if (!view?.query) return null;
        await view.query.settled;
        const el = view.contentEl;
        const state = view.query.state.getState();
        const text = (n: Element, s: string) =>
          n.querySelector<HTMLElement>(s)?.textContent ?? null;
        return {
          phase: state.phase,
          layout:
            el
              .querySelector<HTMLElement>("[data-query-layout]")
              ?.getAttribute("data-query-layout") ?? null,
          toolbar: [
            ...el.querySelectorAll<HTMLElement>('[role="toolbar"] > button'),
          ].map(
            (n) =>
              n.getAttribute("data-query-toolbar") ??
              [...n.attributes]
                .map((a) => a.name)
                .find((a) => a.startsWith("data-query-")) ??
              null,
          ),
          count:
            el
              .querySelector<HTMLElement>("[data-query-count]")
              ?.getAttribute("data-query-count") ?? null,
          papers: [
            ...el.querySelectorAll<HTMLElement>("[data-query-papers-row]"),
          ].map((n) => ({
            key: n.getAttribute("data-query-papers-row")!,
            title: text(n, "[data-query-papers-title]"),
            meta: text(n, "[data-query-papers-meta]"),
            lines: n.querySelector<HTMLElement>("[data-query-papers-title]")!
              .parentElement!.childElementCount,
            attachment:
              n
                .querySelector<HTMLElement>("[data-query-papers-attachment]")
                ?.getAttribute("data-query-papers-attachment") ?? null,
            note:
              n.querySelector<HTMLElement>("[data-query-papers-note]") !== null,
            children: [
              ...n.querySelectorAll<HTMLElement>("[data-query-papers-child]"),
            ].map(
              (c) =>
                [
                  c.getAttribute("data-query-papers-child")!,
                  c.getAttribute("data-query-key")!,
                ] as [string, string | null],
            ),
          })),
          tableRows: el.querySelectorAll<HTMLElement>(
            'tr[data-query-table-row="item"]',
          ).length,
        };
      },
      undefined,
      {
        what: "Library View",
        tries: 120,
        ready: (value) =>
          value !== null &&
          ((papers) =>
            papers.papers
              .find(({ key }) => key === noted.key)!
              .children.filter(([kind]) => kind === "note").length ===
            notes.length)(value),
      },
    );
    expect(
      withNotes!.papers
        .find(({ key }) => key === noted.key)!
        .children.filter(([kind]) => kind === "note")
        .map(([, key]) => key),
    ).toEqual(notes.map(({ key }) => key));
    expect(
      await obRun(
        run.vaultId,
        async ({ app, page }, { notedKey, key }) => {
          const { press, until } = page;
          const leaf = (
            app.workspace.getLeavesOfType(
              "zotlit-library",
            ) as (WorkspaceLeaf & { view: LibraryView })[]
          )[0];
          await app.workspace.revealLeaf(leaf!);
          const el = leaf!.view.contentEl;
          const native = window.open;
          let opened: string | null = null;
          window.open = (url) => {
            opened = String(url);
            return null;
          };
          try {
            press(
              el.querySelector<HTMLElement>(
                `[data-query-papers-row="${notedKey}"] [data-query-papers-child="note"][data-query-key="${key}"] a`,
              ),
              "Child Note link",
            );
            return await until("Zotero shows the note", () => opened, 10000);
          } finally {
            window.open = native;
          }
        },
        { notedKey: noted.key, key: notes[0]!.key },
      ),
    ).toBe(`zotero://select/library/items/${notes[0]!.key}`);
  }, 180000);

  it("scrolls the Library View's rows alone, under a search box and a heading that stay put, keeps each row's trailing icons clear of the scrollbar, and keeps a row the arrow keys select in view under them, on a wide and a narrow pane", async () => {
    const snapshot = await obRun(
      run.vaultId,
      async ({ app, zotlit }) => {
        return {
          layout: JSON.stringify(app.workspace.getLayout()),
          document: (zotlit.services.bridge.runSync(
            zotlit.services.settings.current,
          )["library.document"] ?? null) as StoredLibraryViewDocument | null,
        };
      },
      undefined,
    );
    await using cleanup = new AsyncDisposableStack();
    cleanup.defer(async () => {
      await obRun(
        run.vaultId,
        async ({ app, zotlit }, { snapshot: saved }) => {
          const { settings, bridge } = zotlit.services;
          bridge.runSync(
            settings.update({ "library.document": saved.document }),
          );
          await bridge.runPromise(settings.flush);
          await app.workspace.changeLayout(JSON.parse(saved.layout));
        },
        { snapshot: snapshot },
      );
    });
    await suite.wideWindow(cleanup);
    await obRun(
      run.vaultId,
      async ({ app, zotlit, page }, { myLibraryDocument }) => {
        const { until } = page;
        (
          app.workspace.getLeavesOfType("zotlit-library") as (WorkspaceLeaf & {
            view: LibraryView;
          })[]
        ).forEach((leaf) => leaf.detach());
        const { settings, bridge } = zotlit.services;
        bridge.runSync(
          settings.update({ "library.document": myLibraryDocument }),
        );
        await bridge.runPromise(settings.flush);
        app.commands.executeCommandById("zotlit:open-library-view");
        await until(
          "library",
          () =>
            (
              app.workspace.getLeavesOfType(
                "zotlit-library",
              ) as (WorkspaceLeaf & { view: LibraryView })[]
            )[0],
        );
      },
      { myLibraryDocument: MY_LIBRARY_DOCUMENT },
    );

    interface Pane {
      overflows: boolean;
      scrolled: number;
      tops: { before: number[]; after: number[] };
      icon: { toClient: number; toEdge: number };
      scrollbar: number;
      moved: {
        up: { selected: boolean; inList: boolean; underToolbar: boolean };
        down: { selected: boolean; inList: boolean; underToolbar: boolean };
      };
    }
    const measure = async (width: number): Promise<Pane> =>
      await obRun(
        run.vaultId,
        async ({ app, page }, { widthInput }) => {
          const { until } = page;
          const leaf = (
            app.workspace.getLeavesOfType(
              "zotlit-library",
            ) as (WorkspaceLeaf & { view: LibraryView })[]
          )[0];
          await app.workspace.revealLeaf(leaf!);
          app.workspace.setActiveLeaf(leaf!, { focus: true });
          await leaf!.view.query.settled;
          const el = leaf!.view.contentEl;
          const width = el.style.width;
          el.style.width = `${widthInput}px`;
          try {
            await until(
              "rows",
              () =>
                el.querySelectorAll<HTMLElement>("[data-query-papers-row]")
                  .length > 10,
              10000,
            );
            const list = el.querySelector<HTMLElement>("[data-query-layout]");
            await until(
              "list overflows",
              () => list!.scrollHeight > list!.clientHeight,
            );
            const scrollList = async (top: number) => {
              const from = list!.scrollTop;
              const scrolled = new Promise((r) =>
                list!.addEventListener("scroll", r, { once: true }),
              );
              list!.scrollTop = top;
              if (list!.scrollTop !== from) await scrolled;
              await new Promise((r) => requestAnimationFrame(r));
            };
            const input = el.querySelector<HTMLElement>(
              "[data-library-search] input",
            );
            const toolbar = el.querySelector<HTMLElement>(
              "[data-library-heading]",
            );
            const tops = () =>
              [input, toolbar].map((n) => n!.getBoundingClientRect().top);
            await scrollList(0);
            const before = tops();
            await scrollList(list!.scrollHeight);
            const after = tops();
            const scrolled = list!.scrollTop;
            const box = list!.getBoundingClientRect();
            const clientRight = box.left + list!.clientLeft + list!.clientWidth;
            const iconRight = Math.max(
              ...[
                ...list!.querySelectorAll<HTMLElement>(
                  "[data-query-papers-note],[data-query-papers-attachment]",
                ),
              ]
                .filter((n) => n.checkVisibility())
                .map((n) => n.getBoundingClientRect().right),
            );
            const rows = () => [
              ...list!.querySelectorAll<HTMLElement>("[data-query-item-row]"),
            ];
            const place = (row: HTMLElement) => {
              const r = row.getBoundingClientRect();
              const b = list!.getBoundingClientRect();
              return {
                selected: row.hasAttribute("data-selected"),
                inList: r.top >= b.top - 0.5 && r.bottom <= b.bottom + 0.5,
                underToolbar:
                  r.top >= toolbar!.getBoundingClientRect().bottom - 0.5,
              };
            };
            const arrow = async (key: string, from: number, to: number) => {
              const start = rows()[from];
              leaf!.view.card.registry.set(leaf!.view.model.selection, {
                key: start!.getAttribute("data-query-item-row")!,
              });
              await until("row selected", () =>
                start!.hasAttribute("data-selected"),
              );
              start!.focus({ preventScroll: true });
              await scrollList(key === "ArrowDown" ? list!.scrollHeight : 0);
              activeDocument.activeElement!.dispatchEvent(
                new KeyboardEvent("keydown", {
                  key,
                  bubbles: true,
                  cancelable: true,
                }),
              );
              await until("selection moves", () =>
                rows()[to]!.hasAttribute("data-selected"),
              );
              await until(
                "selected row in the list under the toolbar",
                () => {
                  const at = place(rows()[to]!);
                  return at.selected && at.inList && at.underToolbar;
                },
                5000,
              );
              return place(rows()[to]!);
            };
            const n = rows().length;
            const down = await arrow("ArrowDown", 0, 1);
            const up = await arrow("ArrowUp", n - 1, n - 2);
            leaf!.view.card.registry.set(leaf!.view.model.selection, {
              key: null,
            });
            return {
              overflows: list!.scrollHeight > list!.clientHeight,
              scrolled,
              tops: { before, after },
              icon: {
                toClient: clientRight - iconRight,
                toEdge: box.right - iconRight,
              },
              scrollbar: Number.parseFloat(
                getComputedStyle(document.body).getPropertyValue(
                  "--scrollbar-width",
                ),
              ),
              moved: { down, up },
            };
          } finally {
            el.style.width = width;
          }
        },
        { widthInput: width },
      );

    for (const width of [1600, 528]) {
      const pane = await measure(width);
      expect(pane.overflows, `${width}px`).toBe(true);
      expect(pane.scrolled, `${width}px`).toBeGreaterThan(0);
      expect(pane.tops.after, `${width}px`).toEqual(pane.tops.before);
      expect(pane.icon.toClient, `${width}px`).toBeGreaterThan(0);
      expect(pane.icon.toEdge, `${width}px`).toBeGreaterThanOrEqual(
        pane.scrollbar,
      );
      const whole = { selected: true, inList: true, underToolbar: true };
      expect(pane.moved, `${width}px`).toEqual({ down: whole, up: whole });
    }
  }, 120000);

  it("expands a row of the Library View, in a tab and in the sidebar, and of a Query File's Papers and Table, in one step whether ZotLit Query answers at once or late, with no row drawn again or over another, with Zotero closed", async () => {
    const path = "query-files/Expanding.zotquery";
    const snapshot = await obRun(
      run.vaultId,
      async ({ app, zotlit }) => {
        return {
          layout: JSON.stringify(app.workspace.getLayout()),
          document: (zotlit.services.bridge.runSync(
            zotlit.services.settings.current,
          )["library.document"] ?? null) as StoredLibraryViewDocument | null,
        };
      },
      undefined,
    );
    await using cleanup = new AsyncDisposableStack();
    cleanup.defer(async () => {
      await obRun(
        run.vaultId,
        async ({ app, zotlit }, { snapshot: saved, path }) => {
          const { settings, bridge } = zotlit.services;
          bridge.runSync(
            settings.update({ "library.document": saved.document }),
          );
          await bridge.runPromise(settings.flush);
          await app.workspace.changeLayout(JSON.parse(saved.layout));
          const file = app.vault.getFileByPath(path);
          if (file) await app.vault.delete(file);
        },
        { snapshot: snapshot, path: path },
      );
    });
    await suite.wideWindow(cleanup);

    const noteOnly = ITEMS.find(({ key }) => key === "NW2CPDTC")!;
    expect(
      ATTACHMENTS.some(({ parentItemID }) => parentItemID === noteOnly.itemID),
    ).toBe(false);
    expect(
      NOTES.some(
        ({ parentItemID, trashed }) =>
          parentItemID === noteOnly.itemID && !trashed,
      ),
    ).toBe(false);
    const paper = annotationItem;

    interface Expansion {
      expanded: string | null;
      frames: {
        rows: number;
        height: number;
        next: number | null;
        overlaps: number;
        status: number;
        loading: string | null;
      }[];
      removed: string[];
      delayedReads: number;
    }
    interface Target {
      view: { kind: "library" } | { kind: "query"; path: string };
      rowSelector: string;
      item: string;
    }
    const expand = async (
      { view, rowSelector, item }: Target,
      delay: number,
    ) => {
      const expansion = await obRun(
        run.vaultId,
        async ({ app, page }, { viewInput, rowselector, item, delay }) => {
          const { press, until, stands } = page;
          const view =
            viewInput.kind === "library"
              ? (app.workspace.getLeavesOfType("zotlit-library")[0]!
                  .view as LibraryView)
              : (app.workspace
                  .getLeavesOfType("zotlit-query-file")
                  .find(
                    (leaf) =>
                      (leaf.view as QueryFileView).file?.path ===
                      viewInput.path,
                  )!.view as QueryFileView);
          await app.workspace.revealLeaf(view.leaf);
          await (view as QueryFileView).query.settled;
          const el = view.contentEl;
          const rowSel = rowselector;
          const button = await until(
            "expander",
            () =>
              el.querySelector<HTMLElement>(
                `[data-query-expand="item:${item}"]`,
              ),
            10000,
          );
          const frame = () => new Promise((r) => requestAnimationFrame(r));
          button.scrollIntoView({ block: "center", behavior: "instant" });
          await stands(button, "expander");
          await frame();
          const rows = () => [...el.querySelectorAll<HTMLElement>(rowSel)];
          const own = button.closest<HTMLElement>(rowSel);
          const at = rows().indexOf(own!);
          const removed: string[] = [];
          const observer = new MutationObserver((records) => {
            for (const record of records)
              for (const n of record.removedNodes)
                if (
                  n instanceof HTMLElement &&
                  (n.matches(rowSel) || n.querySelector<HTMLElement>(rowSel))
                )
                  removed.push(
                    n.getAttribute("data-query-papers-row")! ??
                      n.getAttribute("data-query-key")! ??
                      n.nodeName,
                  );
          });
          observer.observe(el, { childList: true, subtree: true });
          const frames: Expansion["frames"] = [];
          const take = () => {
            const list = rows();
            const boxes = list.map((n) => n.getBoundingClientRect());
            const box = own!.getBoundingClientRect();
            const top = box.top;
            frames.push({
              rows: list.length,
              height: Math.round(box.height),
              next: list[at + 1] ? Math.round(boxes[at + 1]!.top - top) : null,
              overlaps: boxes.filter(
                (b, i) => i > 0 && b.top < boxes[i - 1]!.bottom - 0.5,
              ).length,
              status: el.querySelectorAll<HTMLElement>(
                "[data-query-table-status]",
              ).length,
              loading: (() => {
                const text = el.querySelector<HTMLElement>(
                  "[data-query-loading]",
                );
                return text ? getComputedStyle(text).opacity : null;
              })(),
            });
          };
          // oxlint-disable-next-line typescript/unbound-method -- Restored unchanged and called with the original worker receiver.
          const post = Worker.prototype.postMessage;
          const pending = new Map<ReturnType<typeof setTimeout>, () => void>();
          let delayedReads = 0;
          if (delay > 0)
            Worker.prototype.postMessage = new Proxy(post, {
              apply: (
                postTarget,
                receiver: Worker,
                args: Parameters<Worker["postMessage"]>,
              ) => {
                const request = (args[0] as LibraryWorkerMessage)?.[1];
                const query =
                  request?.tag === "ItemQuery" && "view" in request.payload.job
                    ? request.payload.job.view
                    : null;
                const target = item;
                if (
                  !query ||
                  query.from !== "attachments" ||
                  query.filter !==
                    `item.indexedKey == ${JSON.stringify(target)}`
                )
                  return Reflect.apply(postTarget, receiver, args);
                const worker = receiver;
                const send = () => Reflect.apply(postTarget, worker, args);
                const timer = setTimeout(() => {
                  void Promise.allSettled(
                    el
                      .querySelector("[data-query-loading]")
                      ?.getAnimations()
                      .map((animation) => animation.finished) ?? [],
                  ).then(() => {
                    if (!pending.delete(timer)) return;
                    delayedReads++;
                    send();
                  });
                }, delay);
                pending.set(timer, send);
              },
            });
          let expanded = null;
          try {
            take();
            press(button, "expander");
            take();
            const start = performance.now();
            while (performance.now() - start < delay + 500) {
              await frame();
              take();
            }
            expanded = button.getAttribute("aria-expanded");
          } finally {
            Worker.prototype.postMessage = post;
            for (const [timer, send] of pending) {
              clearTimeout(timer);
              send();
            }
            pending.clear();
            observer.disconnect();
          }
          press(button, "collapse");
          return { expanded, frames, removed, delayedReads };
        },
        {
          viewInput: view,
          rowselector: rowSelector,
          item: item,
          delay: delay,
        },
      );
      expect(
        expansion.delayedReads > 0,
        "the expansion attachment read crosses the delayed worker boundary when requested",
      ).toBe(delay > 0 && item !== noteOnly.key);
      return expansion;
    };
    const oneStep = (what: string, expansion: Expansion) => {
      expect.soft(expansion.expanded, what).toBe("true");
      expect.soft(expansion.removed, what).toEqual([]);
      const { frames } = expansion;
      expect.soft(new Set(frames.map(({ rows }) => rows)).size, what).toBe(1);
      expect
        .soft(
          frames.filter(({ overlaps }) => overlaps > 0),
          what,
        )
        .toEqual([]);
      expect.soft(frames[0]!.next, what).not.toBeNull();
      expect
        .soft([...new Set(frames.map(({ next }) => next))], what)
        .toHaveLength(2);
      expect
        .soft(new Set(frames.map(({ height }) => height)).size, what)
        .toBeLessThanOrEqual(2);
    };

    const expandEach = async (what: string, target: Target) => {
      oneStep(`${what}, fast read`, await expand(target, 0));
      const late = await expand(target, 400);
      oneStep(`${what}, slow read`, late);
      expect
        .soft(
          late.frames.some(({ status }) => status > 0),
          `${what}, slow read`,
        )
        .toBe(target.item !== noteOnly.key);
      const loading = late.frames.flatMap(({ loading }) =>
        loading === null ? [] : [loading],
      );
      expect
        .soft([loading[0], loading.at(-1)], `${what}, slow read`)
        .toEqual(
          target.item === noteOnly.key ? [undefined, undefined] : ["0", "1"],
        );
    };

    await obRun(
      run.vaultId,
      async ({ app, zotlit, page }, { myLibraryDocument }) => {
        const { until } = page;
        (
          app.workspace.getLeavesOfType("zotlit-library") as (WorkspaceLeaf & {
            view: LibraryView;
          })[]
        ).forEach((leaf) => leaf.detach());
        const { settings, bridge } = zotlit.services;
        bridge.runSync(
          settings.update({ "library.document": myLibraryDocument }),
        );
        await bridge.runPromise(settings.flush);
        app.commands.executeCommandById("zotlit:open-library-view");
        await until(
          "library",
          () =>
            (
              app.workspace.getLeavesOfType(
                "zotlit-library",
              ) as (WorkspaceLeaf & { view: LibraryView })[]
            )[0],
          10000,
        );
      },
      { myLibraryDocument: MY_LIBRARY_DOCUMENT },
    );
    const library = { kind: "library" } as const;
    const papersRow = "li[data-query-papers-row]";
    await expandEach("Library View tab, note only", {
      view: library,
      rowSelector: papersRow,
      item: noteOnly.key,
    });
    await expandEach("Library View tab, Attachments", {
      view: library,
      rowSelector: papersRow,
      item: paper.key,
    });

    await obRun(
      run.vaultId,
      async ({ app }) => {
        (
          app.workspace.getLeavesOfType("zotlit-library") as (WorkspaceLeaf & {
            view: LibraryView;
          })[]
        ).forEach((leaf) => leaf.detach());
        const leaf = app.workspace.getRightLeaf(false);
        await leaf!.setViewState({ type: "zotlit-library", active: true });
        app.workspace.rightSplit.expand();
        await app.workspace.revealLeaf(leaf!);
        await (leaf!.view as LibraryView).query.settled;
      },
      undefined,
    );
    await expandEach("Library View sidebar, note only", {
      view: library,
      rowSelector: papersRow,
      item: noteOnly.key,
    });
    await expandEach("Library View sidebar, Attachments", {
      view: library,
      rowSelector: papersRow,
      item: paper.key,
    });

    for (const layout of ["papers", "table"]) {
      await obRun(
        run.vaultId,
        async ({ app }, { path, joinResult }) => {
          const old = app.vault.getFileByPath(path);
          if (old) await app.vault.delete(old);
          const file = await app.vault.create(path, joinResult);
          const leaf = app.workspace.getLeaf("tab");
          await leaf.openFile(file);
          app.workspace.setActiveLeaf(leaf, { focus: true });
        },
        {
          path: path,
          joinResult: [
            "views:",
            `  - type: ${layout}`,
            "    name: Mine",
            "    from: items",
            '    filters: library == "personal"',
            "    limit: 100",
            "",
          ].join("\n"),
        },
      );
      const tab = { kind: "query", path } as const;
      await expandEach(`Query File ${layout}, Attachments`, {
        view: tab,
        rowSelector:
          layout === "papers" ? papersRow : 'tr[data-query-table-row="item"]',
        item: paper.key,
      });
    }
  }, 180000);
});
