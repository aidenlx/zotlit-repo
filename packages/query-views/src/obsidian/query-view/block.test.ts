import { Context } from "effect";
import type { App, MarkdownPostProcessorContext, Plugin } from "obsidian";
import { Component, Scope } from "obsidian";
import { expect, it, vi } from "vitest";

import { hostAppParts } from "@zotlit/notes/__fixtures__/host-app.ts";
import { createObsidianHost } from "@zotlit/obsidian-kit/__fixtures__/obsidian-host.ts";
import { makeViewRegistry } from "@zotlit/obsidian-kit/view-atoms.ts";
import type { ViewServices } from "@zotlit/obsidian-kit/view-atoms.ts";
import { stubService } from "@zotlit/plugin-kernel/__fixtures__/service-stub.ts";

import { registerQueryBlock } from "./block.ts";
import { NoteQueryHost } from "./note-host.ts";
import { QueryFiles } from "./query-files.ts";
import type { QueryViewDeps, QueryView } from "./view.tsx";

const path = "Study.md";
const code =
  "views:\n  - type: annotations\n    name: Alpha\n    from: annotations\n  - type: annotations\n    name: Beta\n    from: annotations";
const shown = `\`\`\`zotquery\n${code}\n\`\`\``;
const definition = `[^papers]: ${shown.replaceAll("\n", "\n    ")}`;

function openBlock(cleanup: DisposableStack, text: string, embedded = false) {
  const host = createObsidianHost({ [path]: text });

  if (embedded)
    cleanup.use(
      vi.spyOn(host.metadataCache, "getFileCache").mockReturnValue({
        footnotes: [
          {
            id: "papers",
            position: {
              start: { line: 2, col: 0, offset: 18 },
              end: { line: 10, col: 7, offset: 202 },
            },
          },
        ],
      }),
    );
  const app = stubService<App>("App", {
    ...hostAppParts(host.app),
    scope: new Scope(),
  });
  let draw!: Parameters<Plugin["registerMarkdownCodeBlockProcessor"]>[1];
  const plugin = stubService<Plugin>("Plugin", {
    app,
    registerEvent: () => {},
    registerMarkdownCodeBlockProcessor: (_, processor) => {
      draw = processor;
      return () => {};
    },
  });
  const registry = makeViewRegistry(
    Context.empty() as Context.Context<ViewServices>,
    { idleTTL: 0 },
  );
  cleanup.defer(() => registry.dispose());
  registerQueryBlock(
    plugin,
    stubService<QueryViewDeps>("QueryViewDeps", {
      app,
      registry,
      files: new QueryFiles(plugin),
      literatureNotes: stubService<QueryViewDeps["literatureNotes"]>(
        "LiteratureNotes",
        {},
      ),
    }),
  );
  const embed = {
    dataset: { type: "footnote" },
    getAttribute: () => "Study#[^papers]",
  };
  const pane = stubService<object>("pane", {
    closest: () => (embedded ? embed : null),
    win: { frameElement: null },
    cmTile: undefined,
    querySelector: () => null,
  }) as HTMLElement;
  const el = stubService<object>("mount", {
    closest: () => null,
    addClass: () => {},
    dataset: {},
  }) as HTMLElement;
  cleanup.use(
    vi.spyOn(NoteQueryHost.prototype, "onload").mockImplementation(() => {}),
  );
  const show = async (section: string, source = code, lineStart = 0) => {
    const owner = new Component();
    owner.load();
    cleanup.defer(() => owner.unload());
    await draw(
      source,
      el,
      stubService<MarkdownPostProcessorContext>("context", {
        containerEl: pane,
        replaceCode: undefined,
        sourcePath: path,
        getSectionInfo: () => ({
          text: section,
          lineStart,
          lineEnd: lineStart + source.split("\n").length + 1,
        }),
        addChild: owner.addChild.bind(owner),
      }),
    );
    host.metadataCache.announceAll();
    const field = Reflect.get(el, "zotlitQueryView") as QueryView;
    owner.register(field.document.follow());
    return { owner, field };
  };

  return { host, show };
}

