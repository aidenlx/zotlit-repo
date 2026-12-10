import { Effect, Layer } from "effect";
import type { App, WorkspaceLeaf } from "obsidian";
import { Scope } from "obsidian";
import { afterEach, expect, it } from "vitest";

import { regex } from "@zotlit/config/regex";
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
 * A Query File tab whose save acts as Obsidian's TextFileView.save (1.15): a
 * save waits until the write in progress ends, then writes the current view
 * data.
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
  let writing: Promise<void> | null = null;
  let saved = "";
  tab.save = async () => {
    while (writing !== null) await writing.catch(() => {});
    const text = tab.getViewData();
    const limit = limitOf(text);
    const write = Promise.withResolvers<void>();
    log.push(`write ${limit}`);
    started.resolve(write.resolve);
    started = Promise.withResolvers();
    writing = write.promise.then(() => {
      log.push(`wrote ${limit}`);
      saved = text;
    });
    try {
      await writing;
    } finally {
      writing = null;
    }
  };
  tab.setViewData(FILE);
  return {
    tab,
    log,
    nextWrite: () => started.promise,
    saved: () => saved,
  };
}

const LIMIT = regex("limit: (?<limit>\\d+)");
const limitOf = (text: string) => LIMIT.exec(text)?.groups.limit ?? null;

it("writes two fast changes of a Query File tab in edit order while the first write is slow, keeps the last change in the file, and answers after the last write", async () => {
  const { tab, log, nextWrite, saved } = await openTab();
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
  expect(limitOf(saved()), "the file keeps the last change").toBe("6");
});
