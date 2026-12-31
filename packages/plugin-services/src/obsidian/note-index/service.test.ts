import { it } from "@effect/vitest";
import { Cause, Effect, Exit, Stream } from "effect";
import type { CachedMetadata } from "obsidian";
import { describe, expect } from "vitest";

import { MemoryMetadataCache } from "@zotlit/obsidian-kit/__fixtures__/obsidian-metadata-cache.ts";
import type { ProfileId } from "@zotlit/obsidian-kit/profile-stamp.ts";
import { subscribe } from "@zotlit/plugin-kernel/effect-stream.ts";

import {
  makeHarness,
  startup,
  cache,
  paths,
  makeFile,
} from "./__fixtures__/note-index.ts";
import type { ReadingProgress } from "./service.ts";
import { isLiteratureNote, resolveIndexedKey } from "./service.ts";

const ITEM_A = "ABCD2345";
const ITEM_B = "ZZZ99999";

it.effect(
  "returns Literature and Imported Notes separately by Profile ID, following stamp edits",
  () =>
    Effect.gen(function* () {
      const profile = "Bk3Qn7XvT2Lp" as ProfileId;
      const { service, metadataCache, vault } = yield* makeHarness(
        {
          "Book.md": {
            frontmatter: {
              "zotero-key": ITEM_A,
              "zotlit-profile": `Old label (${profile})`,
            },
          },
          "Import.md": {
            frontmatter: {
              "zotero-note-key": ITEM_B,
              "zotlit-profile": profile,
            },
          },
          "Default.md": { frontmatter: { "zotero-key": "DFLT2345" } },
          "Scratch.md": { frontmatter: { "zotlit-profile": profile } },
          "Unknown.md": {
            frontmatter: {
              "zotero-key": "UNKN2345",
              "zotlit-profile": "unrecognized",
            },
          },
        },
        { enabledAtRuntime: true },
      );
      const notes = service.bridge.runSync(service.getNotesByProfile(profile));
      expect(paths(notes.literatureNotes)).toEqual(["Book.md"]);
      expect(paths(notes.importedNotes)).toEqual(["Import.md"]);
      expect(
        paths(
          service.bridge.runSync(service.getNotesByProfile("default"))
            .literatureNotes,
        ),
      ).toEqual(["Default.md"]);
      metadataCache.change(vault.files.get("Book.md")!, {
        frontmatter: { "zotero-key": ITEM_A },
      });
      expect(
        service.bridge.runSync(service.getNotesByProfile(profile))
          .literatureNotes,
      ).toEqual([]);
      expect(
        paths(
          service.bridge.runSync(service.getNotesByProfile("default"))
            .literatureNotes,
        ).sort(),
      ).toEqual(["Book.md", "Default.md"]);
    }),
);

