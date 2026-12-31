import { it } from "@effect/vitest";
import { Effect, Layer } from "effect";
import type { TFile } from "obsidian";
import { describe, expect } from "vitest";

import { CitationLookup } from "@zotlit/citations/obsidian/citation-index/lookup-service.ts";
import { MemoryMetadataCache } from "@zotlit/obsidian-kit/__fixtures__/obsidian-metadata-cache.ts";
import { MemoryVault } from "@zotlit/obsidian-kit/__fixtures__/obsidian-vault.ts";
import { layerMetadataCacheFrom } from "@zotlit/obsidian-kit/obsidian-metadata-cache.ts";
import { layerVaultFrom, Vault } from "@zotlit/obsidian-kit/obsidian-vault.ts";
import { stubService } from "@zotlit/plugin-kernel/__fixtures__/service-stub.ts";
import { LibraryScope } from "@zotlit/plugin-services/obsidian/library-scope/service.ts";
import { NoteIndex } from "@zotlit/plugin-services/obsidian/note-index/service.ts";
import { lookupAnswerFor } from "@zotlit/zotero-reads/__fixtures__/citation-lookup.ts";
import { ZoteroReads } from "@zotlit/zotero-reads/client/service.ts";
import { MY_LIBRARY_SCOPE } from "@zotlit/zotero-reads/contract/library-scope.ts";
import type { WorkLabelSource } from "@zotlit/zotero-reads/contract/rpc.ts";

import { scanFolder } from "./scan.ts";
import { linkNote } from "./write.ts";

const LIBRARY = new Set(["JONS2345", "SMTH2345", "GRUP2345g42"]);

const label = (title: string): WorkLabelSource => ({
  libraryID: 1,
  creators: [],
  primaryCreatorType: null,
  title,
  shortTitle: null,
  date: null,
});

const paper = (indexedKey: string) =>
  ({
    kind: "unique",
    item: { itemID: 1, libraryID: 1, key: indexedKey, indexedKey },
  }) as const;

const ignoreReading = () => {};

const CITATIONS_NOTE =
  "---\ntitle: Smith: A study\nauthors: Jane Smith\nyear: 2020\n---\n\n";

function vaultWith(
  notes: readonly {
    readonly path: string;
    readonly text?: string;
    readonly frontmatter?: Record<string, unknown>;
  }[],
  readWhileSettling: Readonly<Record<string, string>> = {},
) {
  const vault = new MemoryVault();
  const metadata = new MemoryMetadataCache();
  const held = new Map<string, TFile[]>();
  for (const { path, text = "", frontmatter } of notes) {
    const file = vault.add(path, text);
    file.extension = "md";
    file.basename = path.slice(path.lastIndexOf("/") + 1, -".md".length);
    if (frontmatter) metadata.setCache(path, { frontmatter });
  }
  return Layer.mergeAll(
    layerVaultFrom(vault),
    layerMetadataCacheFrom(metadata),
    Layer.mock(CitationLookup, {
      read: ({ citekeys = [] }) =>
        Effect.succeed(
          lookupAnswerFor(citekeys, {
            jones2021: paper("JONS2345"),
            smith2020: paper("SMTH2345"),
          }),
        ),
    }),
    Layer.mock(ZoteroReads, {
      reads: stubService<ZoteroReads["Service"]["reads"]>("ZoteroReadsApi", {
        WorkLabels: (({
          indexedKeys,
        }: {
          readonly indexedKeys: readonly string[];
        }) =>
          Effect.succeed(
            new Map(
              indexedKeys
                .filter((key) => LIBRARY.has(key))
                .map((key) => [key, label(key)]),
            ),
          )) as ZoteroReads["Service"]["reads"]["WorkLabels"],
      }),
    }),
    Layer.mock(LibraryScope, { effective: Effect.succeed(MY_LIBRARY_SCOPE) }),
    Layer.mock(NoteIndex, {
      settle: () =>
        Effect.sync(() => {
          for (const [indexedKey, path] of Object.entries(readWhileSettling))
            held.set(indexedKey, [vault.getFileByPath(path)!]);
        }),
      getNotesByItemKey: (indexedKey) =>
        Effect.sync(() => held.get(indexedKey) ?? []),
    }),
  );
}

