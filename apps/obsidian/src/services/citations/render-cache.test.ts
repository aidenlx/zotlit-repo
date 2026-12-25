import type { SettingsOverrides } from "#obsidian/settings/__fixtures__.ts";
import type { SettingsFixture } from "#obsidian/settings/__fixtures__.ts";
// @vitest-environment happy-dom
import * as NodeFileSystem from "@effect/platform-node/NodeFileSystem";

import "@zotlit/citations/__fixtures__/dom-parser.ts";
import { it } from "@effect/vitest";
import { Context, Effect, Exit, Fiber, Layer, Queue, Stream } from "effect";
import { TestClock } from "effect/testing";
import { mkdir, mkdtemp, rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect } from "vitest";

import { bibliographyRenderFixture } from "@zotlit/citations/__fixtures__/pandoc/render-cache.ts";
import type { BibliographyRenderFixtureOptions } from "@zotlit/citations/__fixtures__/pandoc/render-cache.ts";
import type { Inlines } from "@zotlit/citations/core/pandoc/ast.ts";
import { layerBibliographyRender } from "@zotlit/citations/desktop/pandoc/render-cache-layer.ts";
import type {
  BibliographyEntry,
  BibliographyRequest,
  CitationEngine,
  CitationRequest,
  PrepareRequest,
  PreparedDocument,
  RenderedCitation,
  RenderRequest,
} from "@zotlit/citations/obsidian/pandoc/engine.ts";
import {
  BibliographyRender,
  renderInvalidated,
  missingStyleChanges,
} from "@zotlit/citations/obsidian/pandoc/render-cache.ts";
import type { CitationRenderOutcome } from "@zotlit/citations/obsidian/pandoc/render-cache.ts";
import { PandocEngine } from "@zotlit/citations/obsidian/pandoc/service.ts";
import type { CslItemData } from "@zotlit/db";
import { profileRuntimeOf } from "@zotlit/notes/__fixtures__/profile.ts";
import { createTemplateHost } from "@zotlit/notes/__fixtures__/template.ts";
import {
  defaultProfileStyle,
  layerProfileStyles,
} from "@zotlit/notes/obsidian/profile/profile-styles.ts";
import { updateDefaultLiteratureNoteProfileBindings } from "@zotlit/notes/obsidian/profile/settings.ts";
import {
  noticeContentOf,
  testNotifier,
} from "@zotlit/obsidian-kit/__fixtures__/notifier.ts";
import { testPluginHost } from "@zotlit/obsidian-kit/__fixtures__/plugin-host.ts";
import { testEvent } from "@zotlit/plugin-kernel/__fixtures__/event-stream.ts";
import { stubService } from "@zotlit/plugin-kernel/__fixtures__/service-stub.ts";
import { subscribe } from "@zotlit/plugin-kernel/effect-stream.ts";
import { PACKS } from "@zotlit/plugin-services/core/managed-binary/resource-pack.ts";
import type { Held } from "@zotlit/plugin-services/core/query-client/service.ts";
import { layerQueryClients } from "@zotlit/plugin-services/core/query-client/service.ts";
import { ZoteroPref } from "@zotlit/plugin-services/core/zotero-pref/service.ts";
import { zoteroPrefFixture } from "@zotlit/plugin-services/desktop/zotero-pref/__fixtures__.ts";
import type { PackBinaryApi } from "@zotlit/plugin-services/obsidian/managed-binary/pack-binary.ts";
import { ManagedBinaryError } from "@zotlit/plugin-services/obsidian/managed-binary/pack-binary.ts";
import { packStatusSentence } from "@zotlit/plugin-services/obsidian/managed-binary/pack-row.ts";
import type { PackBinaryStatus } from "@zotlit/resource-pack/status.ts";
import { anyOf, objectContaining } from "@zotlit/shared/__fixtures__/matchers";
import { ZoteroReads } from "@zotlit/zotero-reads/client/service.ts";