describe("NoteIndex", () => {
  it.effect(
    "keeps Obsidian's order of a metadata change and a vault rename in one tick",
    () =>
      Effect.gen(function* () {
        const { service, vault, metadataCache } = yield* makeHarness(
          { "draft.md": {} },
          { enabledAtRuntime: true },
        );
        const changes: string[] = [];
        subscribe(
          service.runtime,
          service.changes.pipe(
            Stream.filter(
              (change): change is Extract<typeof change, { file: unknown }> =>
                change.type === "changed",
            ),
            Stream.map((change) => change.file),
          ),
          (file) => changes.push(`changed ${file.path}`),
        );
        subscribe(
          service.runtime,
          service.changes.pipe(
            Stream.filter(
              (change): change is Extract<typeof change, { file: unknown }> =>
                change.type === "frontmatter-changed",
            ),
            Stream.map((change) => change.file),
          ),
          (file) => changes.push(`frontmatter ${file.path}`),
        );

        const file = vault.files.get("draft.md")!;
        metadataCache.change(file, cache({ itemKey: ITEM_A }));
        vault.renameFile("draft.md", "paper.md");
        yield* Effect.promise(() =>
          service.bridge.runPromise(service.whenSettled),
        );

        expect(changes).toEqual([
          "changed draft.md",
          "frontmatter draft.md",
          "changed paper.md",
        ]);
        expect(
          paths(service.bridge.runSync(service.getNotesByItemKey(ITEM_A))),
        ).toEqual(["paper.md"]);
      }),
  );

  it.effect(
    "keeps Obsidian's order of a vault rename and a metadata change in one tick",
    () =>
      Effect.gen(function* () {
        const { service, vault, metadataCache } = yield* makeHarness(
          { "draft.md": {} },
          { enabledAtRuntime: true },
        );
        const changes: string[] = [];
        subscribe(
          service.runtime,
          service.changes.pipe(
            Stream.filter(
              (change): change is Extract<typeof change, { file: unknown }> =>
                change.type === "changed",
            ),
            Stream.map((change) => change.file),
          ),
          (file) => changes.push(`changed ${file.path}`),
        );
        subscribe(
          service.runtime,
          service.changes.pipe(
            Stream.filter(
              (change): change is Extract<typeof change, { file: unknown }> =>
                change.type === "frontmatter-changed",
            ),
            Stream.map((change) => change.file),
          ),
          (file) => changes.push(`frontmatter ${file.path}`),
        );

        const file = vault.renameFile("draft.md", "paper.md");
        metadataCache.change(file, cache({ itemKey: ITEM_A }));
        yield* Effect.promise(() =>
          service.bridge.runPromise(service.whenSettled),
        );

        expect(changes).toEqual(["changed paper.md", "frontmatter paper.md"]);
        expect(
          paths(service.bridge.runSync(service.getNotesByItemKey(ITEM_A))),
        ).toEqual(["paper.md"]);
      }),
  );

  it.effect(
    "drops a note once for a vault delete and the cache's deleted in one tick",
    () =>
      Effect.gen(function* () {
        const { service, vault, metadataCache } = yield* makeHarness(
          { "paper.md": cache({ itemKey: ITEM_A }) },
          { enabledAtRuntime: true },
        );
        const changes: string[] = [];
        subscribe(
          service.runtime,
          service.changes.pipe(
            Stream.filter(
              (change): change is Extract<typeof change, { file: unknown }> =>
                change.type === "changed",
            ),
            Stream.map((change) => change.file),
          ),
          (file) => changes.push(file.path),
        );

        const file = vault.files.get("paper.md")!;
        vault.deleteFile("paper.md");
        metadataCache.delete(file);
        yield* Effect.promise(() =>
          service.bridge.runPromise(service.whenSettled),
        );

        expect(changes).toEqual(["paper.md"]);
        expect(
          service.bridge.runSync(service.getNotesByItemKey(ITEM_A)),
        ).toEqual([]);
      }),
  );

  it.effect(
    "keeps Obsidian's order of layout-ready and a metadata change in one tick",
    () =>
      Effect.gen(function* () {
        const { service, vault, metadataCache, workspace } = yield* makeHarness(
          { "paper.md": cache({ itemKey: ITEM_A }) },
          { enabledAtRuntime: false },
        );
        metadataCache.watchVault(vault);
        metadataCache.resolve();
        const changes: string[] = [];
        subscribe(
          service.runtime,
          service.changes.pipe(
            Stream.filter((change) => change.type === "indexed"),
            Stream.map(() => undefined),
          ),
          () => changes.push("indexed"),
        );
        subscribe(
          service.runtime,
          service.changes.pipe(
            Stream.filter(
              (change): change is Extract<typeof change, { file: unknown }> =>
                change.type === "frontmatter-changed",
            ),
            Stream.map((change) => change.file),
          ),
          (file) => changes.push(`frontmatter ${file.path}`),
        );

        const file = vault.files.get("paper.md")!;
        workspace.layoutReady();
        metadataCache.change(file, cache({ itemKey: ITEM_B }));
        yield* Effect.promise(() =>
          service.bridge.runPromise(service.whenSettled),
        );

        expect(changes).toEqual(["indexed", "frontmatter paper.md"]);
        expect(
          service.bridge.runSync(service.getNotesByItemKey(ITEM_A)),
        ).toEqual([]);
        expect(
          paths(service.bridge.runSync(service.getNotesByItemKey(ITEM_B))),
        ).toEqual(["paper.md"]);
      }),
  );

  it.effect("counts the notes that Obsidian reads while it settles", () =>
    Effect.gen(function* () {
      const { service, vault, metadataCache } = yield* makeHarness(
        { "read.md": cache({ itemKey: ITEM_A }) },
        { enabledAtRuntime: true },
      );
      const progress: ReadingProgress[] = [];
      const settle = service.settle((reading) => progress.push(reading));
      yield* Effect.promise(() => service.bridge.runPromise(settle));
      expect(progress).toEqual([]);

      const added = ["one.md", "two.md"].map((path) => vault.addFile(path));
      metadataCache.clean = false;
      const settling = service.bridge.runPromise(settle);
      for (const file of [vault.files.get("read.md")!, ...added])
        metadataCache.change(file, cache({ itemKey: ITEM_B }));
      metadataCache.resolve();
      yield* Effect.promise(() => settling);
      expect(progress).toEqual([
        { read: 0, total: 2 },
        { read: 1, total: 2 },
        { read: 2, total: 2 },
      ]);
    }),
  );

  it.effect("runs the Full Scan at once when enabled at runtime", () =>
    Effect.gen(function* () {
      const { service } = yield* makeHarness(
        {
          "paper.md": cache({ itemKey: ITEM_A }),
        },
        { enabledAtRuntime: true },
      );

      expect(
        paths(service.bridge.runSync(service.getNotesByItemKey(ITEM_A))),
      ).toEqual(["paper.md"]);
    }),
  );

  it.effect("waits for cache completion when loaded during startup", () =>
    Effect.gen(function* () {
      const { metadataCache, workspace, service, vault } = yield* makeHarness(
        {
          "paper.md": cache({ itemKey: ITEM_A }),
        },
        { enabledAtRuntime: false },
      );

      expect(service.bridge.runSync(service.getNotesByItemKey(ITEM_A))).toEqual(
        [],
      );

      startup({ metadataCache, workspace, vault });

      expect(
        paths(service.bridge.runSync(service.getNotesByItemKey(ITEM_A))),
      ).toEqual(["paper.md"]);
    }),
  );

  it.effect(
    "says indexed, not changed for each note, once the Full Scan has read the notes the cache held at startup",
    () =>
      Effect.gen(function* () {
        const { metadataCache, workspace, service, vault } = yield* makeHarness(
          { "paper.md": cache({ itemKey: ITEM_A }) },
          { enabledAtRuntime: false },
        );
        const heard: string[] = [];
        subscribe(
          service.runtime,
          service.changes.pipe(
            Stream.filter(
              (change): change is Extract<typeof change, { file: unknown }> =>
                change.type === "changed",
            ),
            Stream.map((change) => change.file),
          ),
          (file) => heard.push(`changed ${file.path}`),
        );
        subscribe(
          service.runtime,
          service.changes.pipe(
            Stream.filter((change) => change.type === "indexed"),
            Stream.map(() => undefined),
          ),
          () => heard.push("indexed"),
        );
        startup({ metadataCache, workspace, vault });
        expect(heard).toEqual(["indexed"]);
      }),
  );

  it.effect("whenIndexed resolves immediately once the Full Scan has run", () =>
    Effect.gen(function* () {
      const { service } = yield* makeHarness(
        { "paper.md": cache({ itemKey: ITEM_A }) },
        { enabledAtRuntime: true },
      );

      yield* Effect.promise(() =>
        expect(
          service.bridge.runPromise(service.whenIndexed),
        ).resolves.toBeUndefined(),
      );
    }),
  );

  it.effect(
    "whenIndexed waits for the Full Scan when loaded during startup",
    () =>
      Effect.gen(function* () {
        const { metadataCache, workspace, service, vault } = yield* makeHarness(
          { "paper.md": cache({ itemKey: ITEM_A }) },
          { enabledAtRuntime: false },
        );

        let settled = false;
        const gate = service.bridge.runPromise(service.whenIndexed).then(() => {
          settled = true;
        });
        expect(settled).toBe(false);

        startup({ metadataCache, workspace, vault });
        yield* Effect.promise(() => gate);
        expect(
          paths(service.bridge.runSync(service.getNotesByItemKey(ITEM_A))),
        ).toEqual(["paper.md"]);
      }),
  );

  it.effect(
    "tells its consumers when the Full Scan has indexed the notes",
    () =>
      Effect.gen(function* () {
        const { metadataCache, workspace, service, vault } = yield* makeHarness(
          { "paper.md": cache({ itemKey: ITEM_A }) },
          { enabledAtRuntime: false },
        );
        const seen: string[][] = [];
        subscribe(
          service.runtime,
          service.changes.pipe(
            Stream.filter((change) => change.type === "indexed"),
            Stream.map(() => undefined),
          ),
          () =>
            seen.push(
              paths(service.bridge.runSync(service.getNotesByItemKey(ITEM_A))),
            ),
        );

        startup({ metadataCache, workspace, vault });

        expect(seen).toEqual([["paper.md"]]);
      }),
  );

  it.effect(
    "keeps per-file mappings when the cache resolves again after the Full Scan",
    () =>
      Effect.gen(function* () {
        const { metadataCache, workspace, service, vault } = yield* makeHarness(
          {
            "paper.md": cache({ itemKey: ITEM_A }),
          },
        );
        startup({ metadataCache, workspace, vault });

        metadataCache.setCache("paper.md", cache({ itemKey: ITEM_B }));
        metadataCache.resolve();

        expect(
          paths(service.bridge.runSync(service.getNotesByItemKey(ITEM_A))),
        ).toEqual(["paper.md"]);
        expect(
          service.bridge.runSync(service.getNotesByItemKey(ITEM_B)),
        ).toEqual([]);
      }),
  );

  it.effect("updates indices and emits changed for metadata edits", () =>
    Effect.gen(function* () {
      const { service, vault, metadataCache, workspace } = yield* makeHarness({
        "paper.md": cache({}),
      });
      startup({ metadataCache, workspace, vault });
      const changed: string[] = [];
      subscribe(
        service.runtime,
        service.changes.pipe(
          Stream.filter(
            (change): change is Extract<typeof change, { file: unknown }> =>
              change.type === "changed",
          ),
          Stream.map((change) => change.file),
        ),
        (file) => changed.push(file.path),
      );

      metadataCache.change(
        vault.files.get("paper.md")!,
        cache({ itemKey: ITEM_A }),
      );

      expect(changed).toEqual(["paper.md"]);
      expect(
        paths(service.bridge.runSync(service.getNotesByItemKey(ITEM_A))),
      ).toEqual(["paper.md"]);
    }),
  );

  it.effect("does not emit changed for no-op metadata updates", () =>
    Effect.gen(function* () {
      const { service, vault, metadataCache, workspace } = yield* makeHarness({
        "paper.md": cache({ itemKey: ITEM_A }),
      });
      startup({ metadataCache, workspace, vault });
      const changed: string[] = [];
      subscribe(
        service.runtime,
        service.changes.pipe(
          Stream.filter(
            (change): change is Extract<typeof change, { file: unknown }> =>
              change.type === "changed",
          ),
          Stream.map((change) => change.file),
        ),
        (file) => changed.push(file.path),
      );

      metadataCache.change(
        vault.files.get("paper.md")!,
        cache({ itemKey: ITEM_A }),
      );

      expect(changed).toEqual([]);
    }),
  );

  it.effect(
    "emits neither changed nor indexed when typing edits the body of a Literature Note or of an ordinary note",
    () =>
      Effect.gen(function* () {
        const { service, vault, metadataCache, workspace } = yield* makeHarness(
          {
            "paper.md": cache({ itemKey: ITEM_A }),
            "draft.md": cache({}),
          },
        );
        startup({ metadataCache, workspace, vault });
        const types: string[] = [];
        subscribe(service.runtime, service.changes, (change) =>
          types.push(change.type),
        );

        for (const path of ["paper.md", "draft.md"]) {
          const file = vault.files.get(path)!;
          file.stat = { ...file.stat, mtime: file.stat.mtime + 1, size: 10 };
          metadataCache.change(file, {
            ...cache(path === "paper.md" ? { itemKey: ITEM_A } : {}),
            links: [],
          });
        }

        expect(types).toEqual([]);
      }),
  );

  it.effect(
    "emits frontmatter-changed for any frontmatter edit of a tracked note, beside changed for its Indexed Key",
    () =>
      Effect.gen(function* () {
        const { service, vault, metadataCache } = yield* makeHarness(
          {
            "paper.md": cache({
              itemKey: ITEM_A,
              properties: { status: "new" },
            }),
            "Import.md": { frontmatter: { "zotero-note-key": ITEM_B } },
          },
          { enabledAtRuntime: true },
        );
        const changed: string[] = [];
        const frontmatter: string[] = [];
        subscribe(
          service.runtime,
          service.changes.pipe(
            Stream.filter(
              (change): change is Extract<typeof change, { file: unknown }> =>
                change.type === "changed",
            ),
            Stream.map((change) => change.file),
          ),
          (file) => changed.push(file.path),
        );
        subscribe(
          service.runtime,
          service.changes.pipe(
            Stream.filter(
              (change): change is Extract<typeof change, { file: unknown }> =>
                change.type === "frontmatter-changed",
            ),
            Stream.map((change) => change.file),
          ),
          (file) => frontmatter.push(file.path),
        );

        metadataCache.change(
          vault.files.get("paper.md")!,
          cache({ itemKey: ITEM_A, properties: { status: "read" } }),
        );
        metadataCache.change(vault.files.get("Import.md")!, {
          frontmatter: { "zotero-note-key": ITEM_B, rating: 3 },
        });
        expect(frontmatter).toEqual(["paper.md", "Import.md"]);
        expect(changed).toEqual([]);

        metadataCache.change(
          vault.files.get("paper.md")!,
          cache({ itemKey: ITEM_B, properties: { status: "read" } }),
        );
        expect(frontmatter).toEqual(["paper.md", "Import.md", "paper.md"]);
        expect(changed).toEqual(["paper.md"]);
      }),
  );

  it.effect(
    "emits no frontmatter-changed for an edit that leaves the frontmatter as it was, or for an untracked note",
    () =>
      Effect.gen(function* () {
        const { service, vault, metadataCache } = yield* makeHarness(
          {
            "paper.md": cache({
              itemKey: ITEM_A,
              properties: { status: "new" },
            }),
            "scratch.md": cache({ properties: { status: "new" } }),
          },
          { enabledAtRuntime: true },
        );
        const frontmatter: string[] = [];
        subscribe(
          service.runtime,
          service.changes.pipe(
            Stream.filter(
              (change): change is Extract<typeof change, { file: unknown }> =>
                change.type === "frontmatter-changed",
            ),
            Stream.map((change) => change.file),
          ),
          (file) => frontmatter.push(file.path),
        );

        metadataCache.change(
          vault.files.get("paper.md")!,
          cache({ itemKey: ITEM_A, properties: { status: "new" } }),
        );
        metadataCache.change(
          vault.files.get("scratch.md")!,
          cache({ properties: { status: "read" } }),
        );

        expect(frontmatter).toEqual([]);
      }),
  );

  it.effect(
    "lists the property names of the Literature Notes but the reserved and system keys, following edits",
    () =>
      Effect.gen(function* () {
        const { service, vault, metadataCache } = yield* makeHarness(
          {
            "a.md": cache({
              itemKey: ITEM_A,
              properties: {
                status: "read",
                tags: ["x"],
                aliases: ["y"],
                cssclasses: ["z"],
                "zotlit-profile": "default",
                "zotero-lastmod": "2026-01-01",
                "zotlit-csl": "apa",
                rating: 3,
              },
            }),
            "b.md": cache({
              itemKey: ITEM_B,
              properties: { "Reading status": 1 },
            }),
            "Import.md": {
              frontmatter: { "zotero-note-key": "NOTE2345", imported: true },
            },
            "scratch.md": cache({ properties: { draft: true } }),
          },
          { enabledAtRuntime: true },
        );

        expect(service.bridge.runSync(service.getPropertyNames)).toEqual([
          "rating",
          "Reading status",
          "status",
        ]);

        metadataCache.change(
          vault.files.get("b.md")!,
          cache({ itemKey: ITEM_B, properties: { priority: "high" } }),
        );
        expect(service.bridge.runSync(service.getPropertyNames)).toEqual([
          "priority",
          "rating",
          "status",
        ]);
      }),
  );

  it.effect("moves a file from the old item key to the new item key", () =>
    Effect.gen(function* () {
      const { service, vault, metadataCache, workspace } = yield* makeHarness({
        "paper.md": cache({ itemKey: ITEM_A }),
      });
      startup({ metadataCache, workspace, vault });

      metadataCache.change(
        vault.files.get("paper.md")!,
        cache({ itemKey: ITEM_B }),
      );

      expect(service.bridge.runSync(service.getNotesByItemKey(ITEM_A))).toEqual(
        [],
      );
      expect(
        paths(service.bridge.runSync(service.getNotesByItemKey(ITEM_B))),
      ).toEqual(["paper.md"]);
    }),
  );

  it.effect(
    "whenIndexed settles when the service is disposed before the Full Scan",
    () =>
      Effect.gen(function* () {
        const { service, close } = yield* makeHarness({
          "paper.md": cache({ itemKey: ITEM_A }),
        });
        const gate = service.bridge.runPromiseExit(service.whenIndexed);

        yield* Effect.promise(() => close());

        const exit = yield* Effect.promise(() => gate);
        expect(
          Exit.isFailure(exit) && Cause.hasInterruptsOnly(exit.cause),
        ).toBe(true);
      }),
  );

  it.effect("whenIndexed settles on an empty vault", () =>
    Effect.gen(function* () {
      const { service, metadataCache, workspace, vault } = yield* makeHarness(
        {},
      );

      startup({ metadataCache, workspace, vault });

      yield* Effect.promise(() =>
        expect(
          service.bridge.runPromise(service.whenIndexed),
        ).resolves.toBeUndefined(),
      );
      expect(service.bridge.runSync(service.getIndexedItemKeys)).toEqual([]);
    }),
  );

  it.effect("orders shared-key notes by mtime descending, then path", () =>
    Effect.gen(function* () {
      const { service, vault, metadataCache, workspace } = yield* makeHarness({
        "old.md": cache({ itemKey: ITEM_A }),
        "new.md": cache({ itemKey: ITEM_A }),
        "tie-b.md": cache({ itemKey: ITEM_A }),
        "tie-a.md": cache({ itemKey: ITEM_A }),
      });
      vault.files.get("old.md")!.stat.mtime = 100;
      vault.files.get("new.md")!.stat.mtime = 200;
      startup({ metadataCache, workspace, vault });

      expect(
        paths(service.bridge.runSync(service.getNotesByItemKey(ITEM_A))),
      ).toEqual(["new.md", "old.md", "tie-a.md", "tie-b.md"]);
    }),
  );

  it.effect("drops the item index on delete", () =>
    Effect.gen(function* () {
      const { service, vault, metadataCache, workspace } = yield* makeHarness({
        "paper.md": cache({ itemKey: ITEM_A }),
      });
      startup({ metadataCache, workspace, vault });

      vault.deleteFile("paper.md");

      expect(service.bridge.runSync(service.getNotesByItemKey(ITEM_A))).toEqual(
        [],
      );
    }),
  );

  it.effect("checks literature notes from frontmatter only", () =>
    Effect.gen(function* () {
      const host = yield* makeHarness({
        "paper.md": cache({ itemKey: ITEM_A }),
        "invalid.md": cache({ itemKey: "INVALID" }),
      });

      expect(isLiteratureNote(host.vault.files.get("paper.md")!, host)).toBe(
        true,
      );
      expect(isLiteratureNote("paper.md", host)).toBe(true);
      expect(isLiteratureNote("invalid.md", host)).toBe(false);
    }),
  );

  it("resolves a linkpath to the Indexed Key of the Literature Note it points at", () => {
    const metadataCache = new MemoryMetadataCache();
    for (const [linkpath, fileCache] of [
      ["Doe 2024", cache({ itemKey: ITEM_A })],
      ["Ordinary", cache({})],
    ] as const) {
      metadataCache.setCache(`${linkpath}.md`, fileCache);
      metadataCache.links.set(linkpath, makeFile(`${linkpath}.md`));
    }
    const host = { metadataCache };

    expect(resolveIndexedKey("Doe 2024", "source.md", host)).toBe(ITEM_A);
    expect(resolveIndexedKey("Ordinary", "source.md", host)).toBeNull();
    expect(resolveIndexedKey("Missing", "source.md", host)).toBeNull();
  });
});

