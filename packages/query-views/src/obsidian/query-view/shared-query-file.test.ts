// @vitest-environment happy-dom
import { Effect, Layer } from "effect";
import type { App, EmbedCreator, Plugin, View, WorkspaceLeaf } from "obsidian";
import { debounce, Scope } from "obsidian";
import { afterEach, expect, it, vi } from "vitest";

import { regex } from "@zotlit/config/regex";
import { hostAppParts } from "@zotlit/notes/__fixtures__/host-app.ts";
import { createObsidianHost } from "@zotlit/obsidian-kit/__fixtures__/obsidian-host.ts";
import {
  resetMockPlatform,
  setMockPlatform,
} from "@zotlit/obsidian-kit/__mocks__/obsidian.ts";
import { makeViewRegistry } from "@zotlit/obsidian-kit/view-atoms.ts";
import type { ViewServices } from "@zotlit/obsidian-kit/view-atoms.ts";
import { stubService } from "@zotlit/plugin-kernel/__fixtures__/service-stub.ts";

import type { QueryFileView } from "./file-view.ts";
import { registerQueryFileView } from "./register.ts";
import type { QueryView, QueryViewDeps } from "./view.tsx";

import { layerUnreadViewServices } from "#__fixtures__/view-atoms.ts";
import { QueryService } from "#obsidian/item-query/service.ts";

let cleanup = new AsyncDisposableStack();
afterEach(async () => {
  resetMockPlatform();
  await cleanup.disposeAsync();
  cleanup = new AsyncDisposableStack();
});

const NAME = regex("name: (?<name>.+)");
const LIMIT = regex("limit: (?<limit>\\d+)");

const queryFile = (name: string) => `views:
  - type: annotations
    name: ${name}
    from: annotations
`;

const limitOf = (text: string | undefined) =>
  LIMIT.exec(text ?? "")?.groups.limit ?? null;

const nameAndLimit = (text: string | null | undefined) => [
  NAME.exec(text ?? "")?.groups.name ?? null,
  LIMIT.exec(text ?? "")?.groups.limit ?? null,
];

async function openVault(files: Record<string, string>) {
  setMockPlatform({ isMacOS: false });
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

  const host = createObsidianHost(files);
  const tabs: QueryFileView[] = [];
  const loads: Promise<void>[] = [];
  const backups: string[] = [];
  let makeTab: ((leaf: WorkspaceLeaf) => View) | null = null;
  let makeEmbed: EmbedCreator | null = null;
  const app = stubService<App>("App", {
    scope: new Scope(),
    ...hostAppParts(host),
    fileManager: stubService<App["fileManager"]>("FileManager", {
      storeTextFileBackup: async (_, text) => {
        backups.push(text);
      },
    }),
    workspace: stubService<App["workspace"]>("Workspace", {
      requestSaveLayout: debounce(() => Promise.resolve()),
      onLayoutReady: () => {},
      iterateAllLeaves: (callback) => {
        for (const view of tabs)
          callback(stubService<WorkspaceLeaf>("WorkspaceLeaf", { view }));
      },
    }),
    embedRegistry: {
      isExtensionRegistered: () => false,
      registerExtension: (_, creator) => {
        makeEmbed = creator;
      },
      unregisterExtension: () => {},
    },
  });
  registerQueryFileView(
    stubService<Plugin>("Plugin", {
      app,
      registerView: (_, creator) => {
        makeTab = creator;
      },
      registerExtensions: () => {},
      register: () => {},
      addCommand: (command) => command,
    }),
    stubService<QueryViewDeps>("QueryViewDeps", {
      app,
      registry,
      opener: stubService<QueryViewDeps["opener"]>("Opener", {}),
      nearScreen: () => () => {},
      cardFocus: { hold: () => ({ [Symbol.dispose]() {} }) },
      literatureNotes: stubService<QueryViewDeps["literatureNotes"]>(
        "LiteratureNotes",
        { on: () => () => {}, propertyNames: () => [], find: () => null },
      ),
    }),
  );

  const openTab = async (path: string) => {
    const leaf = stubService<WorkspaceLeaf>("WorkspaceLeaf", {
      updateHeader() {},
    });
    Object.defineProperty(leaf, "app", { value: app });
    const tab = makeTab!(leaf) as QueryFileView;
    tab.load();
    const modified = host.vault.on("modify", (file) => {
      if (file === tab.file) loads.push(tab.loadFileInternal(tab.file!, false));
    });
    cleanup.defer(() => {
      host.vault.offref(modified);
      tab.unload();
    });
    tabs.push(tab);
    const show = (next: string) =>
      tab.setState({ file: next }, { history: false });
    await show(path);
    return { tab, show };
  };

  const openEmbed = (path: string): QueryView => {
    const containerEl = document.createElement("div");
    const embed = makeEmbed!(
      { app, containerEl, linktext: path, sourcePath: "Note.md", depth: 0 },
      host.file(path),
      "",
    )!;
    embed.load();
    cleanup.defer(() => embed.unload());
    void embed.loadFile();
    return Reflect.get(containerEl, "zotlitQueryView") as QueryView;
  };
  return {
    host,
    openTab,
    openEmbed,
    backups,
    loaded: () => Promise.all(loads),
  };
}

