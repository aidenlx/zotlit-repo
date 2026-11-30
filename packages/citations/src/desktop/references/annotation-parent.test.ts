import { Effect, Layer, Stream } from "effect";
import { expect, it } from "vitest";

import { holdReferencesModel, makeReferencesModel } from "./model.ts";

import {
  annotationRows,
  annotationUri,
} from "#__fixtures__/citation-index/annotations.ts";
import {
  createCitationIndexHarness,
  KEY_A,
} from "#__fixtures__/citation-index/test-harness.ts";
import { makeReferencesHost } from "#__fixtures__/references.ts";
import { CitationLookup } from "#obsidian/citation-index/lookup-service.ts";
import { CitationIndex } from "#obsidian/citation-index/service.ts";

it("refreshes an Annotation Citation's parent in References after a database change", async () => {
  await using harness = await createCitationIndexHarness(
    { "draft.md": `[](${annotationUri})` },
    {
      zoteroRows: annotationRows,
      settings: { "citation.annotation-citations": true },
    },
  );
  const { draft, index, db } = harness;
  const host = await makeReferencesHost({
    sources: harness.host,
    services: Layer.mergeAll(
      Layer.succeed(CitationIndex, harness.runtime.runSync(CitationIndex)),
      Layer.succeed(
        CitationLookup,
        harness.lookup.runtime.runSync(CitationLookup),
      ),
    ),
    zoteroEvents: Stream.map(db.changed, () => ({ _tag: "changed" as const })),
    render: () =>
      Effect.succeed({ kind: "unavailable", reason: "engine-absent" }),
  });
  harness.workspace.open(draft);
  const model = makeReferencesModel();
  const release = holdReferencesModel(host.registry, model);
  try {
    expect(
      (await index.bridge.runPromise(index.getDocumentCitationSet(draft)))
        .citations,
    ).toMatchObject([{ indexedKey: KEY_A }]);
    await expect
      .poll(() => host.registry.get(model.state).entries)
      .toMatchObject([{ source: { citekey: "doe2024" } }]);
    await db.replaceRows(
      `${annotationRows}\nupdate itemAnnotations set parentItemID = 20 where itemID = 11;`,
    );
    expect(
      (await index.bridge.runPromise(index.getDocumentCitationSet(draft)))
        .citations,
    ).toMatchObject([{ indexedKey: "NCKEY234" }]);
    await expect
      .poll(() => host.registry.get(model.state).entries)
      .toMatchObject([{ source: { summary: "Study without a citation key" } }]);
    expect(host.registry.get(model.state).entries).not.toMatchObject([
      { source: { citekey: "doe2024" } },
    ]);
  } finally {
    release();
    await host.close();
  }
});
