import type { SettingsOverrides } from "#obsidian/settings/__fixtures__/settings.ts";
import type { SettingsFixture } from "#obsidian/settings/__fixtures__/settings.ts";
import * as NodeFileSystem from "@effect/platform-node/NodeFileSystem";
import { it } from "@effect/vitest";
import { Context, Effect, Exit, Fiber, Layer, Queue, Stream } from "effect";
import { TestClock } from "effect/testing";
import { mkdir, mkdtemp, rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect } from "vitest";

import { stubParseXml } from "@zotlit/citations/__fixtures__/pandoc/csl-xml.ts";
import { bibliographyRenderFixture } from "@zotlit/citations/__fixtures__/pandoc/render-cache.ts";
import type { BibliographyRenderFixtureOptions } from "@zotlit/citations/__fixtures__/pandoc/render-cache.ts";
import type {
  BibliographyEntry,
  RenderedCitation,
} from "@zotlit/citations/core/pandoc/rendered.ts";
import { layerInstalledCitationStyles } from "@zotlit/citations/desktop/pandoc/citation-styles-layer.ts";
import type {
  CitationEngineApi,
  CitationsRequest,
  FormatRequest,
} from "@zotlit/citations/obsidian/citation-engine/engine.ts";
import { CitationEngine } from "@zotlit/citations/obsidian/citation-engine/service.ts";
import { layerBibliographyRender } from "@zotlit/citations/obsidian/pandoc/render-cache-layer.ts";
import {
  BibliographyRender,
  missingStyleChanges,
} from "@zotlit/citations/obsidian/pandoc/render-cache.ts";
import type { Inlines } from "@zotlit/citations/worker/citation-engine/ast.ts";
import { CitationEngineError } from "@zotlit/citations/worker/citation-engine/rpc.ts";
import { scanNote } from "@zotlit/citations/worker/citation-index/scan-note.ts";
import type { CslItemData } from "@zotlit/db";
import { profileRuntimeOf } from "@zotlit/notes/__fixtures__/profile.ts";
import { createTemplateHost } from "@zotlit/notes/__fixtures__/template.ts";
import {
  defaultProfileStyle,
  layerProfileStyles,
} from "@zotlit/notes/obsidian/profile/profile-styles.ts";
import { updateDefaultLiteratureNoteProfileBindings } from "@zotlit/notes/obsidian/profile/settings.ts";
import { testPluginHost } from "@zotlit/obsidian-kit/__fixtures__/plugin-host.ts";
import { testEvent } from "@zotlit/plugin-kernel/__fixtures__/event-stream.ts";
import { readyChanges } from "@zotlit/plugin-kernel/__fixtures__/graph-built.ts";
import { stubService } from "@zotlit/plugin-kernel/__fixtures__/service-stub.ts";
import { subscribe } from "@zotlit/plugin-kernel/effect-stream.ts";
import { layerQueryClients } from "@zotlit/plugin-services/core/query-client/service.ts";
import { ZoteroPref } from "@zotlit/plugin-services/core/zotero-pref/service.ts";
import { zoteroPrefFixture } from "@zotlit/plugin-services/desktop/zotero-pref/__fixtures__/zotero-pref.ts";
import {
  notStringMatching,
  stringContaining,
} from "@zotlit/shared/__fixtures__/matchers";
import { ZoteroReads } from "@zotlit/zotero-reads/client/service.ts";

import { buildSeededSettings } from "#obsidian/settings/__fixtures__/settings.ts";

stubParseXml();

const APA = "http://www.zotero.org/styles/apa";
const IEEE = "http://www.zotero.org/styles/ieee";

it.effect.each(["Profile", "preference override"] as const)(
  "two immediate %s changes each invalidate through the native stream",
  (dependency) =>
    Effect.gen(function* () {
      const profile = yield* profileRuntimeOf(createTemplateHost());
      const { pref } = yield* zoteroPrefFixture();
      const dependencies = yield* profile.runtime.contextEffect;
      const context = yield* Layer.build(
        layerBibliographyRender.pipe(
          Layer.provide([layerProfileStyles, layerInstalledCitationStyles]),
          Layer.provide(Layer.succeedContext(dependencies)),
          Layer.provide(Layer.succeed(ZoteroPref, pref)),
          Layer.provide(testPluginHost().layer),
          Layer.provide(layerQueryClients),
          Layer.provide(NodeFileSystem.layer),
          Layer.provide(
            Layer.succeed(
              ZoteroReads,
              stubService<ZoteroReads["Service"]>("ZoteroReads", {
                events: Stream.never,
              }),
            ),
          ),
          Layer.provide(
            Layer.succeed(
              CitationEngine,
              stubService<CitationEngine["Service"]>("CitationEngine", {}),
            ),
          ),
        ),
      );
      const cache = Context.get(context, BibliographyRender);
      const invalidated = yield* Queue.unbounded<void>();
      yield* Stream.runForEach(cache.invalidated, () =>
        Queue.offer(invalidated, undefined),
      ).pipe(Effect.forkScoped({ startImmediately: true }));
      if (dependency === "Profile") {
        profile.bridge.runSync(
          updateDefaultLiteratureNoteProfileBindings(profile.settings, {
            "note.literature-folder": "First",
          }),
        );
        profile.bridge.runSync(
          updateDefaultLiteratureNoteProfileBindings(profile.settings, {
            "note.literature-folder": "Second",
          }),
        );
      } else {
        yield* pref.setDataDir("/other-data");
        yield* pref.setDataDir(null);
      }
      const items = yield* Queue.takeN(invalidated, 2);
      expect(items).toHaveLength(2);
    }),
);

