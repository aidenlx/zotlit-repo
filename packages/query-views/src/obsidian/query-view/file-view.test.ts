import { Effect, Layer } from "effect";
import type { App, WorkspaceLeaf } from "obsidian";
import { Scope } from "obsidian";
import { afterEach, expect, it } from "vitest";

import { makeViewRegistry } from "@zotlit/obsidian-kit/view-atoms.ts";
import type { ViewServices } from "@zotlit/obsidian-kit/view-atoms.ts";
import { stubService } from "@zotlit/plugin-kernel/__fixtures__/service-stub.ts";

import { QueryFileView } from "./file-view.ts";
import type { QueryViewDeps } from "./view.tsx";

import { layerUnreadViewServices } from "#__fixtures__/view-atoms.ts";
import { QueryService } from "#obsidian/item-query/service.ts";

const FILE = `views:
  - type: annotations
    name: Mine
    from: annotations
`;

let cleanup = new DisposableStack();
afterEach(() => {
  cleanup.dispose();
  cleanup = new DisposableStack();
});

/**
 * A Query File tab whose save acts as Obsidian's TextFileView.save: it writes
 * the view data, and a save that comes while one writes returns at once and
 * writes again after it.
 */
async function openTab() {
  const context = await Effect.runPromise(
    Layer.build(
      Layer.mergeAll(
        layerUnreadViewServices,
        Layer.mock(QueryService, {
          run: () => Effect.succeed({ kind: "cancelled" }),
        }),
      ) as Layer.Layer<ViewServices>,
    ).pipe(Effect.scoped),
  );
  const registry = makeViewRegistry(context, { idleTTL: 0 });
  cleanup.defer(() => registry.dispose());
  const app = stubService<App>("App", { scope: new Scope() });
  const leaf = stubService<WorkspaceLeaf>("WorkspaceLeaf", {
    updateHeader() {},
  });
  Object.defineProperty(leaf, "app", { value: app });
  const tab = new QueryFileView(
    leaf,
    stubService<QueryViewDeps>("QueryViewDeps", {
      app,
      registry,
      literatureNotes: stubService("LiteratureNotes", {}),
    }),
  );
  const log: string[] = [];
  let started = Promise.withResolvers<() => void>();
  let saving = false;
  let again = false;
  tab.save = async () => {
    if (saving) {
      again = true;
      return;
    }
    saving = true;
    again = false;
    const limit = limitOf(tab.getViewData());
    const write = Promise.withResolvers<void>();
    log.push(`write ${limit}`);
    started.resolve(write.resolve);
    started = Promise.withResolvers();
    try {
      await write.promise;
      log.push(`wrote ${limit}`);
    } finally {
      saving = false;
      if (again) void tab.save();
    }
  };
  tab.setViewData(FILE);
  return { tab, log, nextWrite: () => started.promise };
}

const limitOf = (text: string) => /limit: (\d+)/.exec(text)?.[1] ?? null;

it("writes each change of a Query File tab after the write before it, in edit order, and answers once the last write ends", async () => {
  const { tab, log, nextWrite } = await openTab();
  const first = nextWrite();
  tab.query.document.editView({ limit: 5 });
  tab.query.document.editView({ limit: 6 });
  const flushed = tab.query.flush().then(() => log.push("answered"));
  const endFirst = await Promise.race([first, flushed.then(() => null)]);
  expect(log, "the tab starts the real write of the first change").toEqual([
    "write 5",
  ]);
  const second = nextWrite();
  endFirst!();
  (await second)();
  await flushed;
  expect(
    log,
    "each change waits for the real write before it, and the tab answers after the last one",
  ).toEqual(["write 5", "wrote 5", "write 6", "wrote 6", "answered"]);
});