it("keeps a saved change on screen when a read that began before it ends after it, so that the next change writes no older text", async () => {
  const { host, openTab, loaded } = await openVault({
    "Q.zotquery": queryFile("A"),
  });
  const { tab } = await openTab("Q.zotquery");
  const late = Promise.withResolvers<void>();
  const read = vi.spyOn(host.vault, "read");
  read.mockImplementationOnce(async (file) => {
    const text = host.text(file.path)!;
    await late.promise;
    return text;
  });
  host.vault.modifyFile("Q.zotquery", queryFile("Outside"));
  tab.query.document.editView({ limit: 5 });
  await tab.query.flush();
  const [, saved] = nameAndLimit(host.text("Q.zotquery"));
  expect(saved, "the file holds the change").toBe("5");
  late.resolve();
  await read.mock.results[0]!.value;
  await loaded();
  expect(
    nameAndLimit(tab.query.document.text),
    "the tab shows the text of the file",
  ).toEqual(nameAndLimit(host.text("Q.zotquery")));
  tab.query.document.saveFormula("year", "date.year");
  await tab.query.flush();
  expect(
    nameAndLimit(host.text("Q.zotquery"))[1],
    "the next change keeps the saved change",
  ).toBe("5");
});

it("shows an outside change in an embed beside a tab of the same file, and the next change of the embed keeps it", async () => {
  const { host, openTab, openEmbed } = await openVault({
    "Q.zotquery": queryFile("A"),
    "Note.md": "",
  });
  const { tab } = await openTab("Q.zotquery");
  const embed = openEmbed("Q.zotquery");
  await vi.waitFor(() =>
    expect(nameAndLimit(embed.document.text)[0]).toBe("A"),
  );
  host.vault.modifyFile("Q.zotquery", queryFile("Outside"));
  await vi.waitFor(() =>
    expect(nameAndLimit(tab.query.document.text)[0]).toBe("Outside"),
  );
  embed.document.editView({ limit: 5 });
  await embed.flush();
  expect(
    nameAndLimit(host.text("Q.zotquery")),
    "the file keeps the outside change and gets the change of the embed",
  ).toEqual(["Outside", "5"]);
});

it("writes a view name to the file it was typed in when the tab shows another file before the name is entered", async () => {
  const { host, openTab } = await openVault({
    "A.zotquery": queryFile("In A"),
    "B.zotquery": queryFile("In B"),
  });
  const { tab, show } = await openTab("A.zotquery");
  const field = tab.query;
  await show("B.zotquery");
  field.document.renameView(0, "Typed in A");
  await field.flush();
  await tab.query.flush();
  expect(
    nameAndLimit(host.text("B.zotquery"))[0],
    "the other file keeps its view name",
  ).toBe("In B");
  expect(nameAndLimit(host.text("A.zotquery"))[0]).toBe("Typed in A");
});

it("shows the first view of the next file when a field of the file before renames its view as it leaves", async () => {
  const { host, openTab } = await openVault({
    "A.zotquery": queryFile("In A"),
    "B.zotquery": queryFile("In B"),
  });
  const { tab, show } = await openTab("A.zotquery");
  const field = tab.query;
  field.register(() => field.document.renameView(0, "Typed in A"));
  await show("B.zotquery");
  expect(nameAndLimit(host.text("A.zotquery"))[0]).toBe("Typed in A");
  expect(nameAndLimit(host.text("B.zotquery"))[0]).toBe("In B");
  expect(tab.query.document.view?.name).toBe("In B");
  expect(tab.getState().view).toBe("In B");
});

