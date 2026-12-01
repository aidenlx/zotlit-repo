import { it } from "@effect/vitest";
import { Context, Effect, Fiber, Layer, Queue, Stream } from "effect";
import { TestClock } from "effect/testing";
import { expect, vi } from "vitest";

import type { ProfileId } from "@zotlit/obsidian-kit/profile-stamp.ts";
import { subscribe } from "@zotlit/plugin-kernel/effect-stream.ts";
import { FileExists } from "@zotlit/plugin-kernel/vault-errors.ts";

import { Profile } from "./service.ts";

import { profileOver, profileRuntimeOf } from "#__fixtures__/profile.ts";
import { createTemplateHost } from "#__fixtures__/template.ts";
import { TemplateOperationError } from "#core/template/errors.ts";

it.effect("a built Profile exposes and replays its first registry", () =>
  Effect.gen(function* () {
    const host = createTemplateHost({
      "templates/zotlit-profile.books.md": `---
id: Bk3Qn7XvT2Lp
name: Books
version: 1.0.0
contract: 2
filename: "{{ zt.title }}"
---
Books
--- zotlit:annotation ---
Annotation`,
    });
    const context = yield* Layer.build(profileOver(host));
    const profile = Context.get(context, Profile);
    const profileResult = yield* profile.resolveProfile(
      "Bk3Qn7XvT2Lp" as ProfileId,
    );
    expect(profileResult).toMatchObject({ label: "Books" });
    const states = yield* Stream.runCollect(Stream.take(profile.changes, 1));
    expect(states[0]).toMatchObject({
      loaded: true,
      profiles: [{ label: "Books" }],
    });
  }),
);

it.effect(
  "a plain subscription attaches before two immediate settings changes",
  () =>
    Effect.gen(function* () {
      const { bridge, profile, settings } =
        yield* profileRuntimeOf(createTemplateHost());
      const received = yield* Queue.unbounded<string>();
      subscribe(profile.runtime, profile.changes, (state) =>
        Queue.offerUnsafe(received, state.defaultDocumentPath),
      );
      bridge.runSync(settings.update({ "template.folder": "First" }));
      bridge.runSync(settings.update({ "template.folder": "Second" }));
      const item = yield* Queue.take(received);
      expect(item).toBe("templates/zotlit-profile.default.md");
      const firstPath = yield* Queue.take(received);
      expect(firstPath).toBe("First/zotlit-profile.default.md");
      const secondPath = yield* Queue.take(received);
      expect(secondPath).toBe("Second/zotlit-profile.default.md");
    }),
);

it.effect("a late Profile subscriber sees Template startup failure", () =>
  Effect.gen(function* () {
    const host = createTemplateHost();
    yield* Effect.acquireDisposable(
      Effect.sync(() =>
        vi.spyOn(host.vault, "getFolderByPath").mockImplementationOnce(() => {
          throw new Error("Vault unavailable");
        }),
      ),
    );
    const context = yield* Layer.build(profileOver(host));
    const profile = Context.get(context, Profile);
    const states = yield* Stream.runCollect(Stream.take(profile.changes, 1));
    expect(states[0]).toMatchObject({
      loaded: false,
      profiles: [],
      templateStatus: { state: "init-failed" },
    });
    expect(states[0]?.failure).toBeDefined();
    const error = yield* Effect.flip(profile.resolveProfile("default"));
    expect(error).toMatchObject({ _tag: "ProfileOperationError" });
  }),
);