describe.each([
  { load: "during startup", enabledAtRuntime: false },
  { load: "at runtime", enabledAtRuntime: true },
])("NoteIndex after a rename, loaded $load", ({ enabledAtRuntime }) => {
  const loaded = Effect.fn("fixture.loaded")(function* (
    files: Record<string, CachedMetadata>,
  ) {
    const harness = yield* makeHarness(files, { enabledAtRuntime });
    if (!enabledAtRuntime) startup(harness);
    const changed: string[] = [];
    subscribe(
      harness.service.runtime,
      harness.service.changes.pipe(
        Stream.filter(
          (change): change is Extract<typeof change, { file: unknown }> =>
            change.type === "changed",
        ),
        Stream.map((change) => change.file),
      ),
      (file) => changed.push(file.path),
    );
    return { ...harness, changed };
  });

  it.effect(
    "keeps a moved Literature Note under its key and says it moved",
    () =>
      Effect.gen(function* () {
        const { service, vault, changed } = yield* loaded({
          "literatures/paper.md": cache({ itemKey: ITEM_A }),
        });

        vault.renameFile("literatures/paper.md", "Drafts/moved.md");
        yield* Effect.promise(() =>
          service.bridge.runPromise(service.whenSettled),
        );
        expect(
          paths(service.bridge.runSync(service.getNotesByItemKey(ITEM_A))),
        ).toEqual(["Drafts/moved.md"]);
        expect(changed).toEqual(["Drafts/moved.md"]);

        vault.renameFile("Drafts/moved.md", "literatures/paper.md");
        yield* Effect.promise(() =>
          service.bridge.runPromise(service.whenSettled),
        );
        expect(
          paths(service.bridge.runSync(service.getNotesByItemKey(ITEM_A))),
        ).toEqual(["literatures/paper.md"]);
      }),
  );

  it.effect(
    "drops a Literature Note renamed out of Markdown and takes it back on the way in",
    () =>
      Effect.gen(function* () {
        const { service, vault, changed } = yield* loaded({
          "paper.md": cache({ itemKey: ITEM_A }),
        });

        vault.renameFile("paper.md", "paper.md.away");
        yield* Effect.promise(() =>
          service.bridge.runPromise(service.whenSettled),
        );
        expect(
          service.bridge.runSync(service.getNotesByItemKey(ITEM_A)),
        ).toEqual([]);

        vault.renameFile("paper.md.away", "paper.md");
        yield* Effect.promise(() =>
          service.bridge.runPromise(service.whenSettled),
        );
        expect(
          paths(service.bridge.runSync(service.getNotesByItemKey(ITEM_A))),
        ).toEqual(["paper.md"]);
        expect(changed).toEqual(["paper.md.away", "paper.md"]);
      }),
  );

  it.effect("stays quiet for a renamed ordinary note", () =>
    Effect.gen(function* () {
      const { service, vault, changed } = yield* loaded({
        "plain.md": cache({}),
      });

      vault.renameFile("plain.md", "Notes/plain.md");
      yield* Effect.promise(() =>
        service.bridge.runPromise(service.whenSettled),
      );

      expect(changed).toEqual([]);
    }),
  );

  it.effect(
    "indexes a file renamed into Markdown once the cache reports its parse",
    () =>
      Effect.gen(function* () {
        const { service, vault, metadataCache } = yield* loaded({});
        vault.addFile("paper.txt");

        const file = vault.renameFile("paper.txt", "paper.md");
        yield* Effect.promise(() =>
          service.bridge.runPromise(service.whenSettled),
        );
        expect(
          service.bridge.runSync(service.getNotesByItemKey(ITEM_A)),
        ).toEqual([]);

        metadataCache.change(file, cache({ itemKey: ITEM_A }));
        expect(
          paths(service.bridge.runSync(service.getNotesByItemKey(ITEM_A))),
        ).toEqual(["paper.md"]);
      }),
  );
});