it.effect(
  "built cache exposes loaded settings and every immediate state change",
  () =>
    Effect.gen(function* () {
      const harness = yield* harnessOf({ "citation.locale": "en-US" });
      expect(
        harness.cache.bridge.runSync(harness.cache.state).vaultPresentation
          .locale,
      ).toBe("en-US");
      const locales = yield* Queue.unbounded<string | null>();
      const stop = subscribe(
        harness.cache.runtime,
        harness.cache.changes,
        (state) => Queue.offerUnsafe(locales, state.vaultPresentation.locale),
      );
      harness.bridge.runSync(
        harness.settings.update({ "citation.locale": "fr-FR" }),
      );
      harness.bridge.runSync(
        harness.settings.update({ "citation.locale": "de-DE" }),
      );
      const items = yield* Queue.takeN(locales, 3);
      expect(items).toEqual(["en-US", "fr-FR", "de-DE"]);
      stop();
    }),
);

it.effect.each(["share", "import"] as const)(
  "preparing a Profile %s with unchanged templates keeps held renders",
  (operation) =>
    Effect.gen(function* () {
      const { profile, profileService } =
        yield* profileRuntimeOf(createTemplateHost());
      const harness = yield* harnessOf({}, undefined, profile);
      const changes: unknown[] = [];
      subscribe(
        profile.runtime,
        profile.changes.pipe(
          Stream.drop(1),
          Stream.map(() => undefined),
        ),
        () => changes.push(profile.bridge.runSync(profile.outcome)),
      );
      const items = [item("alpha")];
      const before = yield* Effect.promise(() =>
        harness.cache.bridge.runPromise(harness.cache.read({ items })),
      );
      const published = profile.bridge.runSync(profile.outcome);
      if (operation === "share") yield* profileService.prepareShare("default");
      else
        yield* profileService.prepareImport(
          (yield* profile.getBuiltInSource).replace(
            "id: default",
            "id: Bk3Qn7XvT2Lp",
          ),
        );
      expect(profile.bridge.runSync(profile.outcome)).toBe(published);
      expect(changes).toEqual([]);
      expect(harness.invalidations).toEqual([]);
      const bibliography = yield* Effect.promise(() =>
        harness.cache.bridge.runPromise(harness.cache.read({ items })),
      );
      expect(bibliography).toBe(before);
      expect(harness.engine.requests).toHaveLength(1);
    }),
);

it.effect("a late native subscriber sees the unavailable selected style", () =>
  Effect.gen(function* () {
    const h = yield* harnessOf({ "citation.references-style": APA });
    yield* Effect.promise(() =>
      h.cache.bridge.runPromise(h.cache.read({ items: [item("alpha")] })),
    );
    const service = yield* Effect.promise(() =>
      h.cache.runtime.runPromise(BibliographyRender),
    );
    const values = yield* Stream.runCollect(Stream.take(service.changes, 1));
    expect(values).toEqual([
      {
        vaultPresentation: { styleId: APA, locale: null },
        missingStyle: APA,
      },
    ]);
  }),
);

it.effect("a read that waits after unload ends at once", () =>
  Effect.gen(function* () {
    const h = yield* harnessOf({ "citation.references-style": APA });
    yield* Effect.promise(() => h.cache.runtime.dispose());
    const read = yield* Effect.promise(() =>
      h.cache.bridge.runPromiseExit(h.cache.read({ items: [item("alpha")] })),
    );
    expect(Exit.hasInterrupts(read)).toBe(true);
  }),
);

it.effect(
  "runtime disposal ends state delivery and releases composing reads",
  () =>
    Effect.gen(function* () {
      const h = yield* harnessOf();
      const service = yield* Effect.promise(() =>
        h.cache.runtime.runPromise(BibliographyRender),
      );
      const subscribed = yield* Queue.unbounded<void>();
      const stream = yield* Stream.runForEach(service.changes, () =>
        Queue.offer(subscribed, undefined),
      ).pipe(Effect.forkScoped());
      yield* Queue.take(subscribed);
      const seen: unknown[] = [];
      subscribe(h.cache.runtime, h.cache.changes, (state) => seen.push(state));
      const last = h.cache.bridge.runSync(h.cache.state);
      const gate = Promise.withResolvers<void>();
      const started = Promise.withResolvers<void>();
      h.engine.gate = gate;
      h.engine.stamp = () => {
        started.resolve();
        return "";
      };
      const pending = expect(
        h.cache.bridge.runPromise(h.cache.read({ items: [item("alpha")] })),
      ).rejects.toMatchObject({ name: "AbortError" });
      yield* Effect.promise(() => started.promise);
      yield* Effect.promise(() => h.cache.runtime.dispose());
      yield* Fiber.join(stream);
      yield* Effect.promise(() => pending);
      h.bridge.runSync(h.settings.update({ "citation.locale": "fr-FR" }));
      h.db.notifyChanged();
      h.profileEvents.emit("changed");
      h.zoteroPref.resolvedChanged();
      expect(seen).toEqual([last]);
      expect(h.cache.bridge.runSync(h.cache.state)).toBe(last);
      expect(h.cache.bridge.runSync(h.cache.state).vaultPresentation).toEqual(
        last.vaultPresentation,
      );
      yield* Effect.promise(() =>
        expect(
          h.cache.bridge.runPromise(h.cache.read({ citations: [], items: [] })),
        ).rejects.toMatchObject({
          name: "AbortError",
        }),
      );
      expect(() =>
        subscribe(h.cache.runtime, missingStyleChanges(h.cache.changes), () => {
          throw new Error("closed listener");
        })(),
      ).not.toThrow();
      gate.resolve();
    }),
);

