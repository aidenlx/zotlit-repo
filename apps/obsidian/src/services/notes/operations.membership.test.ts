import { it } from "@effect/vitest";
import type { Context } from "effect";
import {
  Clock,
  Effect,
  Exit,
  Fiber,
  Layer,
  Stream,
  SubscriptionRef,
} from "effect";
import { TestClock } from "effect/testing";
import type { TFile } from "obsidian";
import { TFolder } from "obsidian";
import { describe, expect, vi } from "vitest";
import { stringify as stringifyYaml } from "yaml";

import { getLibraries } from "@zotlit/db";
import type { Item } from "@zotlit/db";
import { createFixtureSchema } from "@zotlit/db-testing";
import { createClient } from "@zotlit/db/client/node";
import type { NodeDatabaseClient } from "@zotlit/db/client/node";
import { noteFeatureHandle } from "@zotlit/notes/__fixtures__/note-feature/note-feature.ts";
import type { NoteFeatureSources } from "@zotlit/notes/__fixtures__/note-feature/note-feature.ts";
import { profileServiceFixture } from "@zotlit/notes/__fixtures__/profile/service.ts";
import { ItemMatchQuery } from "@zotlit/notes/core/profile-selection/item-matches.ts";
import type { CreationPlanOptions } from "@zotlit/notes/desktop/note-feature/operations.ts";
import { Template } from "@zotlit/notes/obsidian/template/service.ts";
import type { ProfileId } from "@zotlit/obsidian-kit/profile-stamp.ts";
import { testEvents } from "@zotlit/plugin-kernel/__fixtures__/event-stream.ts";
import {
  FIELD_LITERATURE_NOTE_PROFILE,
  FIELD_ZOTERO_KEY,
} from "@zotlit/plugin-kernel/constants.ts";
import * as m from "@zotlit/plugin-messages/messages.ts";
import { buildQueryService } from "@zotlit/query-views/__fixtures__/item-query.ts";
import { queryJobRunner } from "@zotlit/query-views/desktop/item-query/job.ts";
import { layerItemMatchQuery } from "@zotlit/query-views/obsidian/item-query/item-matches.ts";
import { QueryService } from "@zotlit/query-views/obsidian/item-query/service.ts";
import {
  arrayContaining,
  objectContaining,
  stringContaining,
} from "@zotlit/shared/__fixtures__/matchers";
import type { MatchTree } from "@zotlit/templates/facade";
import {
  inProcessReadsService,
  sharedClientOpener,
} from "@zotlit/zotero-reads/__fixtures__/in-process.ts";
import { readsAnswering } from "@zotlit/zotero-reads/__fixtures__/reads.ts";
import type { ZoteroReadsEvents } from "@zotlit/zotero-reads/client/service.ts";
import { listCollectionChoices } from "@zotlit/zotero-reads/worker/membership.ts";
import type { ItemFields } from "@zotlit/zotero-types";
import { formatIndexedKey } from "@zotlit/zotero-types/keys";

const books = "Bk3Qn7XvT2Lp" as ProfileId;
const papers = "Rz9Wm4YfH6Kd" as ProfileId;
const manual = "Mn4Vb8GhJ2Rt" as ProfileId;

function seed(client: NodeDatabaseClient): void {
  createFixtureSchema(client.$client);
  client.$client.exec(`
    insert into libraries (libraryID, type) values (1, 'user'), (2, 'group');
    insert into groups (groupID, libraryID, name) values (118, 2, 'Lab Archive');
    insert into itemTypes (itemTypeID, typeName) values (1, 'book'), (2, 'journalArticle');
    insert into items (itemID, itemTypeID, dateAdded, dateModified, libraryID, key)
      values
        (1, 1, '2024-01-01 00:00:00', '2024-01-01 00:00:00', 1, 'BKPA2222'),
        (2, 1, '2024-01-01 00:00:00', '2024-01-01 00:00:00', 2, 'BKGR2222'),
        (3, 2, '2024-01-01 00:00:00', '2024-01-01 00:00:00', 1, 'ARTC2222');
    insert into collections (collectionID, collectionName, parentCollectionID, libraryID, key)
      values
        (100, 'Project', null, 1, 'PROJ0001'),
        (101, 'Drafts', 100, 1, 'DRFT0001'),
        (102, 'Other', null, 1, 'OTHR0001'),
        (200, 'Project', null, 2, 'PROJ0001');
    insert into collectionItems (collectionID, itemID)
      values (101, 1), (102, 1), (200, 2), (100, 3);
    insert into tags (tagID, name) values (1, 'Read'), (2, 'READ'), (3, 'auto-tag');
    insert into itemTags (itemID, tagID, type) values (1, 1, 0), (1, 2, 1), (3, 3, 1);
    insert into fieldsCombined (fieldID, fieldName, custom) values (1, 'title', 0);
  `);
  for (const { itemID } of [personalBook, groupBook, article])
    seedTitle(client, itemID, titles[itemID]!);
}

