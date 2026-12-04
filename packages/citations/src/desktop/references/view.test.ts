import type { ReferencesHost } from "#__fixtures__/references.ts";
import type { Inline, Inlines } from "#core/pandoc/ast.ts";
import type {
  CitationKeyResolution,
  DocumentCitationSet,
} from "#obsidian/citation-index/service.ts";
import type { BibliographyRenderOutcome } from "#obsidian/pandoc/render-cache.ts";
import type { BibliographyRenderResult } from "#obsidian/pandoc/render-cache.ts";
import type { TFile } from "obsidian";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { FIELD_CITATION_STYLE } from "@zotlit/plugin-kernel/constants.ts";
import { lookupAnswer } from "@zotlit/zotero-reads/__fixtures__/citation-lookup.ts";
import {
  inProcessReadsService,
  memoryOpener,
} from "@zotlit/zotero-reads/__fixtures__/in-process.ts";
import type { TestReads } from "@zotlit/zotero-reads/__fixtures__/reads.ts";
import { ZoteroReads } from "@zotlit/zotero-reads/client/service.ts";

import type { ReferencesModel } from "./model.ts";
import { holdReferencesModel, makeReferencesModel } from "./model.ts";

import { makeReferencesHost } from "#__fixtures__/references.ts";
import { citationOutcome } from "#obsidian/citation-index/outcome.ts";
import { readReferenceSources } from "#obsidian/citation-index/sources.ts";

type RenderedBibliography = Extract<
  BibliographyRenderOutcome,
  { kind: "held" }
>;

const SEED = `
  insert into libraries (libraryID, type, version, clientVersion)
    values (1, 'user', 1, 1);
  insert into settings (setting, key, value) values ('account', 'userID', 1);
  insert into itemTypes (itemTypeID, typeName) values (1, 'book');
  insert into fieldsCombined (fieldID, fieldName, custom) values (1, 'title', 0);
  insert into items (itemID, itemTypeID, dateAdded, dateModified, libraryID, key)
    values (1, 1, '2024-01-01 00:00:00', '2024-01-01 00:00:00', 1, 'BKRV2345');
  insert into itemDataValues (valueID, value) values (1, 'Field notes');
  insert into itemData (itemID, fieldID, valueID) values (1, 1, 1);
`;

const BOOK_CSL_ID = "http://zotero.org/users/1/items/BKRV2345";

const citationSet: DocumentCitationSet = {
  sources: new Map(),
  presentKeys: new Set(),
  database: "ready",
  syntaxes: {
    citekey: "included",
    wikilink: "excluded",
    annotation: "included",
  },
  omittedSyntaxes: [],
  coverage: "complete",
  lookup: lookupAnswer(),
  occurrences: [],
  citations: [
    {
      indexedKey: "BKRV2345",
      refNumber: 1,
      linkpath: "notes/BKRV2345",
      occurrences: [
        {
          kind: "citekey",
          raw: "rivers2020",
          position: {
            start: { line: 0, col: 0, offset: 0 },
            end: { line: 0, col: 11, offset: 11 },
          },
        },
      ],
    },
  ],
  errors: [],
};

function words(text: string): Inlines {
  return text
    .split(" ")
    .flatMap<Inline>((word, index) =>
      index === 0
        ? [{ t: "Str", c: word }]
        : [{ t: "Space" }, { t: "Str", c: word }],
    );
}

function renderedOutcome(): RenderedBibliography {
  const value: BibliographyRenderResult = {
    entries: [
      {
        id: BOOK_CSL_ID,
        marker: words("[1]"),
        content: words("Rivers, A. (2020). Field notes. Harbour Press."),
      },
    ],
    hasEntryMarkers: true,
  };
  return {
    kind: "held",
    key: "test-render",
    record: {
      value,
      status: "fresh",
      settled: Promise.resolve(value),
    },
  };
}

function failedHeldOutcome(): RenderedBibliography {
  const outcome = renderedOutcome();
  return {
    ...outcome,
    record: { ...outcome.record, status: "failed" },
  };
}