import { buildSeededSettings } from "#obsidian/settings/__fixtures__.ts";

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
          Layer.provide(layerProfileStyles),
          Layer.provide(Layer.succeedContext(dependencies)),
          Layer.provide(Layer.succeed(ZoteroPref, pref)),
          Layer.provide(layerQueryClients),
          Layer.provide(testNotifier().layer),
          Layer.provide(testPluginHost({ manifest: { id: "zotlit" } }).layer),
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
              PandocEngine,
              stubService<PandocEngine["Service"]>("PandocEngine", {
                current: Effect.succeed({ kind: "pack-absent" }),
                changes: Stream.never,
              }),
            ),
          ),
        ),
      );
      const cache = Context.get(context, BibliographyRender);
      const invalidated = yield* Queue.unbounded<string>();
      yield* Stream.runForEach(cache.events, (event) =>
        Queue.offer(invalidated, event._tag),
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
      expect(items).toEqual(["invalidated", "invalidated"]);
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
        () => changes.push(profile.bridge.runSync(profile.state)),
      );
      const items = [item("alpha")];
      const before = yield* Effect.promise(() =>
        harness.cache.bridge.runPromise(harness.cache.readBibliography(items)),
      );
      const published = profile.bridge.runSync(profile.state);
      if (operation === "share") yield* profileService.prepareShare("default");
      else
        yield* profileService.prepareImport(
          (yield* profile.getBuiltInSource).replace(
            "id: default",
            "id: Bk3Qn7XvT2Lp",
          ),
        );
      expect(profile.bridge.runSync(profile.state)).toBe(published);
      expect(changes).toEqual([]);
      expect(harness.invalidations).toEqual([]);
      const bibliography = yield* Effect.promise(() =>
        harness.cache.bridge.runPromise(harness.cache.readBibliography(items)),
      );
      expect(bibliography).toBe(before);
      expect(harness.engine.requests).toHaveLength(1);
    }),
);

