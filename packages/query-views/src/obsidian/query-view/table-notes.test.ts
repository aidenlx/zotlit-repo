import type { NotesHostDeps as LiteratureNotesDeps } from "#__fixtures__/query-view/notes-host.ts";
import type { LiteratureNotes } from "#obsidian/query-view/table-notes.ts";
import { Stream } from "effect";
import { Effect } from "effect";
import type { App, EventRef, TFile } from "obsidian";
import { afterEach, describe, expect, it, vi } from "vitest";

import { makeItem } from "@zotlit/db/item-fixture";
import { hostAppParts } from "@zotlit/notes/__fixtures__/host-app.ts";
import { createObsidianHost } from "@zotlit/obsidian-kit/__fixtures__/obsidian-host.ts";
import { testEvent } from "@zotlit/plugin-kernel/__fixtures__/event-stream.ts";
import { testRuntime } from "@zotlit/plugin-kernel/__fixtures__/runtime.ts";
import { stubService } from "@zotlit/plugin-kernel/__fixtures__/service-stub.ts";
import { FIELD_ZOTERO_KEY } from "@zotlit/plugin-kernel/constants.ts";
import {
  buildNoteIndex,
  cache,
  createNoteHost,
  startup,
} from "@zotlit/plugin-services/obsidian/note-index/__fixtures__.ts";
import { stubbedReads } from "@zotlit/zotero-reads/__fixtures__/in-process.ts";

import { makeNotesHost } from "#__fixtures__/query-view/notes-host.ts";
import { openTextFileView } from "#__fixtures__/query-view/open-text-view.ts";
import { noteCellState } from "#obsidian/query-view/table-layout.tsx";

let owned = new AsyncDisposableStack();
afterEach(async () => {
  await owned.disposeAsync();
  owned = new AsyncDisposableStack();
});

function signalled() {
  const called = Promise.withResolvers<void>();
  return Object.assign(
    vi.fn(() => called.resolve()),
    { called: called.promise },
  );
}

function nextChange(notes: LiteratureNotes): Promise<void> {
  return new Promise((resolve) => {
    const off = notes.on("frontmatter-changed", () => {
      off();
      resolve();
    });
  });
}

function untilChange(
  notes: LiteratureNotes,
  holds: () => boolean,
): Promise<void> {
  return new Promise((resolve) => {
    if (holds()) return resolve();
    const off = notes.on("frontmatter-changed", () => {
      if (!holds()) return;
      off();
      resolve();
    });
  });
}

const lit = (
  itemKey: string,
  properties: Record<string, unknown> = {},
): Record<string, unknown> => ({ [FIELD_ZOTERO_KEY]: itemKey, ...properties });

async function setup(
  frontmatter: Record<string, Record<string, unknown>>,
  {
    types,
    scanned = true,
  }: {
    types?: Record<string, string>;
    scanned?: boolean;
  } = {},
) {
  const host = createNoteHost(
    Object.fromEntries(
      Object.entries(frontmatter).map(([path, properties]) => [
        path,
        cache({ properties }),
      ]),
    ),
    { enabledAtRuntime: scanned },
  );
  const noteIndex = buildNoteIndex(host, owned);
  if (scanned) await noteIndex.bridge.runPromise(noteIndex.whenIndexed);
  const typesChanged = new Set<(name: string) => void>();
  const getCache = vi.fn((path: string) => host.metadataCache.getCache(path));
  const deps = stubService<LiteratureNotesDeps>("LiteratureNotesDeps", {
    runtime: testRuntime(),
    getFile: (path) => host.vault.getFileByPath(path),
    app: stubService<LiteratureNotesDeps["app"]>("App", {
      metadataCache: stubService<App["metadataCache"]>("MetadataCache", {
        getCache,
      }),
      metadataTypeManager: types
        ? stubService<NonNullable<App["metadataTypeManager"]>>(
            "MetadataTypeManager",
            {
              getAssignedWidget: (name: string) => types[name] ?? null,
              on: (_event: "changed", callback: (name: string) => void) => {
                typesChanged.add(callback);
                return stubService<EventRef>("EventRef", {});
              },
              offref: (callback: (name: string) => void) =>
                typesChanged.delete(callback),
            },
          )
        : undefined,
    }),
    noteIndex,
    profile: stubService<LiteratureNotesDeps["profile"]>("Profile", {
      changed: Stream.empty,
    }),
    template: stubService<LiteratureNotesDeps["template"]>("Template", {
      "compile-status-changed": Stream.empty,
    }),
    noteFeature: stubService<LiteratureNotesDeps["noteFeature"]>(
      "NoteFeatureHandle",
      {
        replacedKeys: async () => new Set(),
      },
    ),
  });
  const setType = (name: string, widget: string) => {
    types![name] = widget;
    for (const callback of typesChanged) callback(name);
  };
  const write = async (path: string, properties: Record<string, unknown>) => {
    const file = host.vault.files.get(path) ?? host.vault.addFile(path);
    host.metadataCache.change(file, cache({ properties }));
    await noteIndex.bridge.runPromise(noteIndex.whenSettled);
  };
  const notesHost = owned.use(await makeNotesHost(deps));
  return { notes: notesHost.notes, host, getCache, setType, write };
}

