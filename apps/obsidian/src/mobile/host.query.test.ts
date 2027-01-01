import { expect, it } from "@effect/vitest";
import type { Context } from "effect";
import { Effect, Layer, Option, Stream } from "effect";
import { afterAll, beforeAll, vi } from "vitest";

import { AnnotationNoteActions } from "@zotlit/annotations/obsidian/annot-view/note-actions.ts";
import { ItemMatchQuery } from "@zotlit/notes/core/profile-selection/item-matches.ts";
import {
  compileProfileMatch,
  selectProfilesByMatch,
} from "@zotlit/notes/obsidian/profile-selection/index.ts";
import type { LiteratureNoteProfile } from "@zotlit/notes/obsidian/profile/service.ts";
import { Template } from "@zotlit/notes/obsidian/template/service.ts";
import { layerTestObsidianEnv } from "@zotlit/obsidian-kit/__fixtures__/obsidian-env.ts";
import { cliInput } from "@zotlit/obsidian-kit/worker/cli-input.ts";
import { stubService } from "@zotlit/plugin-kernel/__fixtures__/service-stub.ts";
import { buildRuntime } from "@zotlit/plugin-kernel/effect-layer.ts";
import { featureServices } from "@zotlit/plugin-shell/obsidian/compose.ts";
import type { ServiceGroup } from "@zotlit/plugin-shell/obsidian/feature.ts";
import { QueryService } from "@zotlit/query-views/obsidian/item-query/service.ts";
import { makeQueryJobRunner } from "@zotlit/query-views/worker/item-query/job.ts";
import type { QueryTypedJob } from "@zotlit/query-views/worker/item-query/worker-protocol.ts";
import { openScenarioApi } from "@zotlit/web-library/fake-zotero-api/scenario";
import { webApiReadsService } from "@zotlit/zotero-reads/__fixtures__/web-api-reads.ts";
import { fakeApiFetch } from "@zotlit/zotero-reads/__fixtures__/web-api.ts";
import { ZoteroReads } from "@zotlit/zotero-reads/client/service.ts";
import type { ZoteroReadsApi } from "@zotlit/zotero-reads/client/service.ts";

import { mobileHostBase } from "./__fixtures__/host-base.ts";
import { mobileCapabilities } from "./capabilities.ts";
import { mobileFeatures } from "./features.ts";

import { stubBrowserWindow } from "#__fixtures__/browser-window.ts";

const base = mobileHostBase(mobileFeatures);

beforeAll(() => {
  stubBrowserWindow();
});
afterAll(() => {
  vi.unstubAllGlobals();
});

it("lists the items and the annotations of the online library for a query view on the Mobile host, and answers an export as unavailable", async () => {
  await using stack = new AsyncDisposableStack();
  const scenario = stack.use(openScenarioApi());
  const { reads } = stack.use(
    webApiReadsService(
      {
        api: scenario.api,
        key: scenario.key,
        fetch: fakeApiFetch(scenario.api),
      },
      { queryJobs: makeQueryJobRunner({ meter: {} }) },
    ),
  );
  const jobs: QueryTypedJob[] = [];
  let answers = 0;
  const recorded: ZoteroReadsApi = {
    ...reads,
    ItemQuery: (payload) => {
      jobs.push(payload.job);
      return reads.ItemQuery(payload);
    },
    QueryAnswer: ((payload: Parameters<ZoteroReadsApi["QueryAnswer"]>[0]) =>
      Stream.unwrap(
        Effect.sync(() => {
          answers++;
          return reads.QueryAnswer(payload);
        }),
      )) as ZoteroReadsApi["QueryAnswer"],
  };
  const group = mobileCapabilities.services.find(({ provides }) =>
    provides.includes(QueryService),
  );
  if (!group)
    throw new Error("The Mobile host composes no ZotLit Query service");
  const runtime = buildRuntime(
    Layer.fresh(group.layer as Layer.Layer<QueryService>).pipe(
      Layer.provide(
        Layer.mergeAll(
          featureServices(mobileFeatures, base),
          layerTestObsidianEnv({ vaultName: "Phone vault" }),
          Layer.mock(ZoteroReads, { reads: recorded }),
        ),
      ),
    ),
    stack,
  );
  await runtime.context();
  const service = runtime.runSync(QueryService);

  const rowsOf = async (from: "items" | "annotations") => {
    const outcome = await runtime.runPromise(
      service.run({ from, fields: [], libraries: { mode: "all" } }),
    );
    if (outcome.kind !== "result") throw new Error(outcome.kind);
    return (outcome.result.rows ?? []).map(({ indexedKey }) => indexedKey);
  };
  expect(await rowsOf("items")).toContain("ART2FULL");
  expect(await rowsOf("annotations")).toContain("ANN2HGHT");
  const vault = { name: "Phone vault", path: "" };
  expect(jobs.map((job) => job.vault)).toEqual([vault, vault]);

  expect(
    JSON.parse(
      await runtime.runPromise(
        service.query(cliInput({ output: "/exports/items.json", limit: "1" })),
      ),
    ),
  ).toMatchObject({
    ok: false,
    diagnostic: {
      code: "export-unavailable",
      details: { parameter: "output" },
    },
  });
  expect(answers).toBe(0);
});

