import type { CliData } from "obsidian";

import { Context, Effect, Layer, Stream } from "effect";
import type { Scope } from "effect";

import type { NodeDatabaseClient } from "@zotlit/db/client/node";
import type { CitationsModel } from "@zotlit/item-query/citations-model";
import { modelCitations } from "@zotlit/item-query/citations-model";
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
import type { WordSearch } from "#worker/item-query/search-help.ts";
import { makeQueryJobRunner } from "#worker/item-query/job.ts";

type ItemIndexState = Effect.Success<
  NonNullable<Connection["Service"]["searchIndex"]>["state"]
>;

export interface SearchCliOptions {
  readonly wordSearch?: WordSearch;
  readonly itemSearch?: Layer.Layer<ItemSearch, never, Connection>;
  readonly itemIndex?: ItemIndexState;
  readonly citations?: CitationsModel;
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

export const searchService = Effect.fnUntraced(function* (
  db: NodeDatabaseClient,
  { itemSearch, itemIndex, citations, wordSearch = "index" }: SearchCliOptions = {},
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
    queryJobs: makeQueryJobRunner({ meter: {}, wordSearch }),
    ...(citations && { pdfTexts: layerCitations(citations) }),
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