function seedTitle(client: NodeDatabaseClient, itemID: number, title: string) {
  client.$client.exec(`
    insert into itemDataValues (valueID, value) values (${itemID}, '${title}');
    insert into itemData (itemID, fieldID, valueID) values (${itemID}, 1, ${itemID});
  `);
}

const titles: Record<number, string> = {
  1: "BOOK0001",
  2: "BOOK0002",
  3: "ARTC0001",
};

const personalBook = item({
  itemID: 1,
  libraryID: 1,
  groupID: null,
  key: "BKPA2222",
  itemType: "book",
});
const groupBook = item({
  itemID: 2,
  libraryID: 2,
  groupID: 118,
  key: "BKGR2222",
  itemType: "book",
});
const article = item({
  itemID: 3,
  libraryID: 1,
  groupID: null,
  key: "ARTC2222",
  itemType: "journalArticle",
});

function item(input: {
  itemID: number;
  libraryID: number;
  groupID: number | null;
  key: string;
  itemType: string;
}): Item {
  return {
    itemID: input.itemID,
    libraryID: input.libraryID,
    groupID: input.groupID,
    key: input.key,
    indexedKey: formatIndexedKey(input.key, input.groupID),
    dateAdded: {} as Item["dateAdded"],
    dateModified: {} as Item["dateModified"],
    creators: [],
    primaryCreatorType: "author",
    customFields: new Map(),
    fields: {
      itemType: input.itemType,
      title: titles[input.itemID] ?? input.key,
      citationKey: input.key.toLowerCase(),
    } as ItemFields,
    baseFields: {
      publicationTitle: null,
      publisher: null,
      volume: null,
      issue: null,
      pages: null,
    },
    venue: null,
  };
}

function profileDocument(id: string, match?: MatchTree, extra = ""): string {
  const label = id === books ? "Books" : id === papers ? "Papers" : "Manual";
  return `---
${stringifyYaml({
  id,
  name: label,
  version: "1.0.0",
  contract: 2,
  filename: "{{ zt.title }}{% suffix %}",
  ...(id === "default" ? {} : { folder: id === books ? "Reading" : label }),
  ...(match === undefined ? {} : { match }),
})}${extra}
---
# {{ zt.title }}
{% managed %}DOCUMENT BODY{% endmanaged %}
--- zotlit:annotation ---
Annotation`;
}

const sleepCounts = new WeakMap<
  Clock.Clock,
  SubscriptionRef.SubscriptionRef<number>
>();

function sleepsOf(clock: Clock.Clock) {
  const known = sleepCounts.get(clock);
  if (known) return known;
  const sleeps = Effect.runSync(SubscriptionRef.make(0));
  const sleep = clock.sleep.bind(clock);
  vi.spyOn(clock, "sleep").mockImplementation((duration) =>
    Effect.andThen(
      SubscriptionRef.update(sleeps, (count) => count + 1),
      sleep(duration),
    ),
  );
  sleepCounts.set(clock, sleeps);
  return sleeps;
}

const debounced = (change: () => void) =>
  Effect.gen(function* () {
    const clock = yield* Clock.Clock;
    const sleeps = sleepsOf(clock);
    const armed = SubscriptionRef.getUnsafe(sleeps) + 1;
    change();
    yield* SubscriptionRef.changes(sleeps).pipe(
      Stream.filter((count) => count >= armed),
      Stream.take(1),
      Stream.runDrain,
    );
    yield* TestClock.adjust(500);
  });