it.effect("a late native subscriber sees the unavailable selected style", () =>
  Effect.gen(function* () {
    const h = yield* harnessOf({ "citation.references-style": APA });
    yield* Effect.promise(() =>
      h.cache.bridge.runPromise(h.cache.render([item("alpha")])),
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

it.effect(
  "shows no notice until a render finds no engine, then names the Pandoc pack once",
  () =>
    Effect.gen(function* () {
      const h = yield* harnessOf();
      h.pandocEngine.setStatus({ kind: "pack-absent" });
      expect(h.cache.notices).toEqual([]);

      yield* Effect.promise(() =>
        h.cache.bridge.runPromise(h.cache.render([item("alpha")])),
      );
      yield* Effect.promise(() =>
        h.cache.bridge.runPromise(
          h.cache.renderCitations(["[@alpha]"], [item("alpha")]),
        ),
      );

      expect(h.cache.notices).toHaveLength(1);
      expect([
        h.cache.storage.loadLocalStorage(PACKS.pandoc.noticeKey),
        h.cache.storage.loadLocalStorage(PACKS.core.noticeKey),
      ]).toEqual([["pack-absent"], null]);
    }),
);

it.effect(
  "names the plugin to update when the first read of the pack gives a render no engine",
  () =>
    Effect.gen(function* () {
      const h = yield* harnessOf();
      h.pandocEngine.setStatus(null);
      h.pandocEngine.refuseFirstRead({ kind: "pack-outdated" });

      yield* Effect.promise(() =>
        h.cache.bridge.runPromise(h.cache.render([item("alpha")])),
      );

      expect(h.cache.notices).toHaveLength(1);
    }),
);

it.effect(
  "names the plugin by the status the refused borrow carries, where the pack changes after that read",
  () =>
    Effect.gen(function* () {
      const h = yield* harnessOf();
      h.pandocEngine.setStatus(null);
      h.pandocEngine.refuseFirstRead(
        { kind: "pack-outdated" },
        { kind: "pack-damaged" },
      );

      yield* Effect.promise(() =>
        h.cache.bridge.runPromise(h.cache.render([item("alpha")])),
      );

      expect(
        h.cache.notices.map(
          ({ messages }) => noticeContentOf(messages[0]).lines,
        ),
      ).toEqual([[packStatusSentence("pandoc", { kind: "pack-outdated" })]]);
    }),
);

it.effect("released reads retain the engine-absent outcome", () =>
  Effect.gen(function* () {
    const h = yield* harnessOf();
    h.pandocEngine.setStatus({ kind: "pack-absent" });
    yield* Effect.promise(() => h.cache.runtime.dispose());
    yield* Effect.promise(() =>
      expect(
        h.cache.bridge.runPromise(h.cache.render([item("alpha")])),
      ).resolves.toEqual({
        kind: "unavailable",
        reason: "engine-absent",
      }),
    );
    yield* Effect.promise(() =>
      expect(
        h.cache.bridge.runPromise(h.cache.readBibliography([item("alpha")])),
      ).resolves.toBeNull(),
    );
  }),
);

it.effect("a read that waits after unload ends at once", () =>
  Effect.gen(function* () {
    const h = yield* harnessOf({ "citation.references-style": APA });
    yield* Effect.promise(() => h.cache.runtime.dispose());
    const render = yield* Effect.promise(() =>
      h.cache.bridge.runPromiseExit(h.cache.render([item("alpha")])),
    );
    const read = yield* Effect.promise(() =>
      h.cache.bridge.runPromiseExit(h.cache.readBibliography([item("alpha")])),
    );
    expect(Exit.hasInterrupts(render)).toBe(true);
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
        h.cache.bridge.runPromise(h.cache.readBibliography([item("alpha")])),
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
        expect(h.cache.bridge.runPromise(h.cache.render([]))).resolves.toEqual({
          kind: "unavailable",
          reason: "failed",
        }),
      );
      yield* Effect.promise(() =>
        expect(
          h.cache.bridge.runPromise(h.cache.readCitations([], [])),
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
        harness.cache.bridge.runPromise(harness.cache.readBibliography(items)),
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
        harness.cache.bridge.runPromise(harness.cache.readBibliography(items)),
      );
      expect(harness.engine.requests).toHaveLength(2);
    }),
);

it.effect(
  "releases a pending bibliography render when the runtime closes",
  () =>
    Effect.gen(function* () {
      const harness = yield* harnessOf();
      yield* Effect.promise(async () => {
        const gate = Promise.withResolvers<void>();
        const started = Promise.withResolvers<void>();
        harness.engine.gate = gate;
        harness.engine.stamp = () => {
          started.resolve();
          return "";
        };
        const rendering = harness.cache.bridge.runPromiseExit(
          harness.cache.render([item("alpha")]),
        );
        await started.promise;
        await harness[Symbol.asyncDispose]();
        try {
          expect(Exit.hasInterrupts(await rendering)).toBe(true);
        } finally {
          gate.resolve();
        }
      });
    }),
);

function item(id: string): CslItemData {
  return { id, type: "article-journal" };
}

class EngineStub implements CitationEngine {
  readonly requests: BibliographyRequest[] = [];
  readonly citationRequests: CitationRequest[] = [];
  fails = false;
  gate: PromiseWithResolvers<void> | null = null;
  stamp: () => string = () => "";

  renderBibliography(
    request: BibliographyRequest,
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

  renderCitations(
    request: CitationRequest,
  ): Promise<readonly RenderedCitation[]> {
    this.citationRequests.push(request);
    if (this.fails) return Promise.reject(new Error("no"));
    return Promise.resolve(
      request.citations.map((source) => ({
        content: inlines(`cite for ${source}`),
        citations: [],
      })),
    );
  }

  prepareDocument(_request: PrepareRequest): Promise<PreparedDocument> {
    throw new Error("not used");
  }

  renderPrepared(_request: RenderRequest): Promise<Uint8Array> {
    throw new Error("not used");
  }

  [Symbol.asyncDispose](): Promise<void> {
    return Promise.resolve();
  }
}

function inlines(text: string): Inlines {
  return [{ t: "Str", c: text }];
}

function citationValue(outcome: CitationRenderOutcome) {
  return outcome.kind === "held" ? outcome.record.value : null;
}

class PandocEngineStub {
  readonly engine = new EngineStub();
  #status: PackBinaryStatus | null = { kind: "ready", version: "3.10" };
  readonly #events = testEvent<void>();
  readonly binary = stubService<PackBinaryApi<CitationEngine>>("PandocEngine", {
    current: Effect.sync(() => this.#status),
    getEngine: Effect.suspend(() => {
      const refusal = this.#refusal;
      if (!refusal) return Effect.promise(() => Promise.resolve(this.engine));
      this.setStatus(this.#afterRefusal ?? refusal);
      return Effect.fail(
        ManagedBinaryError.make({
          message: `No engine: ${refusal.kind}`,
          status: refusal,
        }),
      );
    }),
    changes: Stream.suspend(() =>
      this.#events.stream.pipe(
        Stream.map(() => this.#status),
        Stream.prepend([this.#status]),
        Stream.filter((status) => status !== null),
      ),
    ),
  });
  readonly runSync = Effect.runSync;
  readonly runPromise = Effect.runPromise;

  #refusal: ManagedBinaryError["status"] | null = null;
  #afterRefusal: PackBinaryStatus | null = null;

  refuseFirstRead(
    refusal: ManagedBinaryError["status"],
    after: PackBinaryStatus | null = null,
  ): void {
    this.#refusal = refusal;
    this.#afterRefusal = after;
  }

  setStatus(status: PackBinaryStatus | null): void {
    this.#status = status;
    this.#events.emit();
  }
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
  pandocEngine: PandocEngineStub;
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
  const pandocEngine = new PandocEngineStub();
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
          changes:
            profile?.changes ??
            profileChanged.stream.pipe(
              Stream.map(() => ({
                loaded: true,
                profiles: [],
                diagnostics: [],
                defaultDocumentPath: "",
                templateStatus: {
                  state: "loaded" as const,
                  compileErrors: new Map(),
                },
              })),
            ),
        },
        db,
        pandocEngine,
        zoteroPref,
        settings,
      },
      context,
    ),
  );

  const invalidations: number[] = [];
  subscribe(cache.runtime, renderInvalidated(cache), () => {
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
    engine: pandocEngine.engine,
    pandocEngine,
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
            cache.bridge.runPromise(cache.render(items)),
            cache.bridge.runPromise(
              cache.render([item("alpha"), item("zebra")]),
            ),
          ]),
        );
        const third = yield* Effect.promise(() =>
          cache.bridge.runPromise(cache.render([item("alpha"), item("zebra")])),
        );

        expect(engine.requests).toHaveLength(1);
        expect(first).toMatchObject({
          kind: "held",
          record: {
            value: {
              entries: [{ id: "alpha" }, { id: "zebra" }],
              hasEntryMarkers: true,
            },
            status: "fresh",
          },
        });
        expect([first.kind, second.kind, third.kind]).toEqual([
          "held",
          "held",
          "held",
        ]);
        if (
          first.kind !== "held" ||
          second.kind !== "held" ||
          third.kind !== "held"
        )
          return;
        expect(first.record.value).toBe(second.record.value);
        expect(first.record.value).toBe(third.record.value);
      }),
  );

  it.effect("renders again for a different cited set, order included", () =>
    Effect.gen(function* () {
      const harness = yield* harnessOf();
      const { cache, engine } = harness;

      yield* Effect.promise(() =>
        cache.bridge.runPromise(cache.render([item("alpha"), item("zebra")])),
      );
      yield* Effect.promise(() =>
        cache.bridge.runPromise(cache.render([item("zebra"), item("alpha")])),
      );
      yield* Effect.promise(() =>
        cache.bridge.runPromise(cache.render([item("alpha")])),
      );

      expect(engine.requests).toHaveLength(3);
    }),
  );

  it.effect("drops every render when the Zotero database changes", () =>
    Effect.gen(function* () {
      const harness = yield* harnessOf();
      const { cache, engine, db, invalidations } = harness;
      const items = [item("alpha")];

      yield* Effect.promise(() => cache.bridge.runPromise(cache.render(items)));
      db.notifyChanged();
      yield* Effect.promise(() => cache.bridge.runPromise(cache.render(items)));

      expect(invalidations).toHaveLength(1);
      expect(engine.requests).toHaveLength(2);
    }),
  );

  it.effect("drops every render when the Zotero data directory moves", () =>
    Effect.gen(function* () {
      const harness = yield* harnessOf();
      const { cache, engine, zoteroPref, invalidations } = harness;
      const items = [item("alpha")];

      yield* Effect.promise(() => cache.bridge.runPromise(cache.render(items)));
      zoteroPref.resolvedChanged();
      yield* Effect.promise(() => cache.bridge.runPromise(cache.render(items)));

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
          cache.bridge.runPromise(cache.render(items)),
        );
        harness.bridge.runSync(
          updateDefaultLiteratureNoteProfileBindings(settings, {
            "citation.references-style": IEEE,
          }),
        );
        const changed = yield* Effect.promise(() =>
          cache.bridge.runPromise(cache.render(items)),
        );
        harness.bridge.runSync(
          updateDefaultLiteratureNoteProfileBindings(settings, {
            "citation.references-style": IEEE,
          }),
        );

        expect(invalidations).toHaveLength(1);
        expect(changed).toEqual({
          kind: "unavailable",
          reason: "style-missing",
        });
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
          cache.bridge.runPromise(cache.render([item("alpha")])),
        );
        harness.profileEvents.emit("changed");

        expect(invalidations).toHaveLength(1);
      }),
  );

  it.effect("drops every render when the engine goes and when it comes", () =>
    Effect.gen(function* () {
      const harness = yield* harnessOf();
      const { cache, engine, pandocEngine, invalidations } = harness;
      const items = [item("alpha")];

      yield* Effect.promise(() => cache.bridge.runPromise(cache.render(items)));
      pandocEngine.setStatus({ kind: "pack-damaged" });
      yield* Effect.promise(() => cache.bridge.runPromise(cache.render(items)));
      expect(invalidations).toHaveLength(1);
      expect(engine.requests).toHaveLength(1);

      pandocEngine.setStatus({ kind: "ready", version: "3.11" });
      yield* Effect.promise(() => cache.bridge.runPromise(cache.render(items)));
      expect(invalidations).toHaveLength(2);
      expect(engine.requests).toHaveLength(2);
    }),
  );

  it.effect("formats nothing while no engine is installed", () =>
    Effect.gen(function* () {
      const harness = yield* harnessOf({
        "citation.references-style": APA,
      });
      const { cache, engine, pandocEngine, missingStyles } = harness;
      pandocEngine.setStatus({ kind: "pack-absent" });

      yield* Effect.promise(() =>
        expect(
          cache.bridge.runPromise(cache.render([item("alpha")])),
        ).resolves.toEqual({
          kind: "unavailable",
          reason: "engine-absent",
        }),
      );
      expect(engine.requests).toHaveLength(0);
      expect(missingStyles).toEqual([]);
    }),
  );

  it.effect("formats nothing for a document that cites nothing", () =>
    Effect.gen(function* () {
      const harness = yield* harnessOf();
      const { cache, engine } = harness;

      yield* Effect.promise(() =>
        expect(cache.bridge.runPromise(cache.render([]))).resolves.toEqual({
          kind: "held",
          key: anyOf(String),
          record: {
            value: { entries: [], hasEntryMarkers: false },
            status: "fresh",
            settled: anyOf(Promise),
          },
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
            cache.bridge.runPromise(cache.render([], { styleId: IEEE })),
          ).resolves.toEqual({
            kind: "unavailable",
            reason: "style-missing",
          }),
        );
        expect(missingStyles).toEqual([]);
      }),
  );

  it.effect("serves a refused render until an invalidation rearms it", () =>
    Effect.gen(function* () {
      const harness = yield* harnessOf();
      const { cache, engine, db } = harness;
      const items = [item("alpha")];

      engine.fails = true;
      yield* Effect.promise(() =>
        expect(cache.bridge.runPromise(cache.render(items))).resolves.toEqual({
          kind: "unavailable",
          reason: "failed",
        }),
      );
      engine.fails = false;
      yield* Effect.promise(() =>
        expect(cache.bridge.runPromise(cache.render(items))).resolves.toEqual({
          kind: "unavailable",
          reason: "failed",
        }),
      );
      expect(engine.requests).toHaveLength(1);

      db.notifyChanged();
      yield* Effect.promise(() =>
        expect(
          cache.bridge.runPromise(cache.render(items)),
        ).resolves.toMatchObject({
          kind: "held",
        }),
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
        h.engine.renderCitations = async ({ items }) => [
          { citations: [], content: await content(items) },
        ];
        const read = (title: string) => {
          const items = [{ ...item("alpha"), title }];
          return kind === "bibliography"
            ? h.cache.bridge
                .runPromise(h.cache.readBibliography(items))
                .then((value) => value?.entries)
            : h.cache.bridge.runPromise(
                h.cache.readCitations(["[@alpha]"], items),
              );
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
                h.cache.readBibliography([item("alpha")]),
              )
            : h.cache.bridge.runPromise(
                h.cache.readCitations(["[@alpha]"], [item("alpha")]),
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

  it.effect("hands the settled render to the surfaces that hold it", () =>
    Effect.gen(function* () {
      const harness = yield* harnessOf();
      const { cache } = harness;
      const settlements: [string, Held<unknown> | null][] = [];
      const delivered = yield* Queue.unbounded<void>();
      subscribe(
        cache.runtime,
        cache.events.pipe(
          Stream.filter(
            (event): event is Extract<typeof event, { _tag: "settled" }> =>
              event._tag === "settled",
          ),
          Stream.map((event) => [event.key, event.held] as const),
        ),
        (args) =>
          ((key, held) => {
            settlements.push([key, held]);
            Queue.offerUnsafe(delivered, undefined);
          })(...args),
      );

      yield* Effect.promise(() =>
        cache.bridge.runPromise(cache.render([item("alpha")])),
      );
      yield* Queue.take(delivered);

      expect(settlements).toEqual([
        [
          anyOf(String),
          objectContaining({
            value: {
              entries: [
                {
                  id: "alpha",
                  marker: inlines("1"),
                  content: inlines("entry for alpha"),
                },
              ],
              hasEntryMarkers: true,
            },
            status: "fresh",
          }),
        ],
      ]);
    }),
  );

  it.effect("keeps a failed replacement available to display reads", () =>
    Effect.gen(function* () {
      const harness = yield* harnessOf();
      const { cache, engine, db } = harness;
      const items = [item("alpha")];
      yield* Effect.promise(() =>
        expect(
          cache.bridge.runPromise(cache.render(items)),
        ).resolves.toMatchObject({
          kind: "held",
        }),
      );

      engine.fails = true;
      db.notifyChanged();

      const replacing = yield* Effect.promise(() =>
        cache.bridge.runPromise(cache.render(items)),
      );
      expect(replacing.kind).toBe("held");
      if (replacing.kind !== "held") return;
      yield* Effect.promise(() => replacing.record.settled);
      yield* Effect.promise(() =>
        expect(
          cache.bridge.runPromise(cache.render(items)),
        ).resolves.toMatchObject({
          kind: "held",
          record: {
            status: "failed",
            value: { entries: [{ content: inlines("entry for alpha") }] },
          },
        }),
      );
      expect(engine.requests).toHaveLength(2);
    }),
  );

  it.effect("discards a render an invalidation landed on", () =>
    Effect.gen(function* () {
      const harness = yield* harnessOf();
      const { cache, engine, db } = harness;
      const items = [item("alpha")];
      engine.stamp = () => ` #${engine.requests.length}`;
      yield* Effect.promise(() => cache.bridge.runPromise(cache.render(items)));

      const gate = Promise.withResolvers<void>();
      engine.gate = gate;
      db.notifyChanged();
      yield* Effect.promise(() => cache.bridge.runPromise(cache.render(items)));
      db.notifyChanged();
      gate.resolve();

      yield* Effect.promise(() =>
        cache.bridge.runPromise(cache.readBibliography(items)),
      );
      yield* Effect.promise(() =>
        expect(
          cache.bridge.runPromise(cache.render(items)),
        ).resolves.toMatchObject({
          kind: "held",
          record: {
            value: { entries: [{ content: inlines("entry for alpha #3") }] },
            status: "fresh",
          },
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
            cache.bridge.runPromise(cache.render([item("alpha")])),
          ).resolves.toEqual({
            kind: "unavailable",
            reason: "style-missing",
          }),
        );
        yield* Effect.promise(() =>
          expect(
            cache.bridge.runPromise(
              cache.renderCitations(["[@alpha]"], [item("alpha")]),
            ),
          ).resolves.toEqual({ kind: "unavailable", reason: "style-missing" }),
        );
        yield* Effect.promise(() =>
          cache.bridge.runPromise(cache.render([item("alpha")])),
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

      yield* Effect.promise(() => cache.bridge.runPromise(cache.render(items)));
      yield* Effect.promise(() =>
        cache.bridge.runPromise(cache.renderCitations(["[@alpha]"], items)),
      );
      harness.bridge.runSync(settings.update({ "citation.locale": "de-DE" }));
      yield* Effect.promise(() => cache.bridge.runPromise(cache.render(items)));
      yield* Effect.promise(() =>
        cache.bridge.runPromise(cache.renderCitations(["[@alpha]"], items)),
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
            cache.render([item("alpha")], { styleId: null }),
          ),
        );

        expect(engine.requests[0]?.styleXml).toBeUndefined();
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

      yield* Effect.promise(() => cache.bridge.runPromise(cache.render(items)));
      yield* Effect.promise(() => installed.pointAt(IEEE));
      yield* Effect.promise(() => cache.bridge.runPromise(cache.render(items)));

      expect(engine.requests).toHaveLength(2);
      expect(engine.requests[0]?.styleXml).toContain(`<id>${APA}</id>`);
      expect(engine.requests[1]?.styleXml).toContain(`<id>${IEEE}</id>`);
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

      yield* Effect.promise(() => cache.bridge.runPromise(cache.render(items)));
      yield* Effect.promise(() =>
        installed.edit(0, independentXml(APA, "Edited in Zotero")),
      );
      yield* Effect.promise(() => cache.bridge.runPromise(cache.render(items)));

      expect(engine.requests).toHaveLength(2);
      expect(engine.requests[1]?.styleXml).toContain(
        "<title>Edited in Zotero</title>",
      );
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

      yield* Effect.promise(() => cache.bridge.runPromise(cache.render(items)));
      yield* Effect.promise(() =>
        cache.bridge.runPromise(cache.render(items, { locale: "de-DE" })),
      );
      yield* Effect.promise(() =>
        cache.bridge.runPromise(cache.render(items, { locale: "de-DE" })),
      );

      expect(engine.requests).toHaveLength(2);
      expect(engine.requests[0]?.styleXml).not.toContain("default-locale");
      expect(engine.requests[1]?.styleXml).toContain('default-locale="de-DE"');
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
            cache.render([item("alpha")], { styleId: IEEE }),
          ),
        ).resolves.toEqual({ kind: "unavailable", reason: "style-missing" }),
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
            cache.renderCitations(["[@alpha]", "@alpha"], items),
          ),
          cache.bridge.runPromise(
            cache.renderCitations(["[@alpha]", "@alpha"], items),
          ),
        ]),
      );

      expect(engine.citationRequests).toHaveLength(1);
      expect(first.kind).toBe("held");
      expect(second.kind).toBe("held");
      if (first.kind !== "held" || second.kind !== "held") return;
      expect(first.record.value).toBe(second.record.value);
      expect(first.record.value.map((citation) => citation.content)).toEqual([
        inlines("cite for [@alpha]"),
        inlines("cite for @alpha"),
      ]);
    }),
  );

  it.effect("renders again for other citations of the same cited set", () =>
    Effect.gen(function* () {
      const harness = yield* harnessOf();
      const { cache, engine } = harness;

      yield* Effect.promise(() =>
        cache.bridge.runPromise(cache.renderCitations(["[@alpha]"], items)),
      );
      yield* Effect.promise(() =>
        cache.bridge.runPromise(cache.renderCitations(["@alpha"], items)),
      );

      expect(engine.citationRequests).toHaveLength(2);
    }),
  );

  it.effect("drops citation renders with the bibliography renders", () =>
    Effect.gen(function* () {
      const harness = yield* harnessOf();
      const { cache, engine, settings } = harness;

      yield* Effect.promise(() =>
        cache.bridge.runPromise(cache.renderCitations(["[@alpha]"], items)),
      );
      harness.bridge.runSync(
        updateDefaultLiteratureNoteProfileBindings(settings, {
          "citation.references-style": IEEE,
        }),
      );
      const changed = yield* Effect.promise(() =>
        cache.bridge.runPromise(cache.renderCitations(["[@alpha]"], items)),
      );

      expect(changed).toEqual({
        kind: "unavailable",
        reason: "style-missing",
      });
      expect(engine.citationRequests).toHaveLength(1);
    }),
  );

  it.effect("formats nothing while no engine is installed", () =>
    Effect.gen(function* () {
      const harness = yield* harnessOf();
      const { cache, engine, pandocEngine } = harness;
      pandocEngine.setStatus({ kind: "pack-absent" });

      yield* Effect.promise(() =>
        expect(
          cache.bridge.runPromise(cache.renderCitations(["[@alpha]"], items)),
        ).resolves.toEqual({
          kind: "unavailable",
          reason: "engine-absent",
        }),
      );
      expect(engine.citationRequests).toHaveLength(0);
    }),
  );

  it.effect("formats nothing for a document that cites nothing", () =>
    Effect.gen(function* () {
      const harness = yield* harnessOf();
      const { cache, engine } = harness;

      const renderCitationsResult = yield* Effect.promise(() =>
        cache.bridge.runPromise(cache.renderCitations([], [])),
      );
      expect(citationValue(renderCitationsResult)).toEqual([]);
      expect(engine.citationRequests).toHaveLength(0);
    }),
  );

  it.effect("serves a refused render until an invalidation rearms it", () =>
    Effect.gen(function* () {
      const harness = yield* harnessOf();
      const { cache, engine, db } = harness;

      engine.fails = true;
      yield* Effect.promise(() =>
        expect(
          cache.bridge.runPromise(cache.renderCitations(["[@alpha]"], items)),
        ).resolves.toEqual({
          kind: "unavailable",
          reason: "failed",
        }),
      );
      engine.fails = false;
      db.notifyChanged();
      const renderCitationsResult = yield* Effect.promise(() =>
        cache.bridge.runPromise(cache.renderCitations(["[@alpha]"], items)),
      );
      expect(citationValue(renderCitationsResult)).not.toBeNull();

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
