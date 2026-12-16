import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { readFile, rm } from "node:fs/promises";
import { createRequire } from "node:module";
import { join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { pathToFileURL } from "node:url";

import { validate } from "./check.mjs";

const repo = resolve(import.meta.dirname, "../../..");
const requireScripts = createRequire(
  join(repo, "packages/scripts/package.json"),
);
const { buildFixture, getFixtureLayout } = await import(
  pathToFileURL(requireScripts.resolve("@zotlit/scripts/fixture")).href
);
const requireQuery = createRequire(
  join(repo, "packages/item-query/package.json"),
);
const requirePlugin = createRequire(
  join(repo, "packages/query-views/package.json"),
);
const { Context, Effect, Exit, Layer, Scope } = await import(
  pathToFileURL(requireQuery.resolve("effect")).href
);
const { connectClient, createClient } = await import(
  pathToFileURL(requireQuery.resolve("@zotlit/db/client/node")).href
);
const { followLocalSearchIndex, writeLocalSearchStep, writeLocalUnitStep } =
  await import(pathToFileURL(requireQuery.resolve("@zotlit/db/search")).href);
const readsModule = (path) =>
  import(pathToFileURL(join(repo, "packages/zotero-reads/src", path)).href);
const { FIXTURE_LIBRARY, searchSource, withSearchTokenizer } =
  await readsModule("__fixtures__/full-text-search.ts");
const { nodeClient } = await readsModule("desktop/node-client.ts");
const { layerRcRef } = await readsModule("worker/connection.ts");
const { ItemSearch, layerFullTextItemSearch } = await readsModule(
  "worker/item-search.ts",
);
const { attachmentAbsPath } = await import(
  pathToFileURL(requireQuery.resolve("@zotlit/db/path")).href
);
const { ItemQueryDatabase } = await import(
  pathToFileURL(requireQuery.resolve("@zotlit/db/item-query")).href
);
const {
  listQueryValues,
  collectQuery,
  ITEMS,
  ATTACHMENTS,
  ANNOTATIONS,
  AttachmentFileResolver,
  ItemQuerySearch,
} = await import(
  pathToFileURL(requirePlugin.resolve("@zotlit/item-query")).href
);
const oracle = JSON.parse(
  await readFile(new URL("./oracle.json", import.meta.url), "utf8"),
);

/** A copy of the seeded database with the search indexes of ZotLit, and the search port of the Worker on it. */
async function indexedCopy(root) {
  const sqlite = new DatabaseSync(":memory:", { allowExtension: true });
  sqlite.deserialize(
    await readFile(join(root, "zotero-data", "zotero.sqlite")),
  );
  withSearchTokenizer(sqlite);
  const searchClient = connectClient(sqlite);
  const follow = followLocalSearchIndex(
    searchClient,
    searchSource(searchClient),
  );
  while (writeLocalSearchStep(searchClient, follow, 500) > 0);
  while (writeLocalUnitStep(searchClient) > 0);
  const shared = Object.create(searchClient, {
    $client: { value: { close() {} } },
  });
  const scope = Effect.runSync(Scope.make());
  const context = await Effect.runPromise(
    Layer.buildWithScope(
      layerFullTextItemSearch({ slipTerms: 8 }).pipe(
        Layer.provide(layerRcRef(() => nodeClient(shared))),
      ),
      scope,
    ),
  );
  const { find, findNext, marks } = Context.get(context, ItemSearch);
  return {
    client: searchClient,
    port: { find, findNext, marks },
    close: async () => {
      await Effect.runPromise(Scope.close(scope, Exit.void));
      sqlite.close();
    },
  };
}

await test("every case oracle matches a real query over the seeded Fixture", async (t) => {
  const id = randomUUID(),
    base = join(repo, ".scratch", `query-corpus-base-${id}`),
    root = join(repo, ".scratch", `query-corpus-${id}`);
  let client;
  let searched = null;
  try {
    await buildFixture(getFixtureLayout(base));
    execFileSync(process.execPath, [
      join(import.meta.dirname, "prepare.mjs"),
      base,
      root,
    ]);
    client = createClient(join(root, "zotero-data", "zotero.sqlite"), {
      connection: { readOnly: true },
    });
    searched = FIXTURE_LIBRARY === null ? null : await indexedCopy(root);
    const cases = [
      ...Object.entries(oracle.cases),
      ...["annotations.length", "annotations[]"].map((field) => [
        "count_per_paper",
        {
          ...oracle.cases.count_per_paper,
          group: undefined,
          count: 2,
          fields: ["title", field],
          request: {
            from: "items",
            library: "personal",
            filter:
              'collections.within("Query thesis") && annotations.length > 0',
          },
        },
        `count_per_paper from Items with ${field}`,
      ]),
    ];
    for (const [name, spec, label = name] of cases)
      await t.test(label, async () => {
        const fields = spec.fields ?? spec.request.fields.split(",");
        const libraries = [
          ...(spec.request.library === "all" ||
          spec.request.library.includes("personal")
            ? [{ libraryID: 1, groupID: null }]
            : []),
          ...(spec.request.library === "all" ||
          spec.request.library.includes("group:118")
            ? [{ libraryID: 3, groupID: 118 }]
            : []),
        ];
        let filter = spec.request.filter;
        if (spec.discovery) {
          const listing = await Effect.runPromise(
            listQueryValues(libraries[0], {
              kind: "collections",
              match: "thesis",
              limit: null,
            }).pipe(Effect.provideService(ItemQueryDatabase, { client })),
          );
          assert.ok(listing.values.includes(spec.discovery.path));
          filter = `collections.within(${JSON.stringify(listing.values.find((path) => path === spec.discovery.path))})`;
        }
        if (spec.request.search !== undefined && searched === null) {
          t.skip(
            `packages/search-tokenizer/libraries has no library for ${process.platform} ${process.arch}`,
          );
          return;
        }
        const searchRead = spec.request.search === undefined ? null : searched;
        const result = await Effect.runPromise(
          collectQuery(
            {
              items: ITEMS,
              attachments: ATTACHMENTS,
              annotations: ANNOTATIONS,
            }[spec.request.from],
            {
              libraries,
              filter,
              ...(spec.request.search === undefined
                ? {}
                : { search: spec.request.search }),
              fields,
              ...(spec.request.sort
                ? {
                    sort: spec.request.sort.split(",").map((field) => ({
                      field: field.startsWith("-") ? field.slice(1) : field,
                      direction: field.startsWith("-") ? "desc" : "asc",
                    })),
                  }
                : {}),
              ...(spec.group ? { group: spec.group } : {}),
            },
          ).pipe(
            Effect.provideService(ItemQueryDatabase, {
              client: searchRead?.client ?? client,
            }),
            Effect.provideService(ItemQuerySearch, searchRead?.port ?? null),
            Effect.provideService(AttachmentFileResolver, (attachment) =>
              Effect.sync(() => {
                const path = attachmentAbsPath(attachment, {
                  dataDir: join(root, "zotero-data"),
                  baseAttachmentPath: null,
                });
                return {
                  path: path ?? null,
                  exists: path ? existsSync(path) : false,
                };
              }),
            ),
          ),
        );
        const envelope = {
          ...result,
          ok: true,
          contractVersion: 4,
          command: "zotlit:query",
          identity: {
            source: {
              kind: "file",
              databasePath: join(root, "zotero-data", "zotero.sqlite"),
            },
            vault: { path: join(root, "zt-fixture-vault") },
          },
          libraries: libraries.map((l) =>
            l.groupID !== null && l.groupID !== 0
              ? { type: "group", groupID: l.groupID }
              : { type: "personal" },
          ),
          request: {
            from: spec.request.from,
            filter: spec.request.filter,
            ...(spec.request.search === undefined
              ? {}
              : { search: spec.request.search }),
            fields,
            group: spec.group,
            limit: null,
          },
        };
        assert.deepEqual(validate(name, envelope, { runRoot: root }), []);
        assert.equal(
          result.groups ? result.totalCount : result.returnedCount,
          spec.count,
        );
      });
  } finally {
    client?.$client.close();
    await searched?.close();
    await rm(base, { recursive: true, force: true });
    await rm(root, { recursive: true, force: true });
  }
});
