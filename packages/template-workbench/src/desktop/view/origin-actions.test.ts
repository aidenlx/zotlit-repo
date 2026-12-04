import type { WorkbenchHostDeps } from "#__fixtures__/view.ts";
import { it, expect } from "@effect/vitest";
import { Cause, Effect, Exit, Fiber } from "effect";
import type { App, CachedMetadata } from "obsidian";
import { TFile } from "obsidian";
import { vi } from "vitest";

import { defaults } from "@zotlit/notes/__fixtures__/settings.ts";
import { bindProfile } from "@zotlit/notes/obsidian/profile/bindings.ts";
import { makeViewRunner } from "@zotlit/obsidian-kit/view-runner.ts";
import { stubService } from "@zotlit/plugin-kernel/__fixtures__/service-stub.ts";

import { makeTemplateWorkbenchModel } from "./model.ts";
import { originatingNoteActions } from "./origin-actions.ts";
import type { OriginatingNoteHost } from "./origin-update.ts";
import { updateOriginatingNote } from "./origin-update.ts";

import { matching } from "#__fixtures__/matching.ts";
import { makeWorkbenchHost } from "#__fixtures__/view.ts";

const fixture = Effect.fnUntraced(function* () {
  const file = Object.assign(new TFile(), {
    path: "Literature/Original.md",
    basename: "Original",
  });
  const template = Object.assign(new TFile(), { path: "templates/paper.md" });
  const getFileCache = vi.fn<() => CachedMetadata | null>(() => ({
    frontmatter: { "zotero-key": "AAAAAAAA" },
  }));
  const valid = {
    ok: true as const,
    profile: bindProfile(defaults, { selector: "default" }),
  };
  const profileOf = vi.fn<
    NonNullable<WorkbenchHostDeps["profile"]>["profileOf"]
  >(() => Effect.succeed(valid));
  const { registry, own } = makeWorkbenchHost({
    app: stubService<App>("App", {
      metadataCache: stubService<App["metadataCache"]>("MetadataCache", {
        getFileCache,
      }),
    }),
    profile: stubService<NonNullable<WorkbenchHostDeps["profile"]>>("Profile", {
      profileOf,
    }),
  });
  const runner = makeViewRunner(registry);
  own(async () => {
    await runner[Symbol.asyncDispose]();
  });
  const model = makeTemplateWorkbenchModel();
  const releaseOrigin = registry.mount(model.origin);
  const releaseBusy = registry.mount(model.updating);
  own(() => {
    releaseOrigin();
    releaseBusy();
  });
  const write = vi.fn<OriginatingNoteHost<never, never>["updateNote"]>(() =>
    Effect.succeed({ bodyUpdated: true, duplicateRegionCount: 0 }),
  );
  const save = vi.fn(() => Effect.void);
  const settle = vi.fn<() => Effect.Effect<string>>(() =>
    Effect.succeed("settled"),
  );
  const origin = () => registry.get(model.origin);
  const actions = originatingNoteActions({
    run: runner.run,
    registry,
    model,
    template: () => template,
    update: updateOriginatingNote({
      origin,
      template: () => template,
      source: () => "source",
      revision: () => 1,
      save: Effect.suspend(() => save()),
      read: () => Effect.succeed("source"),
      getFileByPath: () => Effect.succeed(file),
      waitUntilSettled: () => settle(),
      updateNote: write,
      runSync: Effect.runSync,
    }),
  });
  yield* actions.bind(file);
  return {
    actions,
    valid,
    origin,
    file,
    model,
    registry,
    runner,
    save,
    settle,
    write,
    profileOf,
    getFileCache,
  };
});

