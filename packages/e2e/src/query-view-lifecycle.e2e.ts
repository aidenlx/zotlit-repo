import { describe, expect, it } from "vitest";

import { annotationItem, reachable } from "./e2e-run-fixture.ts";
import { registerEndToEndRunHooks, run } from "./e2e-run-lifecycle.ts";
import { EFFECT_MODULE_PATH } from "./effect-module.ts";
import { obRun, obRunUntil } from "./obsidian-cli.ts";

async function openQuery() {
  const path = "query-files/Lifecycle.zotquery";
  await obRun(
    run.vaultId,
    async ({ app }, { path }) => {
      const file = await app.vault.create(
        path,
        "views:\n  - name: Lifecycle\n    type: table\n    from: items\n    order:\n      - title\n      - vault.literatureNote\n    limit: 100\n",
      );
      const leaf = app.workspace.getLeaf("tab");
      await leaf.openFile(file);
      app.workspace.setActiveLeaf(leaf, { focus: true });
    },
    { path },
  );
  await obRunUntil(
    run.vaultId,
    async ({ app }) => {
      const view = app.workspace.getMostRecentLeaf()!
        .view as import("@zotlit/query-views/obsidian/query-view/file-view.ts").QueryFileView;
      await view.query.drawn();
      return !!view.contentEl.querySelector("[data-query-create-note]");
    },
    undefined,
    { what: "the Lifecycle table to show a Create Literature Note button" },
  );
  return async () => {
    await obRun(
      run.vaultId,
      async ({ app }, { path }) => {
        for (const leaf of app.workspace.getLeavesOfType("zotlit-query-file")) {
          if ((leaf.view as import("obsidian").FileView).file?.path === path)
            leaf.detach();
        }
        const file = app.vault.getFileByPath(path);
        if (file) await app.vault.delete(file);
      },
      { path },
    );
  };
}

