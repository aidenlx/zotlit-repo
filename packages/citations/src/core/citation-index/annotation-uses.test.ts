import type { AnnotationOccurrence } from "#worker/citation-index/scan-note.ts";
import { Stream } from "effect";
import { SecureRandom } from "effect/crypto";
import "fake-indexeddb/auto";
import { deleteDB, openDB } from "idb";
import { expect, it } from "vitest";

import { subscribe } from "@zotlit/plugin-kernel/effect-stream.ts";

import {
  createCitationIndexHarness,
  makeFile,
} from "#__fixtures__/citation-index/test-harness.ts";
import { citationDigest } from "#worker/citation-index/citation-anchors.ts";
import {
  openCitekeyStore,
  SCANNER_REVISION,
} from "#worker/citation-index/store.ts";

it("reads all Annotation Occurrence forms in document order", async () => {
  await using harness = await createCitationIndexHarness({
    "draft.md": [
      "[](zotero://open/library/items/ABCD2345?annotation=EFGH6789)",
      "[label](zotero://open/library/items/ABCD2345?annotation=EFGH6789)",
      "![crop](zotero://open/library/items/ABCD2345?annotation=EFGH6789)",
    ].join("\n"),
  });
  harness.workspace.layoutReady();
  await harness.index.bridge.runPromise(harness.index.whenIndexed);

  expect(
    await harness.index.bridge.runPromise(
      harness.index.getAnnotationUses("EFGH6789"),
    ),
  ).toEqual([
    {
      path: "draft.md",
      occurrence: {
        indexedKey: "EFGH6789",
        attachmentKey: "ABCD2345",
        pageLabel: null,
        form: "citation",
        text: "",
        position: {
          start: { line: 0, col: 0, offset: 0 },
          end: { line: 0, col: 60, offset: 60 },
        },
      },
    },
    {
      path: "draft.md",
      occurrence: {
        indexedKey: "EFGH6789",
        attachmentKey: "ABCD2345",
        pageLabel: null,
        form: "labelled",
        text: "label",
        position: {
          start: { line: 1, col: 0, offset: 61 },
          end: { line: 1, col: 65, offset: 126 },
        },
      },
    },
    {
      path: "draft.md",
      occurrence: {
        indexedKey: "EFGH6789",
        attachmentKey: "ABCD2345",
        pageLabel: null,
        form: "embed",
        text: "crop",
        position: {
          start: { line: 2, col: 0, offset: 127 },
          end: { line: 2, col: 65, offset: 192 },
        },
      },
    },
  ]);
  expect(
    await harness.index.bridge.runPromise(
      harness.index.getAnnotationUses("MISSING1"),
    ),
  ).toEqual([]);
});

it("restores schema v3 Annotation Occurrences with link text without a read", async () => {
  const appId = SecureRandom.uuidV4Unsafe();
  const name = `${appId}-zotlit-citation-index`;
  const body =
    "[label](zotero://open/library/items/ABCD2345?annotation=EFGH6789)";
  const stored = await openDB(name, 3, {
    upgrade(db) {
      db.createObjectStore("scans", { keyPath: "path" });
    },
  });
  const annotations: AnnotationOccurrence[] = [
    {
      indexedKey: "EFGH6789",
      attachmentKey: "ABCD2345",
      pageLabel: null,
      form: "labelled",
      text: "label",
      position: {
        start: { line: 0, col: 0, offset: 0 },
        end: { line: 0, col: 65, offset: 65 },
      },
    },
  ];
  await stored.put("scans", {
    path: "draft.md",
    ...makeFile("draft.md", body).stat,
    scannerRevision: SCANNER_REVISION,
    citekeys: [],
    wikilinks: [],
    malformedWikilinks: [],
    malformedAnnotationCitations: [],
    annotations,
    citations: [],
    citationDigest: citationDigest(body, {
      citations: [],
      wikilinks: [],
      malformedWikilinks: [],
      annotations,
      malformedAnnotationCitations: [],
    }),
  });
  stored.close();
  try {
    await using harness = await createCitationIndexHarness(
      { "draft.md": body },
      {
        notes: false,
        openStore: () => openCitekeyStore(appId),
      },
    );
    expect(
      await harness.index.bridge.runPromise(
        harness.index.getAnnotationUses("EFGH6789"),
      ),
    ).toMatchObject([
      { path: "draft.md", occurrence: { text: "label", form: "labelled" } },
    ]);
    harness.workspace.layoutReady();
    await harness.index.bridge.runPromise(harness.index.whenIndexed);
    expect(harness.vault.reads).toEqual([]);
  } finally {
    await deleteDB(name);
  }
});