describe("scanFolder", () => {
  it.effect(
    "sorts the notes of a folder by the first source that finds a paper",
    () =>
      Effect.gen(function* () {
        const { plan } = yield* scanFolder("literatures/", ignoreReading).pipe(
          Effect.provide(
            vaultWith([
              {
                path: "literatures/linked.md",
                frontmatter: { "zotero-key": "ABCD2345" },
              },
              {
                path: "literatures/removed.md",
                text: "[open](zotero://select/library/items/GONE2345)",
                frontmatter: { citekey: "jones2021" },
              },
              {
                path: "literatures/reading.md",
                frontmatter: { citekey: "smith2020" },
              },
              {
                path: "literatures/group.md",
                text: "[open](zotero://select/groups/42/items/GRUP2345)",
              },
              {
                path: "elsewhere/other.md",
                frontmatter: { citekey: "smith2020" },
              },
            ]),
          ),
        );
        expect(plan).toEqual({
          ready: [
            {
              path: "literatures/reading.md",
              clue: { source: "citekey", citekey: "smith2020" },
              indexedKey: "SMTH2345",
            },
            {
              path: "literatures/removed.md",
              clue: { source: "citekey", citekey: "jones2021" },
              indexedKey: "JONS2345",
            },
          ],
          linked: ["literatures/linked.md"],
          unreadable: [],
          ambiguous: [],
          missing: [
            {
              path: "literatures/group.md",
              clue: { source: "link", indexedKey: "GRUP2345g42" },
            },
          ],
          taken: [],
          shared: [],
        });
      }),
  );
  it.effect(
    "offers no second note for a paper whose literature note Obsidian reads only after the command starts",
    () =>
      Effect.gen(function* () {
        const { plan } = yield* scanFolder("reading/", ignoreReading).pipe(
          Effect.provide(
            vaultWith(
              [
                {
                  path: "reading/My notes.md",
                  text: "[Smith](zotero://select/library/items/SMTH2345)",
                },
                { path: "literatures/smith2020.md" },
              ],
              { SMTH2345: "literatures/smith2020.md" },
            ),
          ),
        );
        expect(plan.ready).toEqual([]);
        expect(plan.taken.map(({ notes }) => notes)).toEqual([
          ["literatures/smith2020.md"],
        ]);
      }),
  );
  it.effect(
    "lists an Imported Note as linked so it never gets a zotero-key",
    () =>
      Effect.gen(function* () {
        const { plan } = yield* scanFolder("literatures/", ignoreReading).pipe(
          Effect.provide(
            vaultWith([
              {
                path: "literatures/smith2020.md",
                text: "[Smith](zotero://select/library/items/SMTH2345)",
                frontmatter: {
                  "zotero-note-key": "NOTE2345",
                  citekey: "smith2020",
                },
              },
            ]),
          ),
        );
        expect(
          plan.ready,
          "zotero-key and zotero-note-key must not appear on the same file",
        ).toEqual([]);
        expect(plan.linked).toEqual(["literatures/smith2020.md"]);
      }),
  );
  it.effect(
    "lists a note of the default Citations template whose title has a colon as unreadable, on each run, and links it after the title gets quotes",
    () =>
      Effect.gen(function* () {
        const vault = yield* Vault;
        const file = (yield* vault.getFileByPath("literatures/@smith2020.md"))!;
        for (let run = 1; run <= 2; run++) {
          const { plan } = yield* scanFolder("literatures/", ignoreReading);
          expect(plan.unreadable).toEqual(["literatures/@smith2020.md"]);
          expect(
            plan.ready.map(({ path }) => path),
            "the unreadable note must not take the paper of a good note",
          ).toEqual(["literatures/smith2020.md"]);
          const linked = yield* linkNote(file, "SMTH2345");
          const after = yield* vault.read(file);
          expect(linked).toBe(false);
          expect(after).toBe(CITATIONS_NOTE);
        }
        yield* vault.process(file, (text) =>
          text.replace("Smith: A study", '"Smith: A study"'),
        );
        const { plan } = yield* scanFolder("literatures/", ignoreReading);
        expect(plan.unreadable).toEqual([]);
        expect(plan.shared.map(({ path }) => path)).toEqual([
          "literatures/@smith2020.md",
          "literatures/smith2020.md",
        ]);
        const linked = yield* linkNote(file, "SMTH2345");
        expect(linked).toBe(true);
      }).pipe(
        Effect.provide(
          vaultWith([
            { path: "literatures/@smith2020.md", text: CITATIONS_NOTE },
            { path: "literatures/smith2020.md", text: "Good note" },
          ]),
        ),
      ),
  );
  it.effect(
    "lists a note whose properties take no more lines as unreadable, not as ready",
    () =>
      Effect.gen(function* () {
        const { plan } = yield* scanFolder("literatures/", ignoreReading).pipe(
          Effect.provide(
            vaultWith([
              {
                path: "literatures/smith2020.md",
                text: "---\ntitle: A study\n...\n---\n",
                frontmatter: { title: "A study" },
              },
            ]),
          ),
        );
        expect(plan.unreadable).toEqual(["literatures/smith2020.md"]);
        expect(plan.ready).toEqual([]);
      }),
  );
  it.effect(
    "writes no zotero-key to an Imported Note that the metadata cache has not read yet",
    () =>
      Effect.gen(function* () {
        const before =
          "---\nzotero-note-key: NOTE2345\n---\n[Smith](zotero://select/library/items/SMTH2345)";
        const { plan } = yield* scanFolder("literatures/", ignoreReading);
        expect(plan.ready.map(({ path }) => path)).toEqual([
          "literatures/smith2020.md",
        ]);
        const vault = yield* Vault;
        const file = yield* vault.getFileByPath("literatures/smith2020.md");
        const linked = yield* linkNote(file!, plan.ready[0]!.indexedKey);
        const after = yield* vault.read(file!);
        expect(
          after,
          "zotero-key and zotero-note-key must not appear on the same file",
        ).toBe(before);
        expect(linked).toBe(false);
      }).pipe(
        Effect.provide(
          vaultWith([
            {
              path: "literatures/smith2020.md",
              text: "---\nzotero-note-key: NOTE2345\n---\n[Smith](zotero://select/library/items/SMTH2345)",
            },
          ]),
        ),
      ),
  );
});