it.effect(
  "Profile preparation observes changed partials and invalidates held renders",
  () =>
    Effect.gen(function* () {
      const path = "templates/zotlit-partial.summary.md";
      const host = createTemplateHost({ [path]: "Original summary" });
      const { profile, profileService } = yield* profileRuntimeOf(host);
      const harness = yield* harnessOf({}, undefined, profile);
      const items = [item("alpha")];
      yield* Effect.promise(() =>
        harness.cache.bridge.runPromise(harness.cache.read({ items })),
      );
      host.vault.modifyFile(path, "Updated summary");
      const preparing = yield* Effect.forkChild(
        profileService.prepareShare("default"),
        { startImmediately: true },
      );
      yield* TestClock.adjust(500);
      const plan = yield* Fiber.join(preparing);
      const renderResult = yield* plan.render({
        version: "1.0.0",
        author: "",
        description: "",
        partials: ["summary"],
      });
      expect(renderResult).toContain("Updated summary");
      yield* Queue.take(harness.invalidated);
      expect(harness.invalidations).toHaveLength(1);
      yield* Effect.promise(() =>
        harness.cache.bridge.runPromise(harness.cache.read({ items })),
      );
      expect(harness.engine.requests).toHaveLength(2);
    }),
);

function item(id: string): CslItemData {
  return { id, type: "article-journal" };
}

class EngineStub {
  readonly requests: FormatRequest[] = [];
  readonly citationRequests: CitationsRequest[] = [];
  readonly api: CitationEngineApi<never> = {
    bibliography: (request) =>
      Effect.tryPromise({
        try: () => this.renderBibliography(request),
        catch: refused,
      }),
    citations: (request) =>
      Effect.tryPromise({
        try: () =>
          this.formatGroups(request).then((citations) => ({
            citations,
            entries: [],
          })),
        catch: refused,
      }),
  };
  fails = false;
  gate: PromiseWithResolvers<void> | null = null;
  stamp: () => string = () => "";

  renderBibliography(
    request: FormatRequest,
  ): Promise<readonly BibliographyEntry[]> {
    this.requests.push(request);
    if (this.fails) return Promise.reject(new Error("no"));
    const stamp = this.stamp();
    const entries = () =>
      request.items.map(({ id }, index) => ({
        id,
        marker: inlines(String(index + 1)),
        content: inlines(`entry for ${id}${stamp}`),
      }));
    return this.gate
      ? this.gate.promise.then(entries)
      : Promise.resolve(entries());
  }

  formatGroups(
    request: CitationsRequest,
  ): Promise<readonly RenderedCitation[]> {
    this.citationRequests.push(request);
    if (this.fails) return Promise.reject(new Error("no"));
    return Promise.resolve(
      request.citations.map((source) => ({
        content: inlines(`cite for ${source[0]!.citationMode.t}`),
        citations: [],
      })),
    );
  }
}

const refused = (error: unknown) =>
  CitationEngineError.make({
    kind: "refused",
    message: error instanceof Error ? error.message : String(error),
  });

function inlines(text: string): Inlines {
  return [{ t: "Str", c: text }];
}

class DatabaseStub {
  readonly #events = testEvent<void>();
  readonly events = this.#events.stream.pipe(
    Stream.map(() => ({ _tag: "changed" as const })),
  );
  notifyChanged() {
    this.#events.emit();
  }
}

class ZoteroPrefStub {
  readonly #events = testEvent<void>();
  readonly moves = this.#events.stream;
  readonly dataDir: string;

  constructor(dataDir = "/nowhere/zotlit-render-cache") {
    this.dataDir = dataDir;
  }
  resolvedChanged() {
    this.#events.emit();
  }
}

interface Harness extends AsyncDisposable {
  cache: Awaited<ReturnType<typeof bibliographyRenderFixture>>;
  engine: EngineStub;
  db: DatabaseStub;
  zoteroPref: ZoteroPrefStub;
  settings: SettingsFixture;
  bridge: SettingsFixture["bridge"];
  invalidations: number[];
  invalidated: Queue.Queue<void>;
  profileEvents: {
    emit(event: "changed"): void;
  };
  missingStyles: string[];
}