let model: ReferencesModel;
let releaseModel: (() => void) | undefined;
let renders: PromiseWithResolvers<BibliographyRenderOutcome>[] = [];
let answered = new Set<PromiseWithResolvers<BibliographyRenderOutcome>>();
let scans: PromiseWithResolvers<DocumentCitationSet>[] = [];
let activeFile: TFile;
let otherFile: TFile;
let reads: TestReads | undefined;
let citekeyResolution: CitationKeyResolution;
let frontmatter: Record<string, unknown> | undefined;
let host: ReferencesHost;
const onDbChanged = () => host.changeZotero();
const onInvalidated = () => host.invalidate();
const onCitedByInvalidated = () =>
  host.setLookup(citekeyResolution ?? "pending");
const onActiveLeafChange = () => {
  host.workspace.open(activeFile);
};
const onMetadataChanged = () =>
  host.metadataCache.change(activeFile, { frontmatter });

function copyState() {
  return host.registry.get(model.state).copy;
}

async function pendingRender(): Promise<
  PromiseWithResolvers<BibliographyRenderOutcome>
> {
  return await vi.waitFor(() => {
    const render = renders.at(-1);
    if (!render || answered.has(render))
      throw new Error("No render request is waiting");
    return render;
  });
}

async function finishRender(
  outcome: RenderedBibliography = renderedOutcome(),
): Promise<void> {
  const render = await pendingRender();
  answered.add(render);
  render.resolve(outcome);
  await render.promise;
  await vi.waitFor(() =>
    expect(host.registry.get(model.loaded).waiting).toBe(false),
  );
}

async function finishScan(
  set: DocumentCitationSet = citationSet,
): Promise<void> {
  const before = renders.length;
  const joined = await reads!.runtime.runPromise(
    ZoteroReads.use((db) => readReferenceSources(db, set.citations)),
  );
  scans.at(-1)!.resolve({
    ...set,
    ...joined,
    citations: set.citations.map((c) => ({
      ...c,
      outcome: citationOutcome(c, joined),
    })),
  });
  await vi.waitFor(() => {
    if (renders.length === before)
      throw new Error("The rescan has not reloaded the list");
  });
}

async function followOtherNote(): Promise<void> {
  activeFile = otherFile;
  const previous = scans.at(-1);
  onActiveLeafChange();
  await vi.waitFor(() => expect(scans.at(-1)).not.toBe(previous));
}

beforeEach(async () => {
  answered = new Set();
  frontmatter = undefined;
  citekeyResolution = "fresh";
  host = await makeReferencesHost();
  renders = host.renders;
  scans = host.scans;
  activeFile = host.follow("notes/tidal.md")!;
  otherFile = host.vault.add("notes/estuary.md");
  otherFile.extension = "md";
  reads = inProcessReadsService(memoryOpener(() => SEED).open);
  model = makeReferencesModel();
  releaseModel = holdReferencesModel(host.registry, model);
  await vi.waitFor(() => expect(scans.length).toBeGreaterThan(0));
  await finishScan();
});

afterEach(async () => {
  releaseModel?.();
  releaseModel = undefined;
  await host?.close();
  await reads?.[Symbol.asyncDispose]();
  reads = undefined;
});