it.effect(
  "failed Template startup rejects Default restoration before touching the document",
  () =>
    Effect.gen(function* () {
      const path = "templates/zotlit-profile.default.md";
      const source = "The researcher's existing Default document";
      const host = createTemplateHost({ [path]: source });
      yield* Effect.acquireDisposable(
        Effect.sync(() =>
          vi.spyOn(host.vault, "getFolderByPath").mockImplementationOnce(() => {
            throw new Error("Vault unavailable");
          }),
        ),
      );
      const { profile } = yield* profileRuntimeOf(host);
      const loaded = yield* profile.loaded;
      expect(loaded).toBe(false);
      yield* Effect.promise(() =>
        expect(
          profile.bridge.runPromise(profile.restoreDefault),
        ).rejects.toThrow(),
      );
      expect(host.vault.contents.get(path)).toBe(source);
    }),
);

it.effect(
  "failed Template startup blocks Default creation through either write entry point",
  () =>
    Effect.gen(function* () {
      const host = createTemplateHost();
      yield* Effect.acquireDisposable(
        Effect.sync(() =>
          vi.spyOn(host.vault, "getFolderByPath").mockImplementationOnce(() => {
            throw new Error("Vault unavailable");
          }),
        ),
      );
      const { profile, profileService } = yield* profileRuntimeOf(host);
      yield* Effect.promise(() =>
        expect(
          profile.bridge.runPromise(profile.materializeDefault),
        ).rejects.toThrow(),
      );
      const error = yield* Effect.flip(profileService.ejectDefault);
      expect(error).toBeInstanceOf(TemplateOperationError);
      expect([...host.vault.contents.keys()]).toEqual([]);
    }),
);

it.effect(
  "runtime disposal stops Profile listeners and calls, and retains the plain sync reads",
  () =>
    Effect.gen(function* () {
      const host = createTemplateHost();
      const { bridge, runtime, profile, settings } =
        yield* profileRuntimeOf(host);
      const received: unknown[] = [];
      const unsubscribe = subscribe(profile.runtime, profile.changes, (state) =>
        received.push(state),
      );
      expect(received).toHaveLength(1);
      const source = yield* Effect.promise(() =>
        profile.bridge.runPromise(profile.getSource("default")),
      );
      const retained = profile.bridge.runSync(profile.profiles);
      yield* Effect.promise(() => runtime.dispose());
      bridge.runSync(settings.update({ "template.folder": "Released" }));
      host.vault.addFile("templates/zotlit-profile.late.md", source);
      yield* TestClock.adjust(500);
      expect(received).toHaveLength(1);
      expect(profile.bridge.runSync(profile.profiles)).toBe(retained);
      expect(profile.bridge.runSync(profile.loaded)).toBe(true);
      expect(
        profile.bridge.runSync(profile.resolveProfile("default")),
      ).toBeDefined();
      yield* Effect.promise(() =>
        expect(
          profile.bridge.runPromise(profile.getSource("default")),
        ).rejects.toMatchObject({
          name: "AbortError",
        }),
      );
      subscribe(profile.runtime, profile.changes, () => {
        throw new Error("late listener");
      })();
      subscribe(
        profile.runtime,
        profile.changes.pipe(
          Stream.drop(1),
          Stream.map(() => undefined),
        ),
        () => {
          throw new Error("late event");
        },
      )();
      unsubscribe();
    }),
);

it.effect(
  "runtime disposal waits for a Profile document write already started",
  () =>
    Effect.gen(function* () {
      const host = createTemplateHost();
      const { runtime, profile } = yield* profileRuntimeOf(host);
      const started = Promise.withResolvers<void>();
      const release = Promise.withResolvers<void>();
      const create = host.vault.create.bind(host.vault);
      host.vault.create = async (...args) => {
        started.resolve();
        await release.promise;
        return create(...args);
      };
      const writing = expect(
        profile.bridge.runPromise(profile.materializeDefault),
      ).rejects.toMatchObject({ name: "AbortError" });
      yield* Effect.promise(() => started.promise);
      let closed = false;
      const closing = runtime.dispose().then(() => {
        closed = true;
      });
      yield* TestClock.adjust(500);
      expect(closed).toBe(false);
      release.resolve();
      yield* TestClock.adjust(500);
      yield* Effect.promise(() => writing);
      yield* Effect.promise(() => closing);
      expect(
        host.vault.contents.has("templates/zotlit-profile.default.md"),
      ).toBe(true);
    }),
);