it("keeps uses current through edits, identical touches, renames and deletion", async () => {
  const body = "[](zotero://open/library/items/ABCD2345?annotation=EFGH6789)";
  await using harness = await createCitationIndexHarness(
    {
      "draft.md": body,
      "other.md": body,
    },
    { notes: false },
  );
  const { index, draft, metadataCache, vault, workspace } = harness;
  workspace.layoutReady();
  await index.bridge.runPromise(index.whenIndexed);
  const changes: string[] = [];
  subscribe(
    index.runtime,
    index.events.pipe(
      Stream.filter(
        (event): event is Extract<typeof event, { type: "changed" }> =>
          event.type === "changed",
      ),
      Stream.map((event) => event.path),
    ),
    (path) => changes.push(path),
  );

  metadataCache.change(draft, body);
  await index.bridge.runPromise(index.getDocumentCitationSet(draft));
  expect(changes).toEqual([]);

  metadataCache.change(
    draft,
    "[new](zotero://open/library/items/ABCD2345?annotation=EFGH6789)",
  );
  await index.bridge.runPromise(index.getDocumentCitationSet(draft));
  expect(changes).toEqual(["draft.md"]);
  expect(
    await index.bridge.runPromise(index.getAnnotationUses("EFGH6789")),
  ).toMatchObject([
    {
      path: "draft.md",
      occurrence: {
        form: "labelled",
        text: "new",
        position: {
          start: { line: 0, col: 0, offset: 0 },
          end: { line: 0, col: 63, offset: 63 },
        },
      },
    },
    { path: "other.md", occurrence: { form: "citation", text: "" } },
  ]);

  metadataCache.change(
    draft,
    "[](zotero://open/library/items/ABCD2345?annotation=NEXT2345)",
  );
  await index.bridge.runPromise(index.getDocumentCitationSet(draft));
  expect(
    await index.bridge.runPromise(index.getAnnotationUses("EFGH6789")),
  ).toMatchObject([{ path: "other.md" }]);
  expect(
    await index.bridge.runPromise(index.getAnnotationUses("NEXT2345")),
  ).toMatchObject([
    { path: "draft.md", occurrence: { text: "", form: "citation" } },
  ]);

  vault.rename(draft, "renamed.md");
  expect(
    await index.bridge.runPromise(index.getAnnotationUses("NEXT2345")),
  ).toMatchObject([{ path: "renamed.md" }]);
  vault.deleteFile(draft);
  expect(
    await index.bridge.runPromise(index.getAnnotationUses("NEXT2345")),
  ).toEqual([]);
  expect(
    await index.bridge.runPromise(index.getAnnotationUses("EFGH6789")),
  ).toMatchObject([{ path: "other.md" }]);
});

it.each([
  [
    "inline code",
    "`[](zotero://open/library/items/ABCD2345?annotation=EFGH6789)`",
  ],
  [
    "fenced code",
    "```\n[](zotero://open/library/items/ABCD2345?annotation=EFGH6789)\n```",
  ],
  [
    "indented code",
    "    [](zotero://open/library/items/ABCD2345?annotation=EFGH6789)",
  ],
  [
    "inline math",
    "$x [](zotero://open/library/items/ABCD2345?annotation=EFGH6789)$",
  ],
  [
    "display math",
    "$$\n[](zotero://open/library/items/ABCD2345?annotation=EFGH6789)\n$$",
  ],
  [
    "comment",
    "%% [](zotero://open/library/items/ABCD2345?annotation=EFGH6789) %%",
  ],
  [
    "frontmatter",
    "---\nlink: '[](zotero://open/library/items/ABCD2345?annotation=EFGH6789)'\n---",
  ],
])("excludes Annotation links inside %s", async (_name, hidden) => {
  await using harness = await createCitationIndexHarness(
    {
      "draft.md": `${hidden}\n\n[visible](zotero://open/library/items/ABCD2345?annotation=NEXT2345)`,
    },
    { notes: false },
  );
  harness.workspace.layoutReady();
  await harness.index.bridge.runPromise(harness.index.whenIndexed);
  expect(
    await harness.index.bridge.runPromise(
      harness.index.getAnnotationUses("EFGH6789"),
    ),
  ).toEqual([]);
  expect(
    await harness.index.bridge.runPromise(
      harness.index.getAnnotationUses("NEXT2345"),
    ),
  ).toMatchObject([
    { path: "draft.md", occurrence: { form: "labelled", text: "visible" } },
  ]);
});

it("separates personal and group Annotation keys and restores their uses before backfill", async () => {
  const documents = {
    "z.md": "[](zotero://open/library/items/ABCD2345?annotation=EFGH6789)",
    "a.md": "[](zotero://open/groups/42/items/ABCD2345?annotation=EFGH6789)",
  };
  await using first = await createCitationIndexHarness(documents, {
    notes: false,
  });
  first.workspace.layoutReady();
  await first.index.bridge.runPromise(first.index.whenIndexed);
  await using restored = await createCitationIndexHarness(documents, {
    notes: false,
    store: first.store,
  });
  expect(
    await restored.index.bridge.runPromise(
      restored.index.getAnnotationUses("EFGH6789"),
    ),
  ).toMatchObject([{ path: "z.md" }]);
  expect(
    await restored.index.bridge.runPromise(
      restored.index.getAnnotationUses("EFGH6789g42"),
    ),
  ).toEqual([
    {
      path: "a.md",
      occurrence: {
        indexedKey: "EFGH6789g42",
        attachmentKey: "ABCD2345",
        pageLabel: null,
        form: "citation",
        text: "",
        position: {
          start: { line: 0, col: 0, offset: 0 },
          end: { line: 0, col: 62, offset: 62 },
        },
      },
    },
  ]);
  restored.workspace.layoutReady();
  await restored.index.bridge.runPromise(restored.index.whenIndexed);
  expect(restored.vault.reads).toEqual([]);
});
