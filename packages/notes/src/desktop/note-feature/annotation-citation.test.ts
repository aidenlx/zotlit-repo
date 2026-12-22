import { it } from "@effect/vitest";
import { Effect, Layer } from "effect";
import { describe, expect, vi } from "vitest";

import { citekeysToCiteTemplateData } from "@zotlit/db";
import type { CiteRef } from "@zotlit/db";
import { createFixtureSchema } from "@zotlit/db-testing";
import { createClient } from "@zotlit/db/__fixtures__/client";
import { stubService } from "@zotlit/plugin-kernel/__fixtures__/service-stub.ts";
import { ZoteroPref } from "@zotlit/plugin-services/core/zotero-pref/service.ts";
import type { ZoteroPrefSnapshot } from "@zotlit/plugin-services/core/zotero-pref/service.ts";
import {
  objectContaining,
  stringContaining,
} from "@zotlit/shared/__fixtures__/matchers";
import { inlineCitation } from "@zotlit/templates";
import { TemplateFacade } from "@zotlit/templates/facade";
import type { TemplateLanguage } from "@zotlit/templates/facade";
import { grantJavaScriptTemplates } from "@zotlit/templates/javascript-consent";
import {
  inProcessClient,
  sharedClientOpener,
} from "@zotlit/zotero-reads/__fixtures__/in-process.ts";
import { layerZoteroReads } from "@zotlit/zotero-reads/client/service.ts";
import { layerRcRef } from "@zotlit/zotero-reads/worker/connection.ts";

import { renderAnnotationCitation } from "./annotation-citation.ts";

import { CITATION_TEMPLATE_SOURCE } from "#core/template/defaults.ts";
import { TemplateRenderError } from "#core/template/errors.ts";
import { Template, templateFailure } from "#obsidian/template/service.ts";

function seed(citekey: string | null) {
  return `
    insert into version (schema, version) values ('userdata', 129);
    insert into libraries (libraryID, type, version) values (1, 'user', 0);
    insert into itemTypes (itemTypeID, typeName)
      values (1, 'journalArticle'), (2, 'attachment'), (4, 'annotation');
    insert into fieldsCombined (fieldID, fieldName, custom)
      values (10, 'title', 0), (11, 'citationKey', 0);
    insert into items (itemID, itemTypeID, dateAdded, dateModified, libraryID, key)
      values
        (1, 1, '2024-01-01 00:00:00', '2024-01-01 00:00:00', 1, 'MAIN2345'),
        (2, 2, '2024-01-01 00:00:00', '2024-01-01 00:00:00', 1, 'ATCH2345'),
        (3, 4, '2024-01-01 00:00:00', '2024-01-01 00:00:00', 1, 'ANNT2345');
    insert into itemDataValues (valueID, value)
      values (1, 'Travel demand'), (2, '${citekey ?? ""}');
    insert into itemData (itemID, fieldID, valueID)
      values (1, 10, 1)${citekey === null ? "" : ", (1, 11, 2)"};
    insert into itemAttachments (itemID, parentItemID, linkMode, contentType, path)
      values (2, 1, 0, 'application/pdf', 'storage:paper.pdf');
    insert into itemAnnotations (
      itemID, parentItemID, type, text, color, pageLabel, sortIndex, position
    )
      values (3, 2, 1, 'excerpt', '#ffd400', '62', '00000|000000|00000',
        '{"pageIndex":61,"rects":[[0,0,1,1]]}');
  `;
}

type RenderCitation = (
  refs: readonly CiteRef[],
  variant: "main" | "alt",
) => string;

function citationTemplate(
  source = CITATION_TEMPLATE_SOURCE,
  language: TemplateLanguage = "liquid",
): RenderCitation {
  const facade = new TemplateFacade({ javascript: grantJavaScriptTemplates() });
  facade.define("citation", source, language);
  return (refs, variant) =>
    inlineCitation(
      facade.render("citation", citekeysToCiteTemplateData(refs, variant)),
    );
}

const render = Effect.fn(function* (
  annotationKey: string,
  options: { citekey?: string | null; template?: RenderCitation } = {},
) {
  const client = yield* Effect.acquireRelease(
    Effect.sync(() => {
      const db = createClient(":memory:");
      createFixtureSchema(db.sqlite);
      db.sqlite.exec(
        seed(options.citekey === undefined ? "Hensher2011" : options.citekey),
      );
      return db;
    }),
    (db) => Effect.sync(() => db.sqlite.close()),
  );
  const template = options.template ?? citationTemplate();
  return yield* renderAnnotationCitation(annotationKey).pipe(
    Effect.provide([
      layerZoteroReads(inProcessClient(layerRcRef(sharedClientOpener(client)))),
      Layer.mock(Template, {
        renderCitation: (refs, variant) =>
          Effect.try({
            try: () => template(refs, variant),
            catch: templateFailure,
          }),
      }),
      Layer.mock(ZoteroPref, {
        current: Effect.succeed(
          stubService<ZoteroPrefSnapshot>("ZoteroPrefSnapshot", {
            dataDir: "/zotero",
            baseAttachmentPath: null,
          }),
        ),
      }),
    ]),
  );
}, Effect.scoped);

describe("renderAnnotationCitation", () => {
  it.effect(
    "produces a page-pinned Pandoc cite from the parent item and page label",
    () =>
      Effect.gen(function* () {
        const renderResult = yield* render("ANNT2345");
        expect(renderResult).toEqual({
          kind: "citation",
          text: stringContaining("[@Hensher2011, {p. 62}]"),
        });
      }),
  );

  it.effect(
    "routes the citation through the user's Citation Template with the page as locator",
    () =>
      Effect.gen(function* () {
        const template = vi.fn(
          citationTemplate(
            "<%= zt.citations.map(c => `{{${c.item.citationKey}|${c.locator}}}`).join('') %>",
            "eta",
          ),
        );

        const renderResult = yield* render("ANNT2345", { template });
        expect(renderResult).toEqual({
          kind: "citation",
          text: stringContaining("{{Hensher2011|62}}"),
        });
        expect(template).toHaveBeenCalledWith(
          [
            objectContaining({
              citationKey: "Hensher2011",
              label: "page",
              locator: "62",
            }),
          ],
          "main",
        );
      }),
  );

  it.effect("fails with the Citation Template's render failure", () =>
    Effect.gen(function* () {
      const failure = TemplateRenderError.make({
        message: "The Citation Template failed",
        cause: new Error("The Citation Template failed"),
      });
      const template = () => {
        throw failure;
      };
      const error = yield* Effect.flip(render("ANNT2345", { template }));
      expect(error).toBe(failure);
    }),
  );

  it.effect("answers no citation key when the parent item has none", () =>
    Effect.gen(function* () {
      const renderResult = yield* render("ANNT2345", { citekey: null });
      expect(renderResult).toEqual({
        kind: "no-citation-key",
      });
    }),
  );

  it.effect(
    "answers not in the database for an Annotation the database does not hold",
    () =>
      Effect.gen(function* () {
        const renderResult = yield* render("MISS2345");
        expect(renderResult).toEqual({ kind: "not-in-database" });
      }),
  );
});