it.effect.each(["read", "create", "duplicate", "save"] as const)(
  "a stalled Profile source %s does not hold runtime disposal",
  (operation) =>
    Effect.gen(function* () {
      const host = createTemplateHost();
      const { runtime, profile, profileService } =
        yield* profileRuntimeOf(host);
      const creating = profile.bridge.runPromise(profile.materializeDefault);
      yield* TestClock.adjust(500);
      yield* Effect.promise(() => creating);
      const started = Promise.withResolvers<void>();
      const release = Promise.withResolvers<string>();
      host.vault.cachedRead.mockImplementationOnce(() => {
        started.resolve();
        return release.promise;
      });
      const settled = (pending: Promise<unknown>) => {
        const caught = pending.catch((error: unknown) => error);
        return Effect.promise(() => caught);
      };
      let reading: Effect.Effect<unknown>;
      if (operation === "read")
        reading = settled(
          profile.bridge.runPromise(profile.getSource("default")),
        );
      else if (operation === "save")
        reading = settled(
          profile.bridge.runPromise(
            profile.saveSource("default", "Unwritten replacement", {
              state: "absent",
            }),
          ),
        );
      else if (operation === "create")
        reading = settled(
          profile.bridge.runPromise(profile.create({ label: "Late creation" })),
        );
      else {
        const duplicate = yield* Effect.forkChild(
          Effect.exit(profileService.duplicate("default")),
          { startImmediately: true },
        );
        reading = Fiber.join(duplicate);
      }
      yield* Effect.promise(() => started.promise);
      yield* Effect.promise(() => runtime.dispose());
      const readingResult = yield* reading;
      expect(String(readingResult)).not.toContain("ManagedRuntime disposed");
      release.resolve(profile.bridge.runSync(profile.getBuiltInSource));
      yield* TestClock.adjust(500);
      expect([...host.vault.contents.keys()]).toEqual([
        "templates/zotlit-profile.default.md",
      ]);
    }),
);

it.effect(
  "disposal interrupts a Profile write waiting for the first note index",
  () =>
    Effect.gen(function* () {
      const host = createTemplateHost({
        "templates/zotlit-profile.books.md": `---
id: Bk3Qn7XvT2Lp
name: Books
version: 1.0.0
contract: 2
filename: "{{ zt.title }}"
---
Books
--- zotlit:annotation ---
Annotation`,
      });
      const layouts: (() => void)[] = [];
      host.workspace.onLayoutReady = (callback) => {
        layouts.push(callback);
      };
      const { runtime, profile } = yield* profileRuntimeOf(host);
      const deleting = profile.bridge
        .runPromise(profile.delete("Bk3Qn7XvT2Lp" as ProfileId, "default"))
        .catch((error: unknown) => error);
      const closing = runtime.dispose();
      yield* Effect.promise(() => closing);
      for (const callback of layouts) callback();
      yield* TestClock.adjust(500);
      const deletingResult = yield* Effect.promise(() => deleting);
      expect(deletingResult).toMatchObject({
        name: "AbortError",
      });
      expect(host.vault.contents.has("templates/zotlit-profile.books.md")).toBe(
        true,
      );
    }),
);

it.effect("a Profile create preserves the FileExists error type", () =>
  Effect.gen(function* () {
    const host = createTemplateHost();
    const { profileService } = yield* profileRuntimeOf(host);
    const path = "templates/zotlit-profile.default.md";
    yield* Effect.promise(() => host.vault.createFolder(path));
    const error = yield* Effect.flip(profileService.materializeDefault);
    expect(error).toBeInstanceOf(FileExists);
    expect(error).toMatchObject({ path });
    expect(host.vault.contents.has(path)).toBe(false);
  }),
);