async function openHarness(
  overrides: SettingsOverrides,
  dataDir: string | undefined,
  {
    profile,
    context,
    invalidated,
  }: {
    profile?: BibliographyRenderFixtureOptions["profile"];
    context?: Context.Context<never>;
    invalidated: Queue.Queue<void>;
  },
): Promise<Harness> {
  await using stack = new AsyncDisposableStack();
  const db = new DatabaseStub();
  const engine = new EngineStub();
  const zoteroPref = new ZoteroPrefStub(dataDir);
  const settings = stack.use(
    await buildSeededSettings({
      "citation.references-style": null,
      ...overrides,
    }),
  );
  const profileChanged = testEvent<void>();
  const profileEvents = { emit: (_event: "changed") => profileChanged.emit() };
  const cache = stack.use(
    await bibliographyRenderFixture(
      {
        profile: {
          vaultStyleId: defaultProfileStyle,
          changes: profile?.changes ?? readyChanges(profileChanged.stream),
        },
        db,
        engine: engine.api,
        zoteroPref,
        settings,
      },
      context,
    ),
  );

  const invalidations: number[] = [];
  subscribe(cache.runtime, cache.invalidated, () => {
    invalidations.push(invalidations.length + 1);
    Queue.offerUnsafe(invalidated, undefined);
  });
  const missingStyles: string[] = [];
  subscribe(cache.runtime, missingStyleChanges(cache.changes), (styleId) =>
    missingStyles.push(styleId),
  );

  const held = stack.move();
  return {
    cache,
    engine,
    db,
    zoteroPref,
    settings,
    bridge: settings.bridge,
    invalidations,
    invalidated,
    profileEvents,
    missingStyles,
    [Symbol.asyncDispose]: () => held[Symbol.asyncDispose](),
  };
}

function independentXml(styleId: string, title = "Selected"): string {
  return [
    '<style xmlns="http://purl.org/net/xbiblio/csl" version="1.0">',
    `<info><title>${title}</title><id>${styleId}</id></info>`,
    "<bibliography><layout /></bibliography>",
    "</style>",
  ].join("\n");
}

async function installStyle(...styleIds: readonly string[]): Promise<
  AsyncDisposable & {
    dataDir: string;
    edit(index: number, xml: string): Promise<void>;
  }
> {
  await using stack = new AsyncDisposableStack();
  const dataDir = stack.adopt(
    await mkdtemp(join(tmpdir(), "zotlit-render-style-")),
    (dir) => rm(dir, { recursive: true, force: true }),
  );
  const stylesDir = join(dataDir, "styles");
  await mkdir(stylesDir, { recursive: true });
  for (const [index, styleId] of styleIds.entries()) {
    await writeFile(
      join(stylesDir, `selected-${index}.csl`),
      independentXml(styleId),
    );
  }
  let written = 1_700_000_000;
  const edit = async (index: number, xml: string): Promise<void> => {
    const path = join(stylesDir, `selected-${index}.csl`);
    await writeFile(path, xml);
    written += 1;
    await utimes(path, written, written);
  };
  const held = stack.move();
  return {
    dataDir,
    edit,
    [Symbol.asyncDispose]: () => held[Symbol.asyncDispose](),
  };
}

const DEPENDENT = "http://www.zotero.org/styles/dependent";

async function installDependent(parentId: string): Promise<
  AsyncDisposable & {
    dataDir: string;
    pointAt(parentId: string): Promise<void>;
  }
> {
  await using stack = new AsyncDisposableStack();
  const dataDir = stack.adopt(
    await mkdtemp(join(tmpdir(), "zotlit-render-parent-")),
    (dir) => rm(dir, { recursive: true, force: true }),
  );
  const stylesDir = join(dataDir, "styles");
  await mkdir(join(stylesDir, "hidden"), { recursive: true });
  for (const [index, id] of [APA, IEEE].entries()) {
    await writeFile(
      join(stylesDir, "hidden", `parent-${index}.csl`),
      independentXml(id),
    );
  }
  const path = join(stylesDir, "dependent.csl");
  let written = 1_700_000_000;
  const pointAt = async (id: string): Promise<void> => {
    await writeFile(
      path,
      [
        '<style xmlns="http://purl.org/net/xbiblio/csl" version="1.0">',
        `<info><title>Dependent</title><id>${DEPENDENT}</id>`,
        `<link href="${id}" rel="independent-parent"/></info>`,
        "</style>",
      ].join("\n"),
    );
    written += 1;
    await utimes(path, written, written);
  };
  await pointAt(parentId);
  const held = stack.move();
  return {
    dataDir,
    pointAt,
    [Symbol.asyncDispose]: () => held[Symbol.asyncDispose](),
  };
}