const filter = 'comment.icontains("abc")';
const updated = `${code}\n    filters: ${filter}`;
const saved = shown.replace(code, updated);

it("clears the pick and search when Obsidian reuses a section after a deletion", async () => {
  using cleanup = new DisposableStack();
  const text = `${shown}\n\n${shown}`;
  const { host, show } = openBlock(cleanup, text);
  const { field } = await show(text);
  field.pickView("Beta");
  field.typeSearch("stress");
  await host.vault.modify(host.file(path), shown);
  expect(field.document.viewName).toBe("Alpha");
  expect(field.unsavedSearch).toBeNull();
});

it("drops an unsaved search when a pasted block has a view with the same name", async () => {
  using cleanup = new DisposableStack();
  const { host, show } = openBlock(cleanup, shown);
  const { field, owner } = await show(shown);
  field.typeSearch("stress");
  expect(field.unsavedSearch?.text).toBe("stress");
  owner.unload();
  const replacement = code.replace("Beta", "Gamma");
  const pasted = shown.replace(code, replacement);
  host.vault.contents.set(path, pasted);
  const next = await show(pasted, replacement);
  expect(next.field.unsavedSearch).toBeNull();
});

it("reopens the picked filter only for the draw of its own write", async () => {
  using cleanup = new DisposableStack();
  const { host, show } = openBlock(cleanup, shown);
  const { field, owner } = await show(shown);
  field.pickView("Beta");
  field.filterOpen = true;
  field.document.setFilters("view", filter);
  await field.flush();
  expect(host.text(path)).toBe(saved);
  owner.unload();
  const after = await show(saved, updated);
  expect(after.field.document.viewName).toBe("Beta");
  expect(after.field.filterOpen).toBe(true);
  after.owner.unload();
  const again = await show(saved, updated);
  expect(again.field.document.viewName).toBe("Alpha");
  expect(again.field.filterOpen).toBe(false);
});

it("starts fresh after deleting a block above an identical query", async () => {
  using cleanup = new DisposableStack();
  const text = `${shown}\n\n${saved}`;
  const { host, show } = openBlock(cleanup, text);
  const { field, owner } = await show(text);
  field.pickView("Beta");
  field.document.setFilters("view", filter);
  await field.flush();
  owner.unload();
  host.vault.contents.set(path, saved);
  const after = await show(saved, updated);
  expect(after.field.document.viewName).toBe("Alpha");
});

it("keeps the refused value marked unsaved when another tab changed the block", async () => {
  using cleanup = new DisposableStack();
  const { host, show } = openBlock(cleanup, shown);
  const { field } = await show(shown);
  const editor = host.openInEditor(host.file(path));
  field.document.setFilters("view", filter);
  const outside = `${shown.replace("Alpha", "Gamma")}\n\n${shown}`;
  editor.edit(outside);
  await field.flush();
  expect(editor.getViewData()).toBe(outside);
  expect(field.document.view?.filters).toBe(filter);
  expect(field.unsavedLine).toBe("open-note");
});

it.each([false, true])(
  "saves the indented footnote and leaves an equal body query alone with the source open %s",
  async (open) => {
    using cleanup = new DisposableStack();
    const text = `Papers.[^papers]\n\n${definition}\n\n${shown}`;
    const { host, show } = openBlock(cleanup, text, true);
    const editor = open ? host.openInEditor(host.file(path)) : null;
    const { field, owner } = await show(shown);
    field.pickView("Beta");
    field.document.setFilters("view", filter);
    await field.flush();
    const expected = text.replace(
      definition,
      `[^papers]: ${saved.replaceAll("\n", "\n    ")}`,
    );
    expect(host.text(path)).toBe(expected);
    expect(editor?.getViewData()).toBe(open ? expected : undefined);
    owner.unload();
    const after = await show(saved, updated);
    expect(after.field.document.viewName).toBe("Beta");
  },
);