it.effect(
  "publishes only the latest launch when an older Profile lookup completes later",
  () =>
    Effect.gen(function* () {
      const h = yield* fixture();
      const started = Promise.withResolvers<void>();
      const release = Promise.withResolvers<void>();
      h.profileOf.mockImplementationOnce(() =>
        Effect.promise(() => {
          started.resolve();
          return release.promise;
        }).pipe(Effect.as(h.valid)),
      );
      const earlier = yield* Effect.forkChild(h.actions.bind(h.file), {
        startImmediately: true,
      });
      yield* Effect.promise(() => started.promise);
      const later = Object.assign(new TFile(), {
        path: "Literature/Later.md",
        basename: "Later",
      });
      yield* h.actions.bind(later);
      release.resolve();
      const earlierResult = yield* Fiber.join(earlier);
      expect(earlierResult).toBeNull();
      expect(h.origin()?.file).toBe(later);
    }),
);
it.effect(
  "shares an in-flight save and updates the captured note once with its indexed key and profile",
  () =>
    Effect.gen(function* () {
      const h = yield* fixture();
      const started = Promise.withResolvers<void>();
      const release = Promise.withResolvers<void>();
      h.save.mockImplementationOnce(() =>
        Effect.promise(() => {
          started.resolve();
          return release.promise;
        }),
      );
      const first = yield* Effect.forkChild(h.actions.updates.join, {
        startImmediately: true,
      });
      const second = yield* Effect.forkChild(h.actions.updates.join, {
        startImmediately: true,
      });
      yield* Effect.promise(() => started.promise);
      expect(h.registry.get(h.model.updating)).toBe(true);
      expect(h.save).toHaveBeenCalledOnce();
      expect(h.write).not.toHaveBeenCalled();
      release.resolve();
      const result = yield* Fiber.join(first);
      expect(result).toMatchObject({
        outcome: "updated",
        name: "Original",
        result: { bodyUpdated: true },
      });
      const secondResult = yield* Fiber.join(second);
      expect(secondResult).toBe(result);
      expect(h.registry.get(h.model.updating)).toBe(false);
      expect(h.write).toHaveBeenCalledExactlyOnceWith(h.file, {
        indexedKey: "AAAAAAAA",
        scope: "full",
        profile: "default",
        beforeWrite: matching(expect.any(Function)),
      });
    }),
);
it.effect(
  "releases the busy state without writing when the owning scope closes during compilation",
  () =>
    Effect.gen(function* () {
      const h = yield* fixture();
      const started = Promise.withResolvers<void>();
      h.settle.mockImplementationOnce(() =>
        Effect.sync(started.resolve).pipe(Effect.andThen(Effect.never)),
      );
      const pending = yield* Effect.forkChild(h.actions.updates.join, {
        startImmediately: true,
      });
      yield* Effect.promise(() => started.promise);
      yield* Effect.promise(() => h.runner[Symbol.asyncDispose]());
      const exit = yield* Fiber.await(pending);
      expect(Exit.isFailure(exit) && Cause.hasInterruptsOnly(exit.cause)).toBe(
        true,
      );
      expect(h.registry.get(h.model.updating)).toBe(false);
      expect(h.write).not.toHaveBeenCalled();
    }),
);
it.effect(
  "keeps the captured identity when the cache has not parsed the note's latest write",
  () =>
    Effect.gen(function* () {
      const h = yield* fixture();
      h.write.mockImplementationOnce((_file, options) =>
        Effect.sync(() => {
          h.getFileCache.mockReturnValue(null);
          options.beforeWrite();
          return { bodyUpdated: true, duplicateRegionCount: 0 };
        }),
      );
      const joinResult = yield* h.actions.updates.join;
      expect(joinResult).toMatchObject({
        outcome: "updated",
        name: "Original",
      });
    }),
);
it.effect(
  "names an unavailable launch note and clears a previous launch on reopening without a note",
  () =>
    Effect.gen(function* () {
      const h = yield* fixture();
      h.getFileCache.mockReturnValueOnce(null);
      const bindResult = yield* h.actions.bind(h.file);
      expect(bindResult).toBe("Original");
      expect(h.origin()).toBeNull();
      yield* h.actions.bind(h.file);
      expect(h.origin()?.file).toBe(h.file);
      yield* h.actions.bind(null);
      expect(h.origin()).toBeNull();
      const joinResult = yield* h.actions.updates.join;
      expect(joinResult).toEqual({ outcome: "no-target" });
      expect(h.write).not.toHaveBeenCalled();
    }),
);