it("selects the Profile whose Profile Match holds for an item of the online library on the Mobile host", async () => {
  await using stack = new AsyncDisposableStack();
  const scenario = stack.use(openScenarioApi());
  const { reads } = stack.use(
    webApiReadsService(
      {
        api: scenario.api,
        key: scenario.key,
        fetch: fakeApiFetch(scenario.api),
      },
      { queryJobs: makeQueryJobRunner({ meter: {} }) },
    ),
  );
  const groupOf = <I>(tag: Context.Key<I, unknown>) => {
    const groups = mobileFeatures
      .flatMap(({ services }): readonly ServiceGroup[] => services)
      .filter(({ provides }) => provides.includes(tag));
    expect(groups).toHaveLength(1);
    return groups[0]!.layer as Layer.Layer<I>;
  };
  const runtime = buildRuntime(
    Layer.fresh(groupOf(ItemMatchQuery)).pipe(
      Layer.provide(Layer.fresh(groupOf(QueryService))),
      Layer.provide(
        Layer.mergeAll(
          featureServices(mobileFeatures, base),
          layerTestObsidianEnv({ vaultName: "Phone vault" }),
          Layer.mock(ZoteroReads, { reads }),
        ),
      ),
    ),
    stack,
  );
  await runtime.context();
  const profileOf = (label: string, filter: string) =>
    stubService<LiteratureNoteProfile>("LiteratureNoteProfile", {
      label,
      match: compileProfileMatch(filter),
    });
  const books = profileOf("Books", 'itemType == "book"');
  const recent = profileOf("Recent", "date.year >= 2020");

  const selections = await runtime.runPromise(
    selectProfilesByMatch(
      [books, recent],
      [
        { key: "ART2FULL", groupID: null },
        { key: "BK2MNTH2", groupID: null },
      ],
    ),
  );

  expect(selections).toEqual([
    { outcome: "matched", profile: recent, reason: { profile: "Recent" } },
    { outcome: "matched", profile: books, reason: { profile: "Books" } },
  ]);
});

it("renders the citation of an annotation of the online library through the Citation Template on the Mobile host, which has no insert", async () => {
  await using stack = new AsyncDisposableStack();
  const scenario = stack.use(openScenarioApi());
  const reads = stack.use(
    webApiReadsService({
      api: scenario.api,
      key: scenario.key,
      fetch: fakeApiFetch(scenario.api),
    }),
  );
  const group = mobileCapabilities.services.find(({ provides }) =>
    provides.includes(AnnotationNoteActions),
  );
  if (!group)
    throw new Error("The Mobile host composes no Annotation note actions");
  const runtime = buildRuntime(
    Layer.fresh(group.layer as Layer.Layer<AnnotationNoteActions>).pipe(
      Layer.provide(
        Layer.mergeAll(
          Layer.succeed(ZoteroReads, reads),
          Layer.mock(Template, {
            renderCitation: (refs, variant) =>
              Effect.succeed(
                `${refs.map(({ citationKey }) => `@${citationKey}`).join("; ")} (${variant})`,
              ),
          }),
        ),
      ),
    ),
    stack,
  );
  await runtime.context();
  const actions = runtime.runSync(AnnotationNoteActions);

  await expect(
    runtime.runPromise(actions.citation("ANN2HGHT")),
  ).resolves.toEqual({ kind: "citation", text: "@lovelace2020 (main)" });
  await expect(
    runtime.runPromise(actions.citation("NONE2345")),
  ).resolves.toEqual({ kind: "not-in-database" });
  expect(actions.insert).toEqual(Option.none());
});