it("writes a name that is still being typed when its tab closes, and shows it in the embed of the file only from then on", async () => {
  const { host, openTab, openEmbed } = await openVault({
    "Q.zotquery": queryFile("A"),
    "Note.md": "",
  });
  const { tab } = await openTab("Q.zotquery");
  const embed = openEmbed("Q.zotquery");
  await vi.waitFor(() =>
    expect(nameAndLimit(embed.document.text)[0]).toBe("A"),
  );
  tab.query.document.renameView(0, "Typed");
  expect(nameAndLimit(host.text("Q.zotquery"))[0]).toBe("A");
  expect(nameAndLimit(embed.document.text)[0]).toBe("A");
  await tab.onUnloadFile(tab.file!);
  expect(nameAndLimit(host.text("Q.zotquery"))[0]).toBe("Typed");
  expect(nameAndLimit(embed.document.text)[0]).toBe("Typed");
});

it("keeps a name that is still being typed in the tab when the embed of the file changes the same file", async () => {
  const { host, openTab, openEmbed } = await openVault({
    "Q.zotquery": queryFile("A"),
    "Note.md": "",
  });
  const { tab } = await openTab("Q.zotquery");
  const embed = openEmbed("Q.zotquery");
  await vi.waitFor(() =>
    expect(nameAndLimit(embed.document.text)[0]).toBe("A"),
  );
  tab.query.document.renameView(0, "Typed");
  embed.document.editView({ limit: 5 });
  await embed.flush();
  expect(nameAndLimit(host.text("Q.zotquery"))).toEqual(["Typed", "5"]);
  expect(nameAndLimit(tab.query.document.text)).toEqual(["Typed", "5"]);
});

it("says that a change is not saved when the vault refuses the write, backs up its text, and writes it at the next save", async () => {
  const { host, openTab, backups } = await openVault({
    "Q.zotquery": queryFile("A"),
  });
  const { tab } = await openTab("Q.zotquery");
  vi.spyOn(host.vault, "process").mockRejectedValueOnce(new Error("disk full"));
  tab.query.document.editView({ limit: 5 });
  await tab.query.flush();
  expect(tab.query.state.getState().saveFailed).toBe(true);
  expect(nameAndLimit(tab.query.document.text)).toEqual(["A", "5"]);
  expect(backups.map(nameAndLimit)).toEqual([["A", "5"]]);
  await tab.save();
  expect(tab.query.state.getState().saveFailed).toBe(false);
  expect(nameAndLimit(host.text("Q.zotquery"))).toEqual(["A", "5"]);
});

it("writes two fast changes of a Query File tab in edit order while the first write is slow, keeps the last change in the file, and answers after the last write", async () => {
  const { host, openTab } = await openVault({ "Q.zotquery": queryFile("A") });
  const { tab } = await openTab("Q.zotquery");
  const log: string[] = [];
  let started = Promise.withResolvers<() => void>();
  const process = host.vault.process.bind(host.vault);
  vi.spyOn(host.vault, "process").mockImplementation(async (file, change) => {
    const limit = limitOf(change(""));
    const write = Promise.withResolvers<void>();
    log.push(`write ${limit}`);
    started.resolve(write.resolve);
    started = Promise.withResolvers();
    await write.promise;
    log.push(`wrote ${limit}`);
    return process(file, change);
  });
  const first = started.promise;
  tab.query.document.editView({ limit: 5 });
  tab.query.document.editView({ limit: 6 });
  const flushed = tab.query.flush().then(() => log.push("answered"));
  const endFirst = await Promise.race([first, flushed.then(() => null)]);
  expect(log, "the tab starts the real write of the first change").toEqual([
    "write 5",
  ]);
  const second = started.promise;
  endFirst!();
  (await second)();
  await flushed;
  expect(
    log,
    "each change waits for the real write before it, and the tab answers after the last one",
  ).toEqual(["write 5", "wrote 5", "write 6", "wrote 6", "answered"]);
  expect(
    limitOf(host.text("Q.zotquery")),
    "the file keeps the last change",
  ).toBe("6");
});