describe("literatureNotes vault properties", () => {
  it("reads a key from the Item's first Literature Note", async () => {
    const { notes, host } = await setup({
      "Doe 2024.md": lit("ITEMAAAA", { status: "reading" }),
      "Doe 2024 (old).md": lit("ITEMAAAA", { status: "read" }),
    });
    host.vault.files.get("Doe 2024.md")!.stat.mtime = 1;

    expect(notes.read("ITEMAAAA", "status", null)).toEqual({
      note: true,
      value: "reading",
    });
  });

  it("tells an Item with no Literature Note from a note without the key", async () => {
    const { notes } = await setup({
      "Doe 2024.md": lit("ITEMAAAA", { other: 1 }),
    });

    expect(notes.read("ITEMBBBB", "status", null)).toEqual({ note: false });
    expect(notes.read("ITEMAAAA", "status", null)).toEqual({
      note: true,
      value: null,
    });
  });

  it("reads the note that holds the view for its own Item, whatever the index ranks first", async () => {
    const { notes, host: vault } = await setup({
      "Doe 2024.md": lit("ITEMAAAA", { status: "reading" }),
      "Doe 2024 (copy).md": lit("ITEMAAAA", { status: "read" }),
      "Roe 2025.md": lit("ITEMBBBB", { status: "reading" }),
    });
    vault.vault.files.get("Doe 2024.md")!.stat.mtime = 1;
    const host = { path: "Doe 2024 (copy).md", itemKey: "ITEMAAAA" };

    expect(notes.read("ITEMAAAA", "status", host)).toEqual({
      note: true,
      value: "read",
    });
    expect(notes.read("ITEMBBBB", "status", host)).toEqual({
      note: true,
      value: "reading",
    });
  });

  it("lists the property names of the Literature Notes, without the Literature Note Property", async () => {
    const { notes } = await setup({
      "A.md": lit("ITEMAAAA", { literatureNote: "A", rating: 3, status: "x" }),
    });

    expect(notes.propertyNames()).toEqual(["rating", "status"]);
  });

  it("infers the type of a property from its first value", async () => {
    const { notes } = await setup({
      "A.md": lit("ITEMAAAA", {
        status: null,
        pages: 12,
        read: true,
        due: "2024-05-01",
      }),
      "B.md": lit("ITEMBBBB", { status: ["a", "b"], title: "x" }),
    });

    expect(notes.propertyType("status")).toBe("multitext");
    expect(notes.propertyType("pages")).toBe("number");
    expect(notes.propertyType("read")).toBe("checkbox");
    expect(notes.propertyType("due")).toBe("date");
    expect(notes.propertyType("title")).toBe("text");
    expect(notes.propertyType("missing")).toBe("text");
  });

  it("infers a date and time with or without seconds, as Obsidian does", async () => {
    const { notes } = await setup({
      "A.md": lit("ITEMAAAA", {
        at: "2024-05-01T10:30",
        stamp: "2024-05-01T10:30:00",
      }),
    });

    expect(notes.propertyType("at")).toBe("datetime");
    expect(notes.propertyType("stamp")).toBe("datetime");
  });

  it("infers an unassigned type from the cell's own value, and from the column's first value for no value", async () => {
    const { notes } = await setup({
      "A.md": lit("ITEMAAAA", { flag: true }),
      "B.md": lit("ITEMBBBB", { flag: "maybe" }),
    });

    expect(notes.propertyType("flag", "maybe")).toBe("text");
    expect(notes.propertyType("flag", true)).toBe("checkbox");
    expect(notes.propertyType("flag", null)).toBe("checkbox");
    expect(notes.propertyType("flag")).toBe("checkbox");
  });

  it("reads the property names again once the Note Index has indexed the notes", async () => {
    const { notes, host } = await setup(
      { "A.md": lit("ITEMAAAA", { status: "unread" }) },
      { scanned: false },
    );
    const listener = signalled();
    const off = notes.on("changed", listener);
    expect(notes.propertyNames()).toEqual([]);

    startup(host);
    await listener.called;
    off();

    expect(listener).toHaveBeenCalledOnce();
    expect(notes.propertyNames()).toEqual(["status"]);
  });

  it("takes the type Obsidian assigns a property over the one its values show", async () => {
    const { notes } = await setup(
      {
        "A.md": lit("ITEMAAAA", {
          pages: "12",
          due: "soon",
          tags2: "x",
          stamp: "a",
        }),
      },
      {
        types: {
          pages: "number",
          due: "date",
          tags2: "multitext",
          stamp: "datetime",
          read: "checkbox",
          cover: "file",
        },
      },
    );

    expect(notes.propertyType("pages")).toBe("number");
    expect(notes.propertyType("pages", "12")).toBe("number");
    expect(notes.propertyType("due")).toBe("date");
    expect(notes.propertyType("tags2")).toBe("multitext");
    expect(notes.propertyType("stamp")).toBe("datetime");
    expect(notes.propertyType("read")).toBe("checkbox");
    expect(notes.propertyType("cover")).toBe("text");
  });

  it("reads the notes once for the types until a frontmatter changes", async () => {
    const { notes, getCache, write } = await setup({
      "A.md": lit("ITEMAAAA", { pages: 12 }),
    });
    notes.propertyType("pages");
    notes.propertyType("pages");
    notes.propertyType("other");
    expect(getCache).toHaveBeenCalledTimes(1);

    const seen: string[] = [];
    const pushed = Promise.withResolvers<void>();
    const off = notes.on("frontmatter-changed", () => {
      seen.push(notes.propertyType("pages"));
      pushed.resolve();
    });

    await write("A.md", lit("ITEMAAAA", { pages: "twelve" }));
    await pushed.promise;
    off();

    expect(seen).toEqual(["text"]);
  });

  it("reads the notes again when a Literature Note is added", async () => {
    const { notes, write } = await setup({});
    const listener = signalled();
    const off = notes.on("changed", listener);

    expect(notes.propertyType("pages")).toBe("text");
    await write("A.md", lit("ITEMAAAA", { pages: 12 }));
    await listener.called;

    expect(notes.propertyType("pages")).toBe("number");
    off();
  });

  it("tells a change of an assigned type as a frontmatter change, and reads it", async () => {
    const { notes, setType } = await setup(
      { "A.md": lit("ITEMAAAA", { pages: "12" }) },
      { types: {} },
    );
    const seen: string[] = [];
    const off = notes.on("frontmatter-changed", () =>
      seen.push(notes.propertyType("pages")),
    );

    expect(notes.propertyType("pages")).toBe("text");
    setType("pages", "number");
    off();
    setType("pages", "text");

    expect(seen).toEqual(["number"]);
  });

  it("tells a frontmatter change of a Literature Note", async () => {
    const { notes, write } = await setup({
      "A.md": lit("ITEMAAAA", { status: "unread" }),
    });
    const listener = signalled();
    const off = notes.on("frontmatter-changed", listener);

    await write("A.md", lit("ITEMAAAA", { status: "reading" }));
    await listener.called;
    off();
    await write("A.md", lit("ITEMAAAA", { status: "read" }));

    expect(listener).toHaveBeenCalledTimes(1);
  });
});