describe("BibliographyRenderCache", () => {
  it.effect(
    "hands two consumers of the same ordered cited set one render",
    () =>
      Effect.gen(function* () {
        const harness = yield* harnessOf();
        const { cache, engine } = harness;
        const items = [item("alpha"), item("zebra")];

        const [first, second] = yield* Effect.promise(() =>
          Promise.all([
            cache.bridge.runPromise(cache.read({ items })),
            cache.bridge.runPromise(
              cache.read({ items: [item("alpha"), item("zebra")] }),
            ),
          ]),
        );
        const third = yield* Effect.promise(() =>
          cache.bridge.runPromise(
            cache.read({ items: [item("alpha"), item("zebra")] }),
          ),
        );

        expect(engine.requests).toHaveLength(1);
        expect(first).toMatchObject({
          citations: [],
          entries: [{ id: "alpha" }, { id: "zebra" }],
          hasEntryMarkers: true,
        });
        expect(second).toBe(first);
        expect(third).toBe(first);
      }),
  );

  it.effect("renders again for a different cited set, order included", () =>
    Effect.gen(function* () {
      const harness = yield* harnessOf();
      const { cache, engine } = harness;

      yield* Effect.promise(() =>
        cache.bridge.runPromise(
          cache.read({ items: [item("alpha"), item("zebra")] }),
        ),
      );
      yield* Effect.promise(() =>
        cache.bridge.runPromise(
          cache.read({ items: [item("zebra"), item("alpha")] }),
        ),
      );
      yield* Effect.promise(() =>
        cache.bridge.runPromise(cache.read({ items: [item("alpha")] })),
      );

      expect(engine.requests).toHaveLength(3);
    }),
  );

  it.effect("drops every render when the Zotero database changes", () =>
    Effect.gen(function* () {
      const harness = yield* harnessOf();
      const { cache, engine, db, invalidations } = harness;
      const items = [item("alpha")];

      yield* Effect.promise(() =>
        cache.bridge.runPromise(cache.read({ items })),
      );
      db.notifyChanged();
      yield* Effect.promise(() =>
        cache.bridge.runPromise(cache.read({ items })),
      );

      expect(invalidations).toHaveLength(1);
      expect(engine.requests).toHaveLength(2);
    }),
  );

  it.effect("drops every render when the Zotero data directory moves", () =>
    Effect.gen(function* () {
      const harness = yield* harnessOf();
      const { cache, engine, zoteroPref, invalidations } = harness;
      const items = [item("alpha")];

      yield* Effect.promise(() =>
        cache.bridge.runPromise(cache.read({ items })),
      );
      zoteroPref.resolvedChanged();
      yield* Effect.promise(() =>
        cache.bridge.runPromise(cache.read({ items })),
      );

      expect(invalidations).toHaveLength(1);
      expect(engine.requests).toHaveLength(2);
    }),
  );

  it.effect(
    "drops every render when the Citation and References Style changes",
    () =>
      Effect.gen(function* () {
        const harness = yield* harnessOf();
        const { cache, engine, settings, invalidations } = harness;
        const items = [item("alpha")];

        yield* Effect.promise(() =>
          cache.bridge.runPromise(cache.read({ items })),
        );
        harness.bridge.runSync(
          updateDefaultLiteratureNoteProfileBindings(settings, {
            "citation.references-style": IEEE,
          }),
        );
        const changed = yield* Effect.promise(() =>
          cache.bridge.runPromise(cache.read({ items })),
        );
        harness.bridge.runSync(
          updateDefaultLiteratureNoteProfileBindings(settings, {
            "citation.references-style": IEEE,
          }),
        );

        expect(invalidations).toHaveLength(1);
        expect(changed).toBeNull();
        expect(engine.requests).toHaveLength(1);
      }),
  );

  it.effect(
    "drops every render when a named Profile citation style changes",
    () =>
      Effect.gen(function* () {
        const harness = yield* harnessOf();
        const { cache, invalidations } = harness;

        yield* Effect.promise(() =>
          cache.bridge.runPromise(cache.read({ items: [item("alpha")] })),
        );
        harness.profileEvents.emit("changed");

        expect(invalidations).toHaveLength(1);
      }),
  );

  it.effect("formats nothing for a document that cites nothing", () =>
    Effect.gen(function* () {
      const harness = yield* harnessOf();
      const { cache, engine } = harness;

      yield* Effect.promise(() =>
        expect(
          cache.bridge.runPromise(cache.read({ items: [] })),
        ).resolves.toEqual({
          citations: [],
          entries: [],
          hasEntryMarkers: false,
        }),
      );
      expect(engine.requests).toHaveLength(0);
    }),
  );

  it.effect(
    "stops a document that cites nothing under a style it cannot reach",
    () =>
      Effect.gen(function* () {
        const installed = yield* Effect.acquireDisposable(
          Effect.promise(() => installStyle(APA)),
        );
        const harness = yield* harnessOf(
          { "citation.references-style": APA },
          installed.dataDir,
        );
        const { cache, missingStyles } = harness;

        yield* Effect.promise(() =>
          expect(
            cache.bridge.runPromise(
              cache.read({ items: [] }, { presentation: { styleId: IEEE } }),
            ),
          ).resolves.toBeNull(),
        );
        expect(missingStyles).toEqual([]);
      }),
  );

  it.effect("clears a failed read on invalidation", () =>
    Effect.gen(function* () {
      const harness = yield* harnessOf();
      const { cache, engine, db } = harness;
      const items = [item("alpha")];

      engine.fails = true;
      yield* Effect.promise(() =>
        expect(cache.bridge.runPromise(cache.read({ items }))).rejects.toThrow(
          "no",
        ),
      );
      engine.fails = false;
      yield* Effect.promise(() =>
        expect(cache.bridge.runPromise(cache.read({ items }))).rejects.toThrow(
          "no",
        ),
      );
      expect(engine.requests).toHaveLength(1);

      db.notifyChanged();
      yield* Effect.promise(() =>
        expect(
          cache.bridge.runPromise(cache.read({ items })),
        ).resolves.toMatchObject({ entries: [{ id: "alpha" }] }),
      );

      expect(engine.requests).toHaveLength(2);
    }),
  );

  it.effect.each(["bibliography", "citations"] as const)(
    "uses current item data after an in-flight %s render is invalidated",
    (kind) =>
      Effect.gen(function* () {
        const h = yield* harnessOf();
        const started = Promise.withResolvers<void>();
        const gate = Promise.withResolvers<void>();
        const titles: string[] = [];
        const content = async (items: readonly CslItemData[]) => {
          const title = String(items[0]?.title);
          titles.push(title);
          if (titles.length === 1) {
            started.resolve();
            await gate.promise;
          }
          return inlines(title);
        };
        h.engine.renderBibliography = async ({ items }) => [
          { id: "alpha", marker: undefined, content: await content(items) },
        ];
        h.engine.formatGroups = async ({ items }) => [
          { citations: [], content: await content(items) },
        ];
        const read = (title: string) => {
          const items = [{ ...item("alpha"), title }];
          return kind === "bibliography"
            ? h.cache.bridge
                .runPromise(h.cache.read({ items }))
                .then((value) => value?.entries)
            : h.cache.bridge
                .runPromise(
                  h.cache.read({
                    citations: ["[@alpha]"].map(citationGroup),
                    items,
                  }),
                )
                .then((value) => value?.citations);
        };
        const first = read("Old title");
        yield* Effect.promise(() => started.promise);
        h.db.notifyChanged();
        const updated = read("Current title");
        gate.resolve();
        yield* Effect.promise(async () => await first);

        expect(
          (yield* Effect.promise(async () => await updated))?.[0]?.content,
        ).toEqual(inlines("Current title"));
        expect(
          (yield* Effect.promise(async () => await read("Current title")))?.[0]
            ?.content,
        ).toEqual(inlines("Current title"));
      }),
  );

  it.effect.each(["bibliography", "citations"] as const)(
    "reports a failed %s read to an owner that composes it",
    (kind) =>
      Effect.gen(function* () {
        const h = yield* harnessOf();
        const read = () =>
          kind === "bibliography"
            ? h.cache.bridge.runPromise(
                h.cache.read({ items: [item("alpha")] }),
              )
            : h.cache.bridge.runPromise(
                h.cache.read({
                  citations: ["[@alpha]"].map(citationGroup),
                  items: [item("alpha")],
                }),
              );
        yield* Effect.promise(async () => await read());
        h.db.notifyChanged();
        h.engine.fails = true;

        yield* Effect.promise(() => expect(read()).rejects.toThrow("no"));
        yield* Effect.promise(() => expect(read()).rejects.toThrow("no"));
        expect(
          kind === "bibliography"
            ? h.engine.requests
            : h.engine.citationRequests,
        ).toHaveLength(2);
      }),
  );

  it.effect("discards a render an invalidation landed on", () =>
    Effect.gen(function* () {
      const harness = yield* harnessOf();
      const { cache, engine, db } = harness;
      const items = [item("alpha")];
      const started = Promise.withResolvers<void>();
      const gate = Promise.withResolvers<void>();
      engine.stamp = () => {
        if (engine.requests.length === 2) started.resolve();
        return ` #${engine.requests.length}`;
      };
      const read = () => cache.bridge.runPromise(cache.read({ items }));
      yield* Effect.promise(() => read());

      engine.gate = gate;
      db.notifyChanged();
      const replacing = read();
      yield* Effect.promise(() => started.promise);
      db.notifyChanged();
      gate.resolve();

      yield* Effect.promise(() =>
        expect(replacing).resolves.toMatchObject({
          entries: [{ content: inlines("entry for alpha #3") }],
        }),
      );
      yield* Effect.promise(() =>
        expect(read()).resolves.toMatchObject({
          entries: [{ content: inlines("entry for alpha #3") }],
        }),
      );
      expect(engine.requests).toHaveLength(3);
    }),
  );

  it.effect(
    "keeps an unavailable selected style out of every formatting surface",
    () =>
      Effect.gen(function* () {
        const harness = yield* harnessOf({
          "citation.references-style": APA,
        });
        const { cache, engine, missingStyles } = harness;

        yield* Effect.promise(() =>
          expect(
            cache.bridge.runPromise(cache.read({ items: [item("alpha")] })),
          ).resolves.toBeNull(),
        );
        yield* Effect.promise(() =>
          expect(
            cache.bridge.runPromise(
              cache.read({
                citations: ["[@alpha]"].map(citationGroup),
                items: [item("alpha")],
              }),
            ),
          ).resolves.toBeNull(),
        );
        yield* Effect.promise(() =>
          cache.bridge.runPromise(cache.read({ items: [item("alpha")] })),
        );

        expect(engine.requests).toHaveLength(0);
        expect(engine.citationRequests).toHaveLength(0);
        expect(missingStyles).toEqual([APA]);

        const lateMissingStyles: string[] = [];
        subscribe(
          cache.runtime,
          missingStyleChanges(cache.changes),
          (styleId) => lateMissingStyles.push(styleId),
        );
        expect(lateMissingStyles).toEqual([APA]);

        const states = yield* Queue.unbounded<{
          locale: string | null;
          missingStyle: string | null;
        }>();
        subscribe(cache.runtime, cache.changes, (state) =>
          Queue.offerUnsafe(states, {
            locale: state.vaultPresentation.locale,
            missingStyle: state.missingStyle,
          }),
        );
        harness.bridge.runSync(
          harness.settings.update({ "citation.locale": "fr-FR" }),
        );
        const delivered: (string | null)[] = [];
        for (;;) {
          const state = yield* Queue.take(states);
          delivered.push(state.missingStyle);
          if (state.locale === "fr-FR") break;
        }
        expect(delivered.every((style) => style === APA)).toBe(true);
      }),
  );

  it.effect("drops every render when the vault Citation Locale changes", () =>
    Effect.gen(function* () {
      const harness = yield* harnessOf();
      const { cache, engine, settings, invalidations } = harness;
      const items = [item("alpha")];

      yield* Effect.promise(() =>
        cache.bridge.runPromise(cache.read({ items })),
      );
      yield* Effect.promise(() =>
        cache.bridge.runPromise(
          cache.read({ citations: ["[@alpha]"].map(citationGroup), items }),
        ),
      );
      harness.bridge.runSync(settings.update({ "citation.locale": "de-DE" }));
      yield* Effect.promise(() =>
        cache.bridge.runPromise(cache.read({ items })),
      );
      yield* Effect.promise(() =>
        cache.bridge.runPromise(
          cache.read({ citations: ["[@alpha]"].map(citationGroup), items }),
        ),
      );
      harness.bridge.runSync(settings.update({ "citation.locale": "de-DE" }));

      expect(invalidations).toHaveLength(1);
      expect(engine.requests).toHaveLength(2);
      expect(engine.citationRequests).toHaveLength(2);
      expect(engine.requests[1]?.locale).toBe("de-DE");
      expect(engine.citationRequests[1]?.locale).toBe("de-DE");
    }),
  );

  it.effect(
    "renders the embedded default style for a request that names Default",
    () =>
      Effect.gen(function* () {
        const installed = yield* Effect.acquireDisposable(
          Effect.promise(() => installStyle(APA)),
        );
        const harness = yield* harnessOf(
          { "citation.references-style": APA },
          installed.dataDir,
        );
        const { cache, engine } = harness;

        yield* Effect.promise(() =>
          cache.bridge.runPromise(
            cache.read(
              { items: [item("alpha")] },
              { presentation: { styleId: null } },
            ),
          ),
        );

        expect(engine.requests[0]).toMatchObject({
          style: { kind: "default" },
        });
      }),
  );

  it.effect("renders again when a dependent style names another parent", () =>
    Effect.gen(function* () {
      const installed = yield* Effect.acquireDisposable(
        Effect.promise(() => installDependent(APA)),
      );
      const harness = yield* harnessOf(
        { "citation.references-style": DEPENDENT },
        installed.dataDir,
      );
      const { cache, engine } = harness;
      const items = [item("alpha")];

      yield* Effect.promise(() =>
        cache.bridge.runPromise(cache.read({ items })),
      );
      yield* Effect.promise(() => installed.pointAt(IEEE));
      yield* Effect.promise(() =>
        cache.bridge.runPromise(cache.read({ items })),
      );

      expect(engine.requests).toMatchObject([
        { style: { xml: stringContaining(`<id>${APA}</id>`) } },
        { style: { xml: stringContaining(`<id>${IEEE}</id>`) } },
      ]);
    }),
  );

  it.effect("renders again when the selected style's own content changes", () =>
    Effect.gen(function* () {
      const installed = yield* Effect.acquireDisposable(
        Effect.promise(() => installStyle(APA)),
      );
      const harness = yield* harnessOf(
        { "citation.references-style": APA },
        installed.dataDir,
      );
      const { cache, engine } = harness;
      const items = [item("alpha")];

      yield* Effect.promise(() =>
        cache.bridge.runPromise(cache.read({ items })),
      );
      yield* Effect.promise(() =>
        installed.edit(0, independentXml(APA, "Edited in Zotero")),
      );
      yield* Effect.promise(() =>
        cache.bridge.runPromise(cache.read({ items })),
      );

      expect(engine.requests).toMatchObject([
        { style: { xml: stringContaining("<title>Selected</title>") } },
        { style: { xml: stringContaining("<title>Edited in Zotero</title>") } },
      ]);
    }),
  );

  it.effect("holds one render per Citation Presentation", () =>
    Effect.gen(function* () {
      const installed = yield* Effect.acquireDisposable(
        Effect.promise(() => installStyle(APA)),
      );
      const harness = yield* harnessOf(
        { "citation.references-style": APA },
        installed.dataDir,
      );
      const { cache, engine } = harness;
      const items = [item("alpha")];

      yield* Effect.promise(() =>
        cache.bridge.runPromise(cache.read({ items })),
      );
      yield* Effect.promise(() =>
        cache.bridge.runPromise(
          cache.read({ items }, { presentation: { locale: "de-DE" } }),
        ),
      );
      yield* Effect.promise(() =>
        cache.bridge.runPromise(
          cache.read({ items }, { presentation: { locale: "de-DE" } }),
        ),
      );

      expect(engine.requests).toMatchObject([
        { style: { xml: notStringMatching("default-locale") } },
        { style: { xml: stringContaining('default-locale="de-DE"') } },
      ]);
    }),
  );

  it.effect("blames the vault for its own selection alone", () =>
    Effect.gen(function* () {
      const installed = yield* Effect.acquireDisposable(
        Effect.promise(() => installStyle(APA)),
      );
      const harness = yield* harnessOf(
        { "citation.references-style": APA },
        installed.dataDir,
      );
      const { cache, missingStyles } = harness;

      yield* Effect.promise(() =>
        expect(
          cache.bridge.runPromise(
            cache.read(
              { items: [item("alpha")] },
              { presentation: { styleId: IEEE } },
            ),
          ),
        ).resolves.toBeNull(),
      );

      expect(missingStyles).toEqual([]);
    }),
  );
});