async function harness(
  matches: Partial<Record<ProfileId, MatchTree | undefined>> = {},
  extraFiles: Record<string, string> = {},
  {
    sliceSize,
    context,
  }: { sliceSize?: number; context?: Context.Context<never> } = {},
) {
  await using stack = new AsyncDisposableStack();
  const client = createClient(":memory:");
  stack.defer(() => client.$client.close());
  seed(client);
  const zoteroEvents = testEvents<ZoteroReadsEvents>(["changed", "degraded"]);
  const readsEvents = {
    reads: readsAnswering({
      Libraries: () => Effect.sync(() => getLibraries(client)),
    }),
    events: Stream.merge(
      zoteroEvents.streams.changed.pipe(
        Stream.map(() => ({ _tag: "changed" as const })),
      ),
      zoteroEvents.streams.degraded.pipe(
        Stream.map((error) => ({ _tag: "degraded" as const, error })),
      ),
    ),
  };
  const fixture = stack.use(
    await profileServiceFixture(
      {
        ...Object.fromEntries(
          Object.entries(matches).map(([id, match]) => [
            `templates/zotlit-profile.${id}.md`,
            profileDocument(id, match),
          ]),
        ),
        ...extraFiles,
      },
      readsEvents,
      context,
    ),
  );
  const { app, vault, profile, settings, runtime } = fixture;
  const templateService = runtime.runSync(Template);
  const template: NoteFeatureSources["template"] = {
    render: (name, data) => runtime.runSync(templateService.render(name, data)),
    renderManagedContent: (data) =>
      runtime.runSync(templateService.renderManagedContent(data)),
    renderFilename: (data) =>
      runtime.runSync(templateService.renderFilename(data)),
    getLiteratureNoteTemplate: (reference) =>
      runtime.runSync(templateService.getLiteratureNoteTemplate(reference)),
    get frontmatterFields() {
      return runtime.runSync(templateService.frontmatterFields);
    },
  };
  const root = new TFolder();
  root.path = "";
  Object.assign(app.vault, {
    getRoot: () => root,
    createFolder: (path: string) => {
      const folder = new TFolder();
      folder.path = path;
      vault.folders.set(path, folder);
      return Promise.resolve(folder);
    },
  });
  const notesByKey = new Map<string, TFile[]>();
  const create = vault.create.bind(vault);
  vault.create = async (path, content) => {
    const file = await create(path, content);
    const indexedKey: unknown =
      app.metadataCache.getFileCache(file)?.frontmatter?.[FIELD_ZOTERO_KEY];
    if (typeof indexedKey === "string" && indexedKey)
      notesByKey.set(indexedKey, [...(notesByKey.get(indexedKey) ?? []), file]);
    return file;
  };
  app.fileManager.generateMarkdownLink = () => "";
  const zoteroReads = inProcessReadsService(sharedClientOpener(client), {
    handlers: { sliceSize, queryJobs: queryJobRunner },
  });
  const { service: query } = await buildQueryService(
    {
      reads: zoteroReads.reads,
      source: {
        sourceId: "membership",
        databasePath: ":memory:",
        dataDir: "/zotero",
        baseAttachmentPath: "/zotero/linked",
      },
      effective: () => fixture.bridge.runSync(fixture.libraryScope.effective),
      vaultName: "Membership tests",
      basePath: "/vault",
    },
    stack,
  );
  const noteIndex: NoteFeatureSources["noteIndex"] = {
    whenIndexed: async () => {},
    getNotesByItemKey: (key) => notesByKey.get(key) ?? [],
    getImportedNoteByNoteKey: () => [],
  };
  const deps: NoteFeatureSources = {
    app,
    zoteroReads,
    profile: {
      get profiles() {
        return fixture.bridge.runSync(profile.profiles);
      },
      resolveProfile: (selector) =>
        fixture.bridge.runSync(profile.resolveProfile(selector)),
      profileOf: (file) => fixture.bridge.runSync(profile.profileOf(file)),
    },
    template,
    settings,
    noteIndex,
    zoteroPref: { dataDir: "/zotero", baseAttachmentPath: null },
    attachmentImport: {
      prepare: () =>
        Effect.succeed({
          decide: (path, origin) => ({
            approved: false,
            path,
            origin,
            reason: "no-trusted-root",
          }),
          resolveLink: () => () => "",
          discard: Effect.void,
          flush: Effect.succeed({
            copied: 0,
            skipped: 0,
            missing: 0,
            blocked: 0,
            refused: 0,
          }),
        }),
    },
  };
  const { service } = noteFeatureHandle(deps, stack, {
    itemMatches: Effect.runSync(
      Effect.service(ItemMatchQuery).pipe(
        Effect.provide(
          layerItemMatchQuery.pipe(
            Layer.provide(Layer.succeed(QueryService, query)),
          ),
        ),
      ),
    ),
  });
  const cleanup = stack.move();
  return {
    ...fixture,
    template,
    client,
    deps,
    query,
    feature: service,
    select: (item: Item, sources?: CreationPlanOptions) =>
      service
        .planCreations([item.indexedKey], sources)
        .pipe(Effect.map((plans) => plans.get(item.indexedKey)!.selection)),
    previews: (item: Item) =>
      service
        .planCreations([item.indexedKey])
        .pipe(Effect.map((plans) => plans.get(item.indexedKey)!.previews)),
    editMatch: (id: ProfileId, match?: MatchTree) =>
      Effect.gen(function* () {
        yield* debounced(() =>
          vault.modifyFile(
            `templates/zotlit-profile.${id}.md`,
            profileDocument(id, match),
          ),
        );
        const waitUntilSettledResult =
          yield* fixture.template.waitUntilSettled(5000);
        expect(waitUntilSettledResult).toBe("settled");
      }),
    deleteProfile: (id: ProfileId) =>
      debounced(() => vault.deleteFile(`templates/zotlit-profile.${id}.md`)),
    [Symbol.asyncDispose]: () => cleanup.disposeAsync(),
  };
}