describe("literatureNotes vault property writes", () => {
  async function vault(
    files: Record<string, string>,
    {
      replaced = {},
      cancelled = false,
      canCreate = true,
      openNote,
    }: {
      replaced?: Record<string, string[]>;
      cancelled?: boolean;
      canCreate?: boolean;
      openNote?: LiteratureNotesDeps["openNote"];
    } = {},
  ) {
    const host = createObsidianHost(files);
    const noteIndex = buildNoteIndex(host.app, owned);
    await noteIndex.bridge.runPromise(noteIndex.whenIndexed);
    const replacedKeys = vi.fn(
      async (file: TFile) => new Set(replaced[file.path] ?? []),
    );
    const sources = { profile: testEvent<void>(), template: testEvent<void>() };
    const createNote = vi.fn<
      LiteratureNotesDeps["noteFeature"]["createNoteInteractively"]
    >(async (item) =>
      cancelled
        ? null
        : host.vault.createFile(
            `${item.indexedKey}.md`,
            `---\nzotero-key: ${item.indexedKey}\n---\n`,
          ),
    );
    const hostApp = hostAppParts(host.app);
    const app = stubService<LiteratureNotesDeps["app"]>("App", {
      vault: hostApp.vault,
      metadataTypeManager: undefined,
      metadataCache: stubService<App["metadataCache"]>("MetadataCache", {
        getFileCache: (file: TFile) => host.metadataCache.getFileCache(file),
        getCache: (path: string) =>
          host.metadataCache.getFileCache(host.file(path)),
      }),
      workspace: hostApp.workspace,
    });
    const readsService = owned.use(stubbedReads());
    const reads = new Proxy(readsService.reads, {
      get(target, property, receiver) {
        if (property === "ItemsByIndexedKeys")
          return ({ indexedKeys }: { indexedKeys: readonly string[] }) =>
            Effect.succeed(
              new Map(
                indexedKeys.map((key) => [
                  key,
                  makeItem(
                    { itemType: "journalArticle", key },
                    { key, indexedKey: key },
                  ),
                ]),
              ),
            );
        const member: unknown = Reflect.get(target, property, receiver);
        return member;
      },
    });
    const deps = stubService<LiteratureNotesDeps>("LiteratureNotesDeps", {
      runtime: testRuntime(),
      getFile: (path) => host.app.vault.getFileByPath(path),
      app,
      noteIndex,
      profile: stubService<LiteratureNotesDeps["profile"]>("Profile", {
        changed: sources.profile.stream,
      }),
      template: stubService<LiteratureNotesDeps["template"]>("Template", {
        "compile-status-changed": sources.template.stream,
      }),
      zoteroReads: stubService<LiteratureNotesDeps["zoteroReads"]>(
        "ZoteroReads",
        {
          reads: stubService<LiteratureNotesDeps["zoteroReads"]["reads"]>(
            "ZoteroReadsApi",
            reads,
          ),
        },
      ),
      noteFeature: stubService<LiteratureNotesDeps["noteFeature"]>(
        "NoteFeatureHandle",
        { createNoteInteractively: createNote, replacedKeys },
      ),
      canCreate,
      ...(openNote && { openNote }),
    });
    const notesHost = owned.use(await makeNotesHost(deps));
    return {
      host,
      replaced,
      replacedKeys,
      changed: (of: "profile" | "template") => {
        sources[of].emit();
      },
      notes: notesHost.notes,
      write: notesHost.write,
      run: notesHost.run,
      createNote,
    };
  }

  it("offers Create for an Item with no note while the host can create one, and No note while it cannot", async () => {
    const files = { "A.md": "---\nzotero-key: ITEMAAAA\n---\n" };
    const able = await vault(files);
    const unable = await vault(files, { canCreate: false });

    expect(noteCellState(able.notes, "ITEMAAAA")).toBe("note");
    expect(noteCellState(able.notes, "ITEMBBBB")).toBe("create");
    expect(noteCellState(unable.notes, "ITEMAAAA")).toBe("note");
    expect(noteCellState(unable.notes, "ITEMBBBB")).toBe("no-note");
    await expect(
      unable.write({
        itemKey: "ITEMBBBB",
        name: "status",
        value: "read",
        host: null,
      }),
    ).resolves.toBe("cancelled");
    expect(unable.createNote).not.toHaveBeenCalled();
    expect(unable.host.vault.getFileByPath("ITEMBBBB.md")).toBeNull();
  });

  it("opens an Item's Literature Note through the host's navigation", async () => {
    const openNote = vi.fn<LiteratureNotesDeps["openNote"] & {}>(
      () => Effect.void,
    );
    const { notes, run } = await vault(
      { "A.md": "---\nzotero-key: ITEMAAAA\n---\n" },
      { openNote },
    );
    const note = notes.find("ITEMAAAA")!;

    await run(notes.open(note, stubService<MouseEvent>("MouseEvent", {})));

    expect(openNote).toHaveBeenCalledExactlyOnceWith(note, false);
  });

  it("writes only the edited key of the Item's Literature Note", async () => {
    const { host, write } = await vault({
      "A.md":
        "---\nzotero-key: ITEMAAAA\ntitle: Rules\nstatus: unread\nrating: 3\n---\nBody\n",
    });

    await expect(
      write({
        itemKey: "ITEMAAAA",
        name: "status",
        value: "read",
        host: null,
      }),
    ).resolves.toBe("written");

    expect(host.text("A.md")).toBe(
      "---\nzotero-key: ITEMAAAA\ntitle: Rules\nstatus: read\nrating: 3\n---\nBody\n",
    );
  });

  it("writes an open note in its editor", async () => {
    const { host, write } = await vault({
      "A.md": "---\nzotero-key: ITEMAAAA\nstatus: unread\n---\nSaved\n",
    });
    const editor = openTextFileView(host, host.file("A.md"));
    editor.edit("---\nzotero-key: ITEMAAAA\nstatus: unread\n---\nTyped\n");

    await write({
      itemKey: "ITEMAAAA",
      name: "status",
      value: "read",
      host: null,
    });

    expect(editor.getViewData()).toBe(
      "---\nzotero-key: ITEMAAAA\nstatus: read\n---\nTyped\n",
    );
  });

  it("keeps a cleared key, with no value", async () => {
    const { host, write } = await vault({
      "A.md": "---\nzotero-key: ITEMAAAA\nstatus: unread\nrating: 3\n---\n",
    });

    await write({
      itemKey: "ITEMAAAA",
      name: "status",
      value: null,
      host: null,
    });

    expect(
      host.metadataCache.getFileCache(host.file("A.md"))?.frontmatter,
    ).toEqual({ "zotero-key": "ITEMAAAA", status: null, rating: 3 });
  });

  it("writes the note that holds the view for its own Item", async () => {
    const { host, write } = await vault({
      "A (copy).md": "---\nzotero-key: ITEMAAAA\nstatus: unread\n---\n",
      "A.md": "---\nzotero-key: ITEMAAAA\nstatus: unread\n---\n",
    });

    await write({
      itemKey: "ITEMAAAA",
      name: "status",
      value: "read",
      host: {
        path: "A (copy).md",
        itemKey: "ITEMAAAA",
      },
    });

    expect(host.text("A (copy).md")).toBe(
      "---\nzotero-key: ITEMAAAA\nstatus: read\n---\n",
    );
    expect(host.text("A.md")).toBe(
      "---\nzotero-key: ITEMAAAA\nstatus: unread\n---\n",
    );
  });

  it("creates the Literature Note of an Item with none, then writes the key to it", async () => {
    const { host, write, createNote } = await vault({});

    await expect(
      write({
        itemKey: "ITEMAAAA",
        name: "status",
        value: "read",
        host: null,
      }),
    ).resolves.toBe("created");

    expect(createNote).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ indexedKey: "ITEMAAAA" }),
    );
    expect(host.text("ITEMAAAA.md")).toBe(
      "---\nzotero-key: ITEMAAAA\nstatus: read\n---\n",
    );
  });

  it("creates the note but writes no key its Profile replaces", async () => {
    const { host, write } = await vault(
      {},
      { replaced: { "ITEMAAAA.md": ["status"] } },
    );

    await expect(
      write({
        itemKey: "ITEMAAAA",
        name: "status",
        value: "read",
        host: null,
      }),
    ).resolves.toBe("managed");

    expect(host.text("ITEMAAAA.md")).toBe("---\nzotero-key: ITEMAAAA\n---\n");
  });

  it("writes no key the note's Profile replaces", async () => {
    const { host, write } = await vault(
      { "A.md": "---\nzotero-key: ITEMAAAA\nstatus: unread\n---\n" },
      { replaced: { "A.md": ["status"] } },
    );

    await expect(
      write({
        itemKey: "ITEMAAAA",
        name: "status",
        value: "read",
        host: null,
      }),
    ).resolves.toBe("managed");

    expect(host.text("A.md")).toBe(
      "---\nzotero-key: ITEMAAAA\nstatus: unread\n---\n",
    );
  });

  it("creates and writes nothing when the creation is cancelled", async () => {
    const { host, write, createNote } = await vault({}, { cancelled: true });

    await expect(
      write({
        itemKey: "ITEMAAAA",
        name: "status",
        value: "read",
        host: null,
      }),
    ).resolves.toBe("cancelled");

    expect(createNote).toHaveBeenCalledOnce();
    expect(host.vault.getMarkdownFiles()).toEqual([]);
  });

  it("tells a key the note's own Profile replaces, once its Profile is read, and says so", async () => {
    const { notes } = await vault(
      {
        "A.md": "---\nzotero-key: ITEMAAAA\n---\n",
        "B.md": "---\nzotero-key: ITEMBBBB\n---\n",
      },
      { replaced: { "A.md": ["status"] } },
    );
    const listener = signalled();
    const off = notes.on("frontmatter-changed", listener);

    expect(notes.managed("ITEMAAAA", "status", null)).toBe(false);
    await listener.called;
    off();

    expect(notes.managed("ITEMAAAA", "status", null)).toBe(true);
    expect(notes.managed("ITEMAAAA", "rating", null)).toBe(false);
    const readB = nextChange(notes);
    notes.managed("ITEMBBBB", "status", null);
    await readB;
    expect(notes.managed("ITEMBBBB", "status", null)).toBe(false);
    expect(notes.managed("ITEMDDDD", "status", null)).toBe(false);
  });

  it("updates managed cells when a renamed note's delayed Profile read finishes", async () => {
    const { host, notes, replacedKeys } = await vault(
      { "A.md": "---\nzotero-key: ITEMAAAA\n---\n" },
      { replaced: { "A.md": ["status"] } },
    );
    const shown = vi.fn(() => notes.managed("ITEMAAAA", "status", null));
    const off = notes.on("frontmatter-changed", shown);
    owned.defer(off);
    await untilChange(notes, () => notes.managed("ITEMAAAA", "status", null));
    expect(shown).toHaveReturnedWith(true);

    const started = Promise.withResolvers<void>();
    const completed = Promise.withResolvers<Set<string>>();
    replacedKeys.mockImplementation(async (file) => {
      expect(file.path).toBe("Renamed.md");
      started.resolve();
      return completed.promise;
    });
    const file = host.file("A.md");
    host.vault.renameFile("A.md", "Renamed.md");
    expect(host.file("Renamed.md")).toBe(file);
    expect(notes.managed("ITEMAAAA", "status", null)).toBe(false);
    await started.promise;
    shown.mockClear();
    const settled = nextChange(notes);
    completed.resolve(new Set(["status"]));
    await settled;
    expect(shown).toHaveReturnedWith(true);
    expect(shown).toHaveBeenCalledTimes(1);
  });

  it("keeps a managed cell managed while its note's Profile is read again", async () => {
    const { host, notes, replacedKeys } = await vault(
      { "A.md": "---\nzotero-key: ITEMAAAA\n---\n" },
      { replaced: { "A.md": ["status"] } },
    );
    owned.defer(notes.on("frontmatter-changed", () => {}));
    await untilChange(notes, () => notes.managed("ITEMAAAA", "status", null));

    const started = Promise.withResolvers<void>();
    const completed = Promise.withResolvers<Set<string>>();
    replacedKeys.mockImplementation(async () => {
      started.resolve();
      return completed.promise;
    });
    await host.vault.modify(
      host.file("A.md"),
      "---\nzotero-key: ITEMAAAA\nprojects: reading\n---\n",
    );
    await started.promise;

    const whileRead = notes.managed("ITEMAAAA", "status", null);
    const settled = nextChange(notes);
    completed.resolve(new Set());
    await settled;
    expect(whileRead).toBe(true);
    expect(notes.managed("ITEMAAAA", "status", null)).toBe(false);
  });

  it("reads a note's Profile once, and again when that note's frontmatter changes", async () => {
    const { host, notes, replaced, replacedKeys } = await vault(
      {
        "A.md": "---\nzotero-key: ITEMAAAA\n---\n",
        "B.md": "---\nzotero-key: ITEMBBBB\n---\n",
      },
      { replaced: { "A.md": ["status"] } },
    );
    const read = async (itemKey: string) => {
      notes.managed(itemKey, "status", null);
      await replacedKeys.mock.results.at(-1)!.value;
    };
    await read("ITEMAAAA");
    await read("ITEMBBBB");
    expect(notes.managed("ITEMAAAA", "status", null)).toBe(true);
    expect(notes.managed("ITEMAAAA", "rating", null)).toBe(false);
    expect(replacedKeys).toHaveBeenCalledTimes(2);

    replaced["A.md"] = [];
    const told = nextChange(notes);
    await host.vault.modify(
      host.file("A.md"),
      "---\nzotero-key: ITEMAAAA\nzotlit-profile: other\n---\n",
    );
    await told;
    await read("ITEMAAAA");

    expect(notes.managed("ITEMAAAA", "status", null)).toBe(false);
    notes.managed("ITEMBBBB", "status", null);
    expect(replacedKeys).toHaveBeenCalledTimes(3);
  });

  it.each(["profile", "template"] as const)(
    "reads every note's Profile again when a %s changes, and says so",
    async (of) => {
      const { notes, replaced, changed } = await vault(
        { "A.md": "---\nzotero-key: ITEMAAAA\n---\n" },
        { replaced: { "A.md": [] } },
      );
      const first = nextChange(notes);
      notes.managed("ITEMAAAA", "status", null);
      await first;
      const listener = signalled();
      const off = notes.on("frontmatter-changed", listener);

      replaced["A.md"] = ["status"];
      changed(of);
      await listener.called;
      await untilChange(notes, () => notes.managed("ITEMAAAA", "status", null));
      off();
    },
  );

  it("reads the host note's own Profile for its Item", async () => {
    const { notes } = await vault(
      {
        "A (copy).md": "---\nzotero-key: ITEMAAAA\n---\n",
        "A.md": "---\nzotero-key: ITEMAAAA\n---\n",
      },
      { replaced: { "A (copy).md": ["status"] } },
    );
    const host = { path: "A (copy).md", itemKey: "ITEMAAAA" };

    await untilChange(notes, () => notes.managed("ITEMAAAA", "status", host));
  });
});
