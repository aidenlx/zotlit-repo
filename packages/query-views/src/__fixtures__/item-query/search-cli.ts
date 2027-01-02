import type { CliData } from "obsidian";

import { Context, Effect, Layer, Stream } from "effect";
import type { Scope } from "effect";

import { getAttachmentByKey } from "@zotlit/db";
import type { NodeDatabaseClient } from "@zotlit/db/client/node";
import type { MatchRange, SearchRequest } from "@zotlit/item-query";
import { PAGE_KIND } from "@zotlit/item-query";
import type { CitationsModel } from "@zotlit/item-query/citations-model";
import { modelCitations } from "@zotlit/item-query/citations-model";
import { cannotFail } from "@zotlit/shared/cannot-fail";
import { fakeCliHost } from "@zotlit/obsidian-kit/__fixtures__/cli-host.ts";
import { cliInput } from "@zotlit/obsidian-kit/worker/cli-input.ts";
import {
  inProcessClient,
  sharedClientOpener,
} from "@zotlit/zotero-reads/__fixtures__/in-process.ts";
import { layerZoteroReads, ZoteroReads } from "@zotlit/zotero-reads/client/service.ts";
import { Connection, layerRcRef } from "@zotlit/zotero-reads/worker/connection.ts";
import type { ItemSearch } from "@zotlit/zotero-reads/worker/item-search.ts";
import { layerFullTextItemSearch } from "@zotlit/zotero-reads/worker/item-search.ts";
import { layerNoPdfTexts, PdfTexts } from "@zotlit/zotero-reads/worker/pdf-texts.ts";

import { layerTestQueryService } from "#__fixtures__/item-query.ts";
import { registerQueryCli } from "#desktop/item-query/cli.ts";
import { QueryService } from "#obsidian/item-query/service.ts";
import { QUERY_COMMAND } from "#worker/item-query/contract.ts";
import type { HostName } from "#worker/item-query/advice.ts";
import { makeQueryJobRunner } from "#worker/item-query/job.ts";

type ItemIndexState = Effect.Success<
  NonNullable<Connection["Service"]["searchIndex"]>["state"]
>;

export interface SearchCliOptions {
  readonly host?: HostName;
  readonly itemSearch?: Layer.Layer<ItemSearch, never, Connection>;
  readonly itemIndex?: ItemIndexState;
  readonly citations?: CitationsModel;
  readonly pages?: readonly PageOfPdf[];
  readonly pdfsReadBefore?: number;
}

export interface PageOfPdf {
  readonly key: string;
  readonly pageIndex: number;
  readonly pageLabel: string | null;
  readonly text: string;
}

export type SearchCli = (params: CliData, name?: string) => Effect.Effect<string, Error>;

const layerCitations = (model: CitationsModel) =>
  Layer.effect(PdfTexts)(
    Effect.map(PdfTexts, (none) =>
      PdfTexts.of({
        ...none,
        citations: (request) => Effect.sync(() => modelCitations(model, request)),
      }),
    ),
  ).pipe(Layer.provide(layerNoPdfTexts));

const layerPages = (pages: readonly PageOfPdf[], pdfsReadBefore?: number) =>
  Layer.effect(PdfTexts)(
    Effect.gen(function* () {
      const none = yield* PdfTexts;
      const connection = yield* Connection;
      const client = yield* Effect.scoped(connection.borrow).pipe(cannotFail("The fixture opened the database"));
      const held = pages.map((page) => ({
        ...page,
        ...getAttachmentByKey(client, page.key, 1)!,
      }));
      const placesIn = (text: string, terms: SearchRequest["terms"]) =>
        terms.map((group) =>
          group.flatMap((term): MatchRange[] => {
            const at = text.toLowerCase().indexOf(term.text.toLowerCase());
            return at === -1 ? [] : [[at, at + term.text.length]];
          }),
        );
      return PdfTexts.of({
        ...none,
        find: ({ terms }) =>
          Effect.succeed({
            hits: held
              .filter(({ text }) => placesIn(text, terms).every((places) => places.length > 0))
              .flatMap(({ key, itemID, parentItemID, pageIndex }) =>
                parentItemID === null
                  ? []
                  : [
                      {
                        kind: PAGE_KIND,
                        key,
                        libraryID: 1,
                        itemID,
                        attachmentID: itemID,
                        parentItemID,
                        pageIndex,
                      },
                    ],
              ),
            indexes: [
              {
                index: "pages",
                state: { _tag: "Ready", updating: false },
                cut: false,
                ...(pdfsReadBefore !== undefined && { pdfsReadBefore }),
              },
            ],
            next: null,
          }),
        marks: ({ terms, units }) =>
          Effect.succeed(
            units.map((unit) => {
              const { text, pageLabel } = held.find(
                ({ itemID, pageIndex }) => itemID === unit.itemID && pageIndex === unit.pageIndex,
              )!;
              return {
                pageLabel,
                fields: [{ field: "page" as const, text, ranges: placesIn(text, terms).flat() }],
                page: {
                  quality: "read" as const,
                  md5: "a".repeat(32),
                  end: text.length,
                  sentences: [],
                  rest: "",
                  leftOut: [],
                  nearbyKey: "",
                },
              };
            }),
          ),
      });
    }),
  ).pipe(Layer.provide(layerNoPdfTexts));

export const searchService = Effect.fnUntraced(function* (
  db: NodeDatabaseClient,
  { itemSearch, itemIndex, citations, pages, pdfsReadBefore, host = "plugin" }: SearchCliOptions = {},
): Effect.fn.Return<QueryService["Service"], never, Scope.Scope> {
  const shared = layerRcRef(sharedClientOpener(db));
  const connection =
    itemIndex === undefined
      ? shared
      : Layer.effect(Connection)(
          Effect.map(Connection, (opened) =>
            Connection.of({
              ...opened,
              searchIndex: { countRequest: Effect.void, state: Effect.succeed(itemIndex), changes: Stream.empty },
            }),
          ),
        ).pipe(Layer.provide(shared));
  const client = inProcessClient(connection, {
    queryJobs: makeQueryJobRunner({ meter: {}, host }),
    ...(citations && { pdfTexts: layerCitations(citations) }),
    ...(pages && { pdfTexts: layerPages(pages, pdfsReadBefore) }),
    itemSearch: itemSearch ?? layerFullTextItemSearch({ slipTerms: 8 }),
  });
  const readsContext = yield* Layer.build(layerZoteroReads(client));
  const { reads } = Context.get(readsContext, ZoteroReads);
  const serviceContext = yield* Layer.build(
    layerTestQueryService({
      reads,
      source: {
        sourceId: "search-source",
        databasePath: "/zotero/zotero.sqlite",
        dataDir: "/zotero",
        baseAttachmentPath: null,
      },
      vaultName: "Research",
      basePath: "/vaults/research",
    }),
  );
  return Context.get(serviceContext, QueryService);
});

export const searchCli = Effect.fnUntraced(function* (
  db: NodeDatabaseClient,
  options: SearchCliOptions = {},
): Effect.fn.Return<SearchCli, never, Scope.Scope> {
  const service = yield* searchService(db, options);
  const { host, command } = fakeCliHost();
  registerQueryCli(host, service);
  return (params, name = QUERY_COMMAND) => command(name).handler(cliInput(params));
});