const acquire = <H extends AsyncDisposable>(
  open: (context: Context.Context<never>) => Promise<H>,
) =>
  Effect.flatMap(Effect.context<never>(), (context) =>
    Effect.acquireDisposable(Effect.promise(() => open(context))),
  );

const acquireHarness = (
  matches?: Parameters<typeof harness>[0],
  extraFiles?: Parameters<typeof harness>[1],
) => acquire((context) => harness(matches, extraFiles, { context }));

describe("Profile document matches at creation preparation", () => {
  it.effect(
    "reads the Library, exact Tag names, and full Collection paths from relational rows",
    () =>
      Effect.gen(function* () {
        const empty = yield* acquireHarness();
        const selectResult = yield* empty.select(personalBook);
        expect(selectResult).toEqual({
          selector: "default",
          source: "bound",
          shouldAsk: false,
        });
        const f = yield* acquireHarness({
          [books]:
            'library == "personal" && itemType == "book" && tags.containsAll("Read", "READ") && collections.contains("Project/Drafts") && collections.contains("Other")',
          [papers]:
            'library == "group:118" && tags.isEmpty() && collections.contains("Project")',
        });
        const personalSelection = yield* f.select(personalBook);
        expect(personalSelection).toMatchObject({
          selector: books,
          source: "match",
        });
        const groupSelection = yield* f.select(groupBook);
        expect(groupSelection).toMatchObject({
          selector: papers,
          source: "match",
        });
      }),
  );

  it.effect(
    "selects each Item independently, exposes overlap candidates, and lets manual and explicit inputs win",
    () =>
      Effect.gen(function* () {
        const f = yield* acquireHarness({
          [books]:
            'library == "personal" && tags.contains("Read") && collections.within("Project")',
          [papers]: 'library == "group:118"',
          [manual]: undefined,
        });
        const plans = yield* f.feature.planCreations(
          [personalBook, groupBook, article].map(
            ({ indexedKey }) => indexedKey,
          ),
        );
        expect([...plans.values()].map(({ selection }) => selection)).toEqual([
          {
            selector: books,
            source: "match",
            shouldAsk: false,
            reason: m.profile_match_selected({ profile: "Books" }),
          },
          {
            selector: papers,
            source: "match",
            shouldAsk: false,
            reason: m.profile_match_selected({ profile: "Papers" }),
          },
          { selector: "default", source: "bound", shouldAsk: true },
        ]);
        const pathOf = (item: Item, selector: ProfileId) =>
          plans
            .get(item.indexedKey)
            ?.previews.find((preview) => preview.selector === selector)?.path;
        expect(pathOf(personalBook, books)).toBe("Reading/BOOK0001.md");
        expect(pathOf(groupBook, papers)).toBe("Papers/BOOK0002.md");
        yield* f.editMatch(papers, 'itemType == "book"');
        const overlap = yield* f.select(personalBook);
        expect(overlap).toMatchObject({
          source: "bound",
          shouldAsk: true,
          problem: { kind: "overlap" },
        });
        expect(
          overlap.problem?.kind === "overlap" &&
            overlap.problem.candidates.map(({ id }) => id),
        ).toEqual([books, papers]);
        const selectResult = yield* f.select(personalBook, {
          headless: manual,
        });
        expect(selectResult).toEqual({
          selector: manual,
          source: "headless",
          shouldAsk: true,
        });
        const askedDefault = yield* f.select(personalBook, {
          headless: books,
          asked: "default",
        });
        expect(askedDefault).toEqual({
          selector: "default",
          source: "asked",
          shouldAsk: true,
        });
        yield* f.editMatch(manual, 'library == "group:999"');
        const askedManual = yield* f.select(personalBook, {
          asked: manual,
          headless: papers,
        });
        expect(askedManual).toEqual({
          selector: manual,
          source: "asked",
          shouldAsk: true,
        });
        const editedHeadless = yield* f.select(personalBook, {
          headless: manual,
        });
        expect(editedHeadless).toMatchObject({
          selector: manual,
          source: "headless",
        });
        expect((yield* f.select(personalBook)).problem?.kind).toBe("overlap");
      }),
  );

  describe("plans a batch of creations", () => {
    const shared = Array.from({ length: 12 }, (_, index) =>
      item({
        itemID: 1000 + index,
        libraryID: 1,
        groupID: null,
        key: `SHRD${"23456789ABCD"[index]}222`,
        itemType: "book",
      }),
    );
    const tagged = new Set([1000, 1003, 1006, 1009]);
    const unknownKey = "GNE22222";
    const keys = [
      groupBook.indexedKey,
      ...shared.map(({ indexedKey }) => indexedKey),
      unknownKey,
    ];

    async function batchHarness(context: Context.Context<never>) {
      const f = await harness(
        {
          [books]: 'tags.contains("Read")',
          [papers]: 'library == "group:118"',
        },
        {},
        { sliceSize: 4, context },
      );
      for (const { itemID, key } of shared) {
        f.client.$client.exec(
          `insert into items (itemID, itemTypeID, dateAdded, dateModified, libraryID, key) values (${itemID}, 1, '2024-01-01 00:00:00', '2024-01-01 00:00:00', 1, '${key}');`,
        );
        seedTitle(f.client, itemID, "Shared");
        if (tagged.has(itemID))
          f.client.$client.exec(
            `insert into itemTags (itemID, tagID, type) values (${itemID}, 1, 0);`,
          );
      }
      return f;
    }

    it.effect("selects each Item's Profile from one Match query", () =>
      Effect.gen(function* () {
        const f = yield* acquire(batchHarness);
        const run = vi.spyOn(f.query, "run");

        const plans = yield* f.feature.planCreations(keys);

        expect(run).toHaveBeenCalledTimes(1);
        expect([...plans.keys()]).toEqual(keys);
        expect(plans.get(groupBook.indexedKey)?.selection).toMatchObject({
          selector: papers,
          source: "match",
        });
        for (const { itemID, indexedKey } of shared)
          expect(plans.get(indexedKey)?.selection).toEqual(
            tagged.has(itemID)
              ? {
                  selector: books,
                  source: "match",
                  shouldAsk: false,
                  reason: m.profile_match_selected({ profile: "Books" }),
                }
              : { selector: "default", source: "bound", shouldAsk: true },
          );
        expect(plans.get(unknownKey)).toEqual({
          item: undefined,
          selection: { selector: "default", source: "bound", shouldAsk: true },
          previews: [],
        });
        const headless = yield* f.feature.planCreations(keys, {
          headless: books,
        });
        expect(
          new Set([...headless.values()].map(({ selection }) => selection)),
        ).toEqual(
          new Set([{ selector: books, source: "headless", shouldAsk: true }]),
        );
      }),
    );

    it.effect(
      "reserves each path across slices and resolves each document once",
      () =>
        Effect.gen(function* () {
          const f = yield* acquire(batchHarness);
          const documents = vi.spyOn(f.template, "getLiteratureNoteTemplate");
          yield* f.feature.planCreations([shared[0]!.indexedKey]);
          const perPlan = documents.mock.calls.length;
          documents.mockClear();

          const plans = yield* f.feature.planCreations(keys);

          expect(documents).toHaveBeenCalledTimes(perPlan);
          const paths = shared.map(
            ({ indexedKey }) =>
              plans
                .get(indexedKey)
                ?.previews.find(({ selector }) => selector === books)?.path,
          );
          expect(paths[0]).toBe("Reading/Shared.md");
          expect(
            paths.every((path) => path?.startsWith("Reading/Shared")),
          ).toBe(true);
          expect(new Set(paths).size).toBe(shared.length);
        }),
    );

    it.effect("ends an interrupted plan before it reads", () =>
      Effect.gen(function* () {
        const f = yield* acquire(batchHarness);
        const run = vi.spyOn(f.query, "run");
        const plan = yield* f.feature
          .planCreations(keys)
          .pipe(Effect.forkChild);
        const exit = yield* Fiber.interrupt(plan).pipe(
          Effect.andThen(Fiber.await(plan)),
        );
        expect(Exit.hasInterrupts(exit)).toBe(true);
        expect(run).not.toHaveBeenCalled();
      }),
    );
  });

  it.effect(
    "distinguishes absent, catch-all, and evaluable empty-any registry states",
    () =>
      Effect.gen(function* () {
        const f = yield* acquireHarness({
          [books]: undefined,
          [papers]: { and: [] },
          [manual]: { or: [] },
        });
        expect(
          f.profile.bridge
            .runSync(f.profile.profiles)
            .map(({ id, match }) => [id, match.state, match.summary]),
        ).toEqual([
          [books, "absent", m.profile_match_absent()],
          [manual, "evaluable", "false"],
          [papers, "all", m.profile_match_all()],
        ]);
        const selectResult = yield* f.select(article);
        expect(selectResult).toMatchObject({
          selector: papers,
          source: "match",
        });
        yield* f.editMatch(papers, "true");
        expect(
          f.profile.bridge
            .runSync(f.profile.profiles)
            .find(({ id }) => id === papers)?.match.state,
        ).toBe("all");
        yield* f.editMatch(papers, undefined);
        const withoutMatch = yield* f.select(article);
        expect(withoutMatch).toEqual({
          selector: "default",
          source: "bound",
          shouldAsk: true,
        });
      }),
  );

  it.effect.each([
    ["a syntax mistake", "library =="],
    ["a blank condition", " "],
  ] as const)(
    "keeps the document with %s active, shows its diagnostic, and skips it for every Item",
    ([, match]) =>
      Effect.gen(function* () {
        const f = yield* acquireHarness({
          [books]: { or: ["true", match] },
          [papers]: 'library == "group:118"',
        });
        const entry = f.profile.bridge
          .runSync(f.profile.profiles)
          .find(({ id }) => id === books)!;
        expect(entry.match.state).toBe("unevaluable");
        const problem =
          entry.match.state === "unevaluable" ? entry.match.problem : "";
        expect(problem).not.toBe("");
        expect(entry.match.summary).toBe(m.profile_match_problem({ problem }));
        const diagnostics = yield* f.profileService.diagnostics;
        expect(diagnostics).toEqual([]);
        const selectResult = yield* f.select(personalBook);
        expect(selectResult).toEqual({
          selector: "default",
          source: "bound",
          shouldAsk: true,
        });
        const groupSelection = yield* f.select(groupBook);
        expect(groupSelection).toMatchObject({
          selector: papers,
          source: "match",
        });
        const headlessBooks = yield* f.select(groupBook, { headless: books });
        expect(headlessBooks).toMatchObject({
          selector: books,
          source: "headless",
        });
      }),
  );

  it.effect.each([
    'library == "group:2"',
    'itemType == "novel"',
    'shelfMark == "A1"',
  ])("reads %s as a Match that holds for no Item", (match) =>
    Effect.gen(function* () {
      const f = yield* acquireHarness({ [books]: match });
      expect(f.profile.bridge.runSync(f.profile.profiles)[0]?.match.state).toBe(
        "evaluable",
      );
      for (const item of [personalBook, groupBook, article]) {
        const selectResult = yield* f.select(item);
        expect(selectResult).toMatchObject({
          selector: "default",
          source: "bound",
        });
      }
    }),
  );

  it.effect("tests any Item field", () =>
    Effect.gen(function* () {
      const f = yield* acquireHarness({ [books]: 'key == "BKPA2222"' });
      const selectResult = yield* f.select(personalBook);
      expect(selectResult).toMatchObject({
        selector: books,
        source: "match",
      });
      const articleSelection = yield* f.select(article);
      expect(articleSelection).toMatchObject({ source: "bound" });
    }),
  );

  it.effect("asks for the Profile when ZotLit Query cannot read the Item", () =>
    Effect.gen(function* () {
      const f = yield* acquireHarness({
        [books]: "true",
        [papers]: 'itemType == "book"',
      });
      const selectResult = yield* f.select(personalBook);
      expect(selectResult).toMatchObject({
        shouldAsk: true,
        problem: { kind: "overlap" },
      });
      vi.spyOn(f.query, "run").mockReturnValue(
        Effect.succeed({ kind: "cancelled" }),
      );
      const cancelledQuery = yield* f.select(personalBook);
      expect(cancelledQuery).toEqual({
        selector: "default",
        source: "bound",
        shouldAsk: true,
      });
    }),
  );

  it.effect(
    "excludes Default with match, failed manifests, and colliding documents from selection",
    () =>
      Effect.gen(function* () {
        const f = yield* acquireHarness(
          { [books]: "true" },
          {
            "templates/zotlit-profile.default.md": profileDocument(
              "default",
              "true",
            ),
            "templates/zotlit-profile.duplicate.md": profileDocument(
              books,
              "true",
            ),
            "templates/zotlit-profile.invalid.md": profileDocument(
              papers,
              "true",
              "unknown: true",
            ),
          },
        );
        expect(f.profile.bridge.runSync(f.profile.profiles)).toEqual([]);
        expect(
          f.profile.bridge.runSync(f.profile.resolveProfile("default")),
        ).toBeUndefined();
        const diagnostics = yield* f.profileService.diagnostics;
        expect(diagnostics).toEqual(
          arrayContaining([
            objectContaining({
              path: "templates/zotlit-profile.default.md",
              message: stringContaining("Default Profile carries no match"),
            }),
            objectContaining({
              path: "templates/zotlit-profile.duplicate.md",
              code: "duplicate-profile-id",
            }),
            objectContaining({
              path: "templates/zotlit-profile.invalid.md",
              code: "invalid-profile-document",
            }),
          ]),
        );
        const selectResult = yield* f.select(personalBook);
        expect(selectResult).toMatchObject({
          source: "bound",
        });
      }),
  );

  it.effect(
    "uses Collection paths in both Libraries and separates descendant from direct filing",
    () =>
      Effect.gen(function* () {
        const f = yield* acquireHarness({
          [books]: 'collections.within("Project")',
        });
        for (const item of [personalBook, groupBook, article]) {
          const selectResult = yield* f.select(item);
          expect(selectResult).toMatchObject({
            selector: books,
            source: "match",
          });
        }
        yield* f.editMatch(books, 'collections.contains("Project")');
        const personalInProject = yield* f.select(personalBook);
        expect(personalInProject).toMatchObject({
          source: "bound",
        });
        const articleInProject = yield* f.select(article);
        expect(articleInProject).toMatchObject({ selector: books });
        yield* f.editMatch(books, 'collections.contains("Other")');
        const personalInOther = yield* f.select(personalBook);
        expect(personalInOther).toMatchObject({
          selector: books,
        });
        const groupInOther = yield* f.select(groupBook);
        expect(groupInOther).toMatchObject({ source: "bound" });
      }),
  );

  it.effect(
    "uses renamed and trashed Collections as current facts; unknown paths stay evaluable nonmatches",
    () =>
      Effect.gen(function* () {
        const f = yield* acquireHarness({
          [books]: 'collections.within("Gone")',
        });
        expect(
          f.profile.bridge.runSync(f.profile.profiles)[0]?.match.state,
        ).toBe("evaluable");
        const selectResult = yield* f.select(personalBook);
        expect(selectResult).toMatchObject({
          source: "bound",
        });
        yield* f.editMatch(books, 'collections.contains("Project/Drafts")');
        f.client.$client.exec(
          "update collections set collectionName = 'Manuscripts' where collectionID = 101",
        );
        const afterRename = yield* f.select(personalBook);
        expect(afterRename).toMatchObject({
          source: "bound",
        });
        expect(
          listCollectionChoices(
            f.client,
            f.bridge.runSync(f.libraryScope.libraries),
          ).map(({ path }) => path.join("/")),
        ).toContain("Project/Manuscripts");
        yield* f.editMatch(books, 'collections.within("Project")');
        f.client.$client.exec(
          "insert into deletedCollections (collectionID) values (100)",
        );
        const personalAfterTrash = yield* f.select(personalBook);
        expect(personalAfterTrash).toMatchObject({
          source: "bound",
        });
        const groupAfterTrash = yield* f.select(groupBook);
        expect(groupAfterTrash).toMatchObject({ selector: books });
      }),
  );

  it.effect.each([
    [personalBook, 'tags.contains("Read")'],
    [personalBook, 'tags.contains("READ")'],
  ] as const)(
    "creates with the Profile selected by exact manual or automatic Tag names",
    ([item, match]) =>
      Effect.gen(function* () {
        const f = yield* acquireHarness({
          [books]: match,
          [papers]: 'tags.contains("read")',
        });
        const selection = yield* f.select(item);
        expect(selection).toMatchObject({ selector: books, source: "match" });
        const preview = (yield* f.previews(item)).find(
          ({ selector }) => selector === selection.selector,
        )!;
        const createResult = yield* preview.create();
        expect(createResult).toMatchObject({
          outcome: "created",
          file: { path: `Reading/${titles[item.itemID]}.md` },
        });
        expect(
          f.vault.contents.get(`Reading/${titles[item.itemID]}.md`),
        ).toContain(`${FIELD_LITERATURE_NOTE_PROFILE}: Books (${books})`);
      }),
  );

  it.effect(
    "expresses precedence through disjoint alternatives and exclusions",
    () =>
      Effect.gen(function* () {
        const f = yield* acquireHarness({
          [papers]: {
            and: [
              'library == "personal"',
              {
                or: [
                  'collections.within("Project")',
                  'tags.contains("auto-tag")',
                ],
              },
              'itemType != "book"',
            ],
          },
          [books]: '!(tags.contains("Read") || itemType == "journalArticle")',
          [manual]: 'tags.contains("READ") && !collections.contains("Project")',
        });
        const selections = yield* Effect.forEach(
          [article, groupBook, personalBook],
          (item) => f.select(item),
          { concurrency: 1 },
        );
        expect(selections.map(({ selector }) => selector)).toEqual([
          papers,
          books,
          manual,
        ]);
      }),
  );

  it.effect(
    "freezes the preview across match and Item edits, and keeps existing note membership",
    () =>
      Effect.gen(function* () {
        const f = yield* acquireHarness({
          [books]: 'tags.contains("Read") && collections.contains("Other")',
          [papers]: 'itemType == "journalArticle"',
        });
        const selection = yield* f.select(personalBook);
        const preview = (yield* f.previews(personalBook)).find(
          ({ selector }) => selector === selection.selector,
        )!;
        expect(preview.path).toBe("Reading/BOOK0001.md");
        yield* f.editMatch(books, 'itemType == "thesis"');
        yield* f.editMatch(papers, 'itemType == "book"');
        f.client.$client.exec(
          "delete from itemTags where itemID = 1; delete from collectionItems where itemID = 1",
        );
        expect(selection).toMatchObject({
          selector: books,
          reason: m.profile_match_selected({ profile: "Books" }),
        });
        const created = yield* preview.create();
        expect(created).toMatchObject({
          outcome: "created",
          file: { path: "Reading/BOOK0001.md" },
        });
        const selectResult = yield* f.select(personalBook);
        expect(selectResult).toMatchObject({
          selector: papers,
        });
        expect(
          created.outcome === "created" &&
            f.profile.bridge.runSync(f.profile.profileOf(created.file)),
        ).toMatchObject({ ok: true, profile: { selector: books } });
        const note = yield* f.feature.createNote(personalBook, {
          profile: papers,
        });
        expect(note).toMatchObject({
          outcome: "refused",
          diagnostic: { code: "literature-note-exists" },
        });
        expect(f.vault.contents.get("Reading/BOOK0001.md")).toContain(
          `${FIELD_LITERATURE_NOTE_PROFILE}: Books (${books})`,
        );
        expect(f.vault.contents.has("Papers/BOOK0001.md")).toBe(false);
      }),
  );

  it.effect("stops a prepared write if its Profile document disappears", () =>
    Effect.gen(function* () {
      const f = yield* acquireHarness({ [books]: "true" });
      const preview = (yield* f.previews(personalBook)).find(
        ({ selector }) => selector === books,
      )!;
      yield* f.deleteProfile(books);
      const createResult = yield* preview.create();
      expect(createResult).toMatchObject({
        outcome: "refused",
        diagnostic: { code: "unknown-literature-note-profile" },
      });
      expect(f.vault.contents.has("Reading/BOOK0001.md")).toBe(false);
    }),
  );
});
