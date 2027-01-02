import type { Extension } from "@codemirror/state";
import { EditorState } from "@codemirror/state";
import type { ViewUpdate } from "@codemirror/view";
import { EditorView } from "@codemirror/view";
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
  const extensions: Extension[] = [];
  let draw!: Parameters<Plugin["registerMarkdownCodeBlockProcessor"]>[1];
  const plugin = stubService<Plugin>("Plugin", {
    app,
    registerEvent: () => {},
    registerEditorExtension: (extension) => {
      extensions.push(extension);
    },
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
  const win: { frameElement: { closest: () => object } | null } = {
    frameElement: null,
  };
  const pane = stubService<object>("pane", {
    closest: () => (embedded ? embed : null),
    win,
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
  const show = async (section: string, source = code, start = 0) => {
    let lineStart = start;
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
    const field = Reflect.get(el, "zotlitQueryView") as QueryView;
    owner.register(field.document.follow());
    const moveTo = (line: number) => {
      lineStart = line;
      const state = EditorState.create({ doc: section, extensions });
      const view = stubService<EditorView>("editor", { scrollDOM: pane });
      for (const notify of state.facet(EditorView.updateListener))
        notify(stubService<ViewUpdate>("update", { view, docChanged: false }));
    };
    return { owner, field, moveTo };
  };

  return { host, show, win };
}

const filter = 'comment.icontains("abc")';
const updated = `${code}\n    filters: ${filter}`;
const saved = shown.replace(code, updated);

it("drops the pick and search when Live Preview moves the widget to an equal block without editing the note", async () => {
  using cleanup = new DisposableStack();
  const text = `${shown}\n\n${shown}`;
  const { show } = openBlock(cleanup, text);
  const { field, moveTo } = await show(text);
  field.pickView("Beta");
  field.typeSearch("stress");
  field.filterDrafts.of(field.document.viewId!).set("all", {
    kind: "group",
    match: "all",
    conditions: [],
  });
  moveTo(shown.split("\n").length + 1);
  expect(field.document.viewName).toBe("Alpha");
  expect(field.unsavedSearch).toBeNull();
  expect(
    field.filterDrafts.of(field.document.viewId!).get("all"),
  ).toBeUndefined();
});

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

it("saves a typed limit on unload after a line moves the block", async () => {
  using cleanup = new DisposableStack();
  vi.stubGlobal("window", globalThis);
  cleanup.defer(() => vi.unstubAllGlobals());
  const { host, show } = openBlock(cleanup, shown);
  const { field, owner } = await show(shown);
  field.pickView("Beta");
  expect(field.canSave).toBe(true);
  field.document.editView({ limit: 6 }, { typed: true });
  const moved = `Inserted above.\n${shown}`;
  host.vault.contents.set(path, moved);
  owner.unload();
  await field.flush();
  expect(host.text(path)).toBe(moved.replace(code, `${code}\n    limit: 6`));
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

it.each(["upper", "lower"])(
  "keeps the refused sort unsaved when the index catches up with an edit to the %s of two equal blocks",
  async (which) => {
    using cleanup = new DisposableStack();
    const first = `# Head\n\n${shown}\n\n# Next\n\n`;
    const text = first + shown;
    const { host, show } = openBlock(cleanup, text);
    const start = which === "upper" ? 2 : first.split("\n").length - 1;
    const { field } = await show(text, code, start);
    const editor = host.openInEditor(host.file(path));
    const changed = shown.replace("Alpha", "Gamma");
    const outside =
      which === "upper" ? text.replace(shown, changed) : first + changed;
    editor.edit(outside);
    const sort = [{ property: "title", direction: "ASC" }] as const;
    field.document.editView({ sort });
    await field.flush();
    await editor.save();
    expect(host.text(path)).toBe(outside);
    expect(field.unsavedLine).toBe("open-note");
    expect(field.document.view?.sort).toEqual(sort);
  },
);

it("saves the limit on closing a Canvas card whose frame joined the heading after load", async () => {
  using cleanup = new DisposableStack();
  vi.stubGlobal("window", globalThis);
  cleanup.defer(() => vi.unstubAllGlobals());
  const section = `\n${shown}\n\n`;
  const text = `# Head\n${section}# Next\n${section}`;
  const { host, show, win } = openBlock(cleanup, text);
  cleanup.use(
    vi.spyOn(host.metadataCache, "getFileCache").mockReturnValue({
      headings: [
        {
          heading: "Head",
          level: 1,
          position: {
            start: { line: 0, col: 0, offset: 0 },
            end: { line: 0, col: 6, offset: 6 },
          },
        },
      ],
    }),
  );
  const { field, owner } = await show(section, code, 1);
  const contentEl = { dataset: { type: "heading" }, getAttribute: () => null };
  win.frameElement = { closest: () => contentEl };
  Object.assign(host.openInEditor(host.file(path)), {
    canvas: { nodes: new Map([["card", { contentEl, subpath: "#Head" }]]) },
  });
  expect(field.canSave).toBe(true);
  field.pickView("Beta");
  field.document.editView({ limit: 7 }, { typed: true });
  owner.unload();
  await field.flush();
  expect(host.text(path)).toBe(text.replace(code, `${code}\n    limit: 7`));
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
