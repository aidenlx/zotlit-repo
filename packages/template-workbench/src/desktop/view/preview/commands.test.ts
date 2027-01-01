import { describe, expect, it } from "@effect/vitest";
import { Effect, Exit, Fiber, Layer, Queue } from "effect";
import { vi } from "vitest";

import {
  layerRefusedExcerpts,
  plannedExcerpts,
} from "@zotlit/annotations/__fixtures__/excerpt-image/preparation.ts";
import { ExcerptPreparation } from "@zotlit/annotations/obsidian/excerpt-image/preparation.ts";
import { scopedViewRunner } from "@zotlit/obsidian-kit/__fixtures__/view-runner.ts";
import type { ZoteroReadLease } from "@zotlit/zotero-reads/client/service.ts";

import { makePreviewRenderer } from "./render.ts";

import {
  createRenderFixture,
  PROFILE_SOURCE,
  renderPreviewProfile,
  SAVED_NOTE,
} from "#__fixtures__/view/preview/render.ts";
import { getSampleItem } from "#core/workbench-ui/selection-data.ts";
import { annotationSamples } from "#obsidian/workbench-ui/index.tsx";

describe("preview render commands", () => {
  it.effect("interrupts the render's reads when its view closes", () =>
    Effect.gen(function* () {
      const fixture = yield* Effect.acquireDisposable(
        Effect.promise(() => createRenderFixture()),
      );
      const pending = Promise.withResolvers<ZoteroReadLease>();
      const asked = yield* Queue.unbounded<void>();
      const acquire = vi
        .spyOn(fixture.deps.zoteroReads, "acquireRead")
        .mockImplementation(() => {
          Queue.offerUnsafe(asked, undefined);
          return pending.promise;
        });
      const runner = yield* scopedViewRunner(fixture.deps.registry);
      const render = runner.run(
        makePreviewRenderer(fixture.deps).render({
          source: PROFILE_SOURCE,
          snapshot: fixture.snapshot,
        }),
      );
      yield* Queue.take(asked);
      expect(acquire).toHaveBeenCalledTimes(1);
      yield* Effect.promise(() => runner[Symbol.asyncDispose]());
      const renderResult = yield* Fiber.await(render);
      expect(Exit.hasInterrupts(renderResult)).toBe(true);
      yield* fixture.cancel;
      expect(fixture.cancelled).toHaveLength(1);
    }),
  );

  it.effect("renders successive drafts on one view's runner", () =>
    Effect.gen(function* () {
      const fixture = yield* Effect.acquireDisposable(
        Effect.promise(() => createRenderFixture()),
      );
      const runner = yield* scopedViewRunner(fixture.deps.registry);
      const renderer = makePreviewRenderer(fixture.deps);
      const snapshot = getSampleItem("sample:book")!;
      const first = yield* Fiber.join(
        runner.run(renderer.render({ source: PROFILE_SOURCE, snapshot })),
      );
      expect(first.creationBody).toContain("Personal space.");
      const second = yield* Fiber.join(
        runner.run(
          renderer.render({
            source: PROFILE_SOURCE.replace("Personal space.", "Second draft."),
            snapshot,
          }),
        ),
      );
      expect(second.creationBody).toContain("Second draft.");
    }),
  );

  it.effect(
    "shows the text of a note whose image this device cannot give, and why the note is refused",
    () =>
      Effect.gen(function* () {
        const fixture = yield* Effect.acquireDisposable(
          Effect.promise(() =>
            createRenderFixture({
              excerpts: layerRefusedExcerpts({ reason: "missing" }),
            }),
          ),
        );
        const result = yield* Effect.promise(() =>
          renderPreviewProfile(fixture.deps, {
            source: PROFILE_SOURCE.replace(
              "{{ zt.text }}",
              "{{ zt | img_link | embed }}",
            ),
            snapshot: fixture.snapshot,
          }),
        );
        expect(result.creationBody).toContain("![[Images/ANNA2345.webp]]");
        expect(result.diagnostics).toEqual([
          expect.objectContaining({
            code: "zotero-files-refused",
            part: "render",
          }),
        ]);
      }),
  );

  const PRINTS_IMAGES =
    "{% for annotation in zt.annotations %}{{ annotation | img_link | embed }}{% endfor %}";

  const WITHOUT_REGION = SAVED_NOTE.replaceAll(/%%\/?zt-managed%%\n/g, "");

  it.effect("reports only the new images printed in the update preview", () =>
    Effect.gen(function* () {
      const fixture = yield* Effect.acquireDisposable(
        Effect.promise(() =>
          createRenderFixture({
            existing: SAVED_NOTE,
            excerpts: Layer.mock(ExcerptPreparation, {
              forNote: () => Effect.sync(plannedExcerpts),
            }),
          }),
        ),
      );
      fixture.client.sqlite.exec("update itemAnnotations set type = 3");
      const preview = (part: string) =>
        Effect.promise(() =>
          renderPreviewProfile(fixture.deps, {
            source: PROFILE_SOURCE.replace(part, PRINTS_IMAGES),
            snapshot: fixture.snapshot,
            mode: "update",
          }),
        );
      const unused = yield* preview("Personal space.");
      expect(unused.diagnostics).toEqual([]);
      expect(unused).not.toHaveProperty("warnings.0");
      const updated = yield* preview("Managed {{ zt.title }}.");
      expect(updated.creationBody).toContain("![[Images/ANNA2345.webp]]");
      expect(updated).toMatchObject({
        diagnostics: [],
        warnings: [{ code: "excerpt-images-unchecked", part: "render" }],
      });
    }),
  );

  it.effect.each([
    {
      what: "an image outside the managed region",
      printed: ["Personal space.", PRINTS_IMAGES],
      existing: SAVED_NOTE,
      refusedUpdates: 0,
    },
    {
      what: "an image in the managed region",
      printed: ["Managed {{ zt.title }}.", PRINTS_IMAGES],
      existing: SAVED_NOTE,
      refusedUpdates: 1,
    },
    {
      what: "an image in the managed region that the note no longer has",
      printed: ["Managed {{ zt.title }}.", PRINTS_IMAGES],
      existing: WITHOUT_REGION,
      refusedUpdates: 0,
    },
    {
      what: "an image in a property of a note without its managed region",
      printed: ["expr: zt.title", "expr: zt.annotations[0] | img_link"],
      existing: WITHOUT_REGION,
      refusedUpdates: 1,
    },
    {
      what: "an image outside the managed region of an item with no note yet",
      printed: ["Personal space.", PRINTS_IMAGES],
      existing: undefined,
      refusedUpdates: 1,
    },
  ] as const)(
    "refuses in the preview what a real write refuses: $what",
    ({ printed: [replaced, text], existing, refusedUpdates }) =>
      Effect.gen(function* () {
        const fixture = yield* Effect.acquireDisposable(
          Effect.promise(() =>
            createRenderFixture({
              existing,
              excerpts: layerRefusedExcerpts({ reason: "missing" }),
            }),
          ),
        );
        const source = PROFILE_SOURCE.replace(replaced, text);
        const refusals = (mode: "create" | "update") =>
          Effect.promise(() =>
            renderPreviewProfile(fixture.deps, {
              source,
              snapshot: fixture.snapshot,
              mode,
            }),
          ).pipe(
            Effect.map(({ diagnostics }) =>
              diagnostics.map(({ code }) => code),
            ),
          );

        const updated = yield* refusals("update");
        const created = yield* refusals("create");
        expect(updated).toEqual(
          Array(refusedUpdates).fill("zotero-files-refused"),
        );
        expect(created).toEqual(["zotero-files-refused"]);
      }),
  );

  it.effect.each([
    { context: "note", source: PRINTS_IMAGES },
    { context: "annotation", source: "{{ zt | img_link | embed }}" },
  ] as const)(
    "names the partial whose image is refused: $context context",
    ({ context, source }) =>
      Effect.gen(function* () {
        const fixture = yield* Effect.acquireDisposable(
          Effect.promise(() =>
            createRenderFixture({
              excerpts: layerRefusedExcerpts({ reason: "missing" }),
            }),
          ),
        );
        const { example } = annotationSamples(fixture.snapshot, null);
        const result = yield* Effect.promise(() =>
          renderPreviewProfile(fixture.deps, {
            source,
            snapshot: fixture.snapshot,
            annotation: example,
            partial: { name: "figures", context, profile: null },
          }),
        );

        expect(result.partial).toContain("![[Images/ANNA2345.webp]]");
        expect(result.diagnostics).toEqual([
          expect.objectContaining({
            code: "zotero-files-refused",
            part: "render",
            params: { name: "figures" },
          }),
        ]);
      }),
  );
});