describe.skipIf(!reachable)("Query View lifecycle", () => {
  registerEndToEndRunHooks();

  it("cancels an attachment read on collapse and a note creation on host close", async () => {
    await using cleanup = new AsyncDisposableStack();
    cleanup.defer(await openQuery());
    const result = await obRun(
      run.vaultId,
      async ({ app, zotlit, page }, { EFFECT_MODULE_PATH, itemKey }) => {
        const { Effect } = require(
          EFFECT_MODULE_PATH,
        ) as typeof import("@zotlit/plugin-kernel/effect.ts");
        const leaf = app.workspace.getMostRecentLeaf()!;
        const view =
          leaf.view as import("@zotlit/query-views/obsidian/query-view/file-view.ts").QueryFileView;
        const query = (await zotlit.services.runtime.context()).mapUnsafe.get(
          "zotlit/item-query/QueryService",
        ) as import("@zotlit/query-views/obsidian/item-query/service.ts").QueryService["Service"];
        const originalRun = query.run.bind(query);
        const notes = view.query.tableDeps.literatureNotes;
        const originalCreate = notes.create.bind(notes);
        let childStarted = false;
        let childAborted = false;
        let noteStarted = false;
        let noteAborted = false;
        try {
          query.run = (request) =>
            request.from === "attachments"
              ? Effect.promise(
                  (signal) =>
                    new Promise((resolve) => {
                      childStarted = true;
                      signal.addEventListener(
                        "abort",
                        () => {
                          childAborted = true;
                          resolve({ kind: "cancelled" });
                        },
                        { once: true },
                      );
                    }),
                )
              : originalRun(request);
          const expander = view.contentEl.querySelector<HTMLElement>(
            `[data-query-expand="item:${itemKey}"]`,
          )!;
          page.press(expander, "Expand Item");
          await page.until("the attachment read to start", () => childStarted);
          page.press(expander, "Collapse Item");
          await page.until(
            "the collapsed attachment read to abort",
            () => childAborted,
          );
          notes.create = () =>
            Effect.promise(
              (signal) =>
                new Promise<void>((resolve) => {
                  noteStarted = true;
                  signal.addEventListener(
                    "abort",
                    () => {
                      noteAborted = true;
                      resolve();
                    },
                    { once: true },
                  );
                }),
            );
          page.press(
            view.contentEl.querySelector<HTMLElement>(
              "[data-query-create-note]",
            ),
            "Create Literature Note",
          );
          await page.until("note creation to start", () => noteStarted);
          leaf.detach();
          await page.until(
            "note creation to abort after closing the tab",
            () => noteAborted,
          );
          return { childStarted, childAborted, noteStarted, noteAborted };
        } finally {
          query.run = originalRun;
          notes.create = originalCreate;
        }
      },
      { EFFECT_MODULE_PATH, itemKey: annotationItem.key },
    );
    expect(
      result,
      "collapse aborts the pending child read; closing the tab interrupts note creation",
    ).toEqual({
      childStarted: true,
      childAborted: true,
      noteStarted: true,
      noteAborted: true,
    });
  });

  it("opens the help page from a failed Literature Note creation", async () => {
    await using cleanup = new AsyncDisposableStack();
    cleanup.defer(await openQuery());
    const opened = await obRun(
      run.vaultId,
      async ({ app, page }, { EFFECT_MODULE_PATH, message, help }) => {
        const { Effect } = require(
          EFFECT_MODULE_PATH,
        ) as typeof import("@zotlit/plugin-kernel/effect.ts");
        const view = app.workspace.getMostRecentLeaf()!
          .view as import("@zotlit/query-views/obsidian/query-view/file-view.ts").QueryFileView;
        const notes = view.query.tableDeps.literatureNotes;
        const original = notes.create.bind(notes);
        const native = window.open;
        let url: string | null = null;
        window.open = (target) => {
          url = String(target);
          return null;
        };
        try {
          notes.create = () => Effect.die(new Error("Zotero is not running"));
          page.press(
            view.contentEl.querySelector<HTMLElement>(
              "[data-query-create-note]",
            ),
            "Create Literature Note",
          );
          const notice = await page.until(
            "the failed note creation notice",
            () =>
              [...activeDocument.querySelectorAll<HTMLElement>(".notice")].find(
                (shown) => shown.textContent.includes(message),
              ),
          );
          page.press(notice.querySelector<HTMLElement>(".notice-cta"), help);
          return await page.until("the help page opens", () => url);
        } finally {
          window.open = native;
          notes.create = original;
        }
      },
      {
        EFFECT_MODULE_PATH,
        message: run.m.notice_create_note_failed(),
        help: run.m.notice_get_help(),
      },
    );
    expect(opened).toBe("https://zotlit.com/community");
  });

  it("aborts a pending query read when its host closes", async () => {
    await using cleanup = new AsyncDisposableStack();
    cleanup.defer(await openQuery());
    const result = await obRun(
      run.vaultId,
      async ({ app, zotlit, page }, { EFFECT_MODULE_PATH }) => {
        const { Effect } = require(
          EFFECT_MODULE_PATH,
        ) as typeof import("@zotlit/plugin-kernel/effect.ts");
        const leaf = app.workspace.getMostRecentLeaf()!;
        const view =
          leaf.view as import("@zotlit/query-views/obsidian/query-view/file-view.ts").QueryFileView;
        const query = (await zotlit.services.runtime.context()).mapUnsafe.get(
          "zotlit/item-query/QueryService",
        ) as import("@zotlit/query-views/obsidian/item-query/service.ts").QueryService["Service"];
        const original = query.run.bind(query);
        let started = false;
        let aborted = false;
        try {
          query.run = () =>
            Effect.promise(
              (signal) =>
                new Promise((resolve) => {
                  started = true;
                  signal.addEventListener(
                    "abort",
                    () => {
                      aborted = true;
                      resolve({ kind: "cancelled" });
                    },
                    { once: true },
                  );
                }),
            );
          view.query.refresh();
          await page.until("the query read to start", () => started);
          leaf.detach();
          await page.until(
            "the query read to abort after closing the tab",
            () => aborted,
          );
          return { started, aborted };
        } finally {
          query.run = original;
        }
      },
      { EFFECT_MODULE_PATH },
    );
    expect(
      result,
      "closing the real Query File tab aborts its pending query",
    ).toEqual({ started: true, aborted: true });
  });

  it("finishes a rejected pending save without publishing state after unload", async () => {
    await using cleanup = new AsyncDisposableStack();
    cleanup.defer(await openQuery());
    const result = await obRun(run.vaultId, async ({ app, page }) => {
      const view = app.workspace.getMostRecentLeaf()!
        .view as import("@zotlit/query-views/obsidian/query-view/file-view.ts").QueryFileView;
      const { query } = view;
      const original = app.vault.process.bind(app.vault);
      const saving = Promise.withResolvers<void>();
      let started = false;
      let publications = 0;
      const unsubscribe = query.state.subscribe(() => {
        publications++;
      });
      try {
        app.vault.process = () => {
          started = true;
          return saving.promise.then(() => "");
        };
        query.document.editView({ limit: 2 });
        await page.until("the Query File write to start", () => started);
        view.unload();
        publications = 0;
        saving.reject(new Error("Could not save"));
        await query.flush();
        return { started, publications };
      } finally {
        app.vault.process = original;
        unsubscribe();
      }
    });
    expect(
      result,
      "a rejected write completes with no state publication to the unloaded host",
    ).toEqual({ started: true, publications: 0 });
  });
});