describe("ReferencesView copy readiness", () => {
  it("offers the copy action once the current render completes", async () => {
    expect(copyState()).toEqual({ kind: "blocked", reason: "pending" });

    await finishRender();

    expect(copyState()).toMatchObject({ kind: "ready" });
  });

  it("takes copy back while the retained entries stay on screen", async () => {
    await finishRender();

    onDbChanged();
    await pendingRender();

    expect(host.registry.get(model.state).entries).toHaveLength(1);
    expect(copyState()).toEqual({ kind: "blocked", reason: "pending" });

    await finishRender();

    expect(copyState()).toMatchObject({ kind: "ready" });
  });

  it("takes copy back but keeps the entries when the held renders go stale", async () => {
    await finishRender();

    onInvalidated();
    await pendingRender();

    expect(host.registry.get(model.state).entries).toHaveLength(1);
    expect(copyState()).toEqual({ kind: "blocked", reason: "pending" });

    await finishRender();

    expect(copyState()).toMatchObject({ kind: "ready" });
  });

  it("keeps held entries visible when their replacement fails", async () => {
    await finishRender();

    onDbChanged();
    await pendingRender();
    await finishRender(failedHeldOutcome());

    const state = host.registry.get(model.state);
    expect(state.entries).toHaveLength(1);
    expect(state.formattingFailed).toBe(true);
    expect(copyState()).toEqual({ kind: "blocked", reason: "failed" });
  });

  it("clears entries when the document selects another style", async () => {
    await finishRender();
    frontmatter = { [FIELD_CITATION_STYLE]: "new-style" };

    const previous = scans.at(-1);
    onMetadataChanged();
    await vi.waitFor(() => expect(scans.at(-1)).not.toBe(previous));
    await finishScan();

    expect(host.registry.get(model.state).entries).toMatchObject([
      { kind: "summary", source: { summary: "Field notes" } },
    ]);
    expect(copyState()).toEqual({ kind: "blocked", reason: "pending" });
  });

  it("takes copy back the moment the pane follows another note", async () => {
    await finishRender();
    expect(copyState()).toMatchObject({ kind: "ready" });

    await followOtherNote();

    expect(copyState()).toEqual({ kind: "blocked", reason: "pending" });
  });

  it("offers the new note its own copy once its rescan and render land", async () => {
    await finishRender();
    await followOtherNote();

    await finishScan();
    expect(copyState()).toEqual({ kind: "blocked", reason: "pending" });

    await finishRender();

    expect(copyState()).toMatchObject({ kind: "ready" });
  });

  it("keeps copy out of reach when the previous note's render lands", async () => {
    await followOtherNote();

    await finishRender();

    expect(copyState()).toEqual({ kind: "blocked", reason: "pending" });
  });
});

describe("ReferencesView citekey resolution", () => {
  const unresolvedSet: DocumentCitationSet = {
    sources: new Map(),
    presentKeys: new Set(),
    database: "ready",
    syntaxes: {
      citekey: "included",
      wikilink: "excluded",
      annotation: "included",
    },
    omittedSyntaxes: [],
    coverage: "complete",
    lookup: lookupAnswer(),
    occurrences: [],
    citations: [
      {
        indexedKey: null,
        linkpath: null,
        refNumber: 1,
        occurrences: [
          {
            kind: "citekey",
            raw: "ghost2024",
            position: {
              start: { line: 0, col: 0, offset: 0 },
              end: { line: 0, col: 10, offset: 10 },
            },
          },
        ],
      },
    ],
    errors: [],
  };

  it("retries the active document after an equal-revision recovery", async () => {
    await finishRender();
    await followOtherNote();
    citekeyResolution = "failed";
    scans.at(-1)!.reject(new Error("lookup unavailable"));
    await vi.waitFor(() =>
      expect(host.registry.get(model.scanned).waiting).toBe(false),
    );
    const failedScan = scans.at(-1);
    citekeyResolution = "fresh";
    onCitedByInvalidated();
    await vi.waitFor(() => expect(scans.at(-1)).not.toBe(failedScan));
    scans.at(-1)!.resolve({ ...citationSet, citations: [] });
    await vi.waitFor(() =>
      expect(host.registry.get(model.state).entries).toEqual([]),
    );
  });

  it("returns the pending label to a verdict when a rebuild settles unchanged", async () => {
    const previous = scans.at(-1);
    host.index.emit({ type: "membership-changed" });
    await vi.waitFor(() => expect(scans.at(-1)).not.toBe(previous));
    await finishScan(unresolvedSet);

    citekeyResolution = null;
    host.setLookup("pending");
    onDbChanged();
    await pendingRender();
    expect(host.registry.get(model.state).citekeyResolution).toBeNull();
    expect(host.registry.get(model.state).entries).toMatchObject([
      { kind: "unresolved", citekey: "ghost2024" },
    ]);

    citekeyResolution = "fresh";
    onCitedByInvalidated();
    await vi.waitFor(() =>
      expect(host.registry.get(model.state).citekeyResolution).toBe("fresh"),
    );

    expect(host.registry.get(model.state).entries).toMatchObject([
      { kind: "unresolved", citekey: "ghost2024" },
    ]);
  });
});