describe("BibliographyRenderCache citations", () => {
  const items = [item("alpha")];

  it.effect("hands two consumers of the same document one render", () =>
    Effect.gen(function* () {
      const harness = yield* harnessOf();
      const { cache, engine } = harness;

      const [first, second] = yield* Effect.promise(() =>
        Promise.all([
          cache.bridge.runPromise(
            cache.read({
              citations: ["[@alpha]", "@alpha"].map(citationGroup),
              items,
            }),
          ),
          cache.bridge.runPromise(
            cache.read({
              citations: ["[@alpha]", "@alpha"].map(citationGroup),
              items,
            }),
          ),
        ]),
      );

      expect(engine.citationRequests).toHaveLength(1);
      expect(second).toBe(first);
      expect(first?.citations.map((citation) => citation.content)).toEqual([
        inlines("cite for NormalCitation"),
        inlines("cite for AuthorInText"),
      ]);
    }),
  );

  it.effect("renders again for other citations of the same cited set", () =>
    Effect.gen(function* () {
      const harness = yield* harnessOf();
      const { cache, engine } = harness;

      yield* Effect.promise(() =>
        cache.bridge.runPromise(
          cache.read({ citations: ["[@alpha]"].map(citationGroup), items }),
        ),
      );
      yield* Effect.promise(() =>
        cache.bridge.runPromise(
          cache.read({ citations: ["@alpha"].map(citationGroup), items }),
        ),
      );

      expect(engine.citationRequests).toHaveLength(2);
    }),
  );

  it.effect("drops citation renders with the bibliography renders", () =>
    Effect.gen(function* () {
      const harness = yield* harnessOf();
      const { cache, engine, settings } = harness;

      yield* Effect.promise(() =>
        cache.bridge.runPromise(
          cache.read({ citations: ["[@alpha]"].map(citationGroup), items }),
        ),
      );
      harness.bridge.runSync(
        updateDefaultLiteratureNoteProfileBindings(settings, {
          "citation.references-style": IEEE,
        }),
      );
      const changed = yield* Effect.promise(() =>
        cache.bridge.runPromise(
          cache.read({ citations: ["[@alpha]"].map(citationGroup), items }),
        ),
      );

      expect(changed).toBeNull();
      expect(engine.citationRequests).toHaveLength(1);
    }),
  );

  it.effect("formats nothing for a document that cites nothing", () =>
    Effect.gen(function* () {
      const harness = yield* harnessOf();
      const { cache, engine } = harness;

      const result = yield* Effect.promise(() =>
        cache.bridge.runPromise(cache.read({ citations: [], items: [] })),
      );
      expect(result?.citations).toEqual([]);
      expect(engine.citationRequests).toHaveLength(0);
    }),
  );

  it.effect("clears a failed read on invalidation", () =>
    Effect.gen(function* () {
      const harness = yield* harnessOf();
      const { cache, engine, db } = harness;

      engine.fails = true;
      yield* Effect.promise(() =>
        expect(
          cache.bridge.runPromise(
            cache.read({ citations: ["[@alpha]"].map(citationGroup), items }),
          ),
        ).rejects.toThrow("no"),
      );
      engine.fails = false;
      db.notifyChanged();
      const result = yield* Effect.promise(() =>
        cache.bridge.runPromise(
          cache.read({ citations: ["[@alpha]"].map(citationGroup), items }),
        ),
      );
      expect(result?.citations).toHaveLength(1);

      expect(engine.citationRequests).toHaveLength(2);
    }),
  );
});

const harnessOf = Effect.fnUntraced(function* (
  overrides: SettingsOverrides = {},
  dataDir?: string,
  profile?: BibliographyRenderFixtureOptions["profile"],
) {
  const context = yield* Effect.context<never>();
  const invalidated = yield* Queue.unbounded<void>();
  return yield* Effect.acquireDisposable(
    Effect.promise(() =>
      openHarness(overrides, dataDir, { profile, context, invalidated }),
    ),
  );
});

function citationGroup(text: string) {
  return scanNote(text).citations[0]!.pandoc;
}
