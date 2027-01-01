import * as NodeFileSystem from "@effect/platform-node/NodeFileSystem";
import { it } from "@effect/vitest";
import {
  Deferred,
  Effect,
  Exit,
  Fiber,
  FileSystem,
  Layer,
  PlatformError,
  Queue,
  Stream,
} from "effect";
import { TestClock } from "effect/testing";
import { homedir } from "node:os";
import { join } from "node:path";
import { expect } from "vitest";

import { captureLogRecords } from "@zotlit/plugin-kernel/__fixtures__/log-capture.ts";

import { zoteroPrefFixture } from "./__fixtures__/zotero-pref.ts";
import { layerZoteroPrefFiles, ZoteroPrefFiles } from "./layer.ts";
import { PREFS_FILENAME } from "./prefs-file.ts";

const prefsOf = (dir: string) => join(dir, PREFS_FILENAME);

const unreadable = (path: string) =>
  PlatformError.systemError({
    _tag: "PermissionDenied",
    module: "FileSystem",
    method: "readFile",
    pathOrDescriptor: path,
  });

it.effect(
  "bounds the first preference read and publishes its late result",
  () =>
    Effect.gen(function* () {
      const started = yield* Deferred.make<void>();
      const result = yield* Deferred.make<string>();
      yield* Effect.gen(function* () {
        let built = false;
        const first = yield* zoteroPrefFixture(() =>
          Deferred.succeed(started, undefined).pipe(
            Effect.andThen(Deferred.await(result)),
          ),
        ).pipe(
          Effect.tap(() =>
            Effect.sync(() => {
              built = true;
            }),
          ),
          Effect.forkChild,
        );
        yield* Deferred.await(started);
        yield* TestClock.adjust("5 seconds");
        expect(built).toBe(true);
        const f = yield* Fiber.join(first);
        const changes = yield* Stream.toPull(f.pref.changes);
        expect((yield* changes)[0]).toMatchObject({
          state: "loading-slow",
          dataDir: join(homedir(), "Zotero"),
          prefs: new Map(),
          resolvedProfileDir: null,
        });
        yield* Deferred.succeed(
          result,
          'user_pref("extensions.zotero.baseAttachmentPath", "/late-attachments");',
        );
        expect((yield* changes)[0]).toMatchObject({
          state: "ready",
          baseAttachmentPath: "/late-attachments",
          resolvedProfileDir: "/profile",
        });
      }).pipe(Effect.ensuring(Deferred.succeed(result, "")));
    }),
);

for (const kind of ["data", "profile"] as const) {
  it.effect(
    `finishes the ${kind} directory commit when interrupted after persistence`,
    () =>
      Effect.gen(function* () {
        const started = yield* Queue.unbounded<string>();
        const stopped = yield* Queue.unbounded<string>();
        let interrupt = () => {};
        const f = yield* zoteroPrefFixture(
          (path) =>
            path === prefsOf("/profile")
              ? Effect.succeed("")
              : Queue.offer(started, path).pipe(
                  Effect.andThen(Effect.never),
                  Effect.ensuring(Queue.offer(stopped, path)),
                ),
          { profileDir: "/profile" },
          { onSave: () => interrupt() },
        );
        const commit = yield* Effect.withFiber((fiber) => {
          interrupt = () => fiber.interruptUnsafe();
          return kind === "data"
            ? f.pref.setDataDir("/new-data")
            : f.pref.setProfileDir("/new-profile");
        }).pipe(Effect.forkChild);
        const commitResult = yield* Fiber.await(commit);
        expect(Exit.isFailure(commitResult)).toBe(true);
        const current = yield* f.pref.current;
        if (kind === "data") {
          expect(f.saved()).toEqual({
            profileDir: "/profile",
            dataDir: "/new-data",
          });
          expect(current.dataDirOverride).toBe("/new-data");
        } else {
          expect(f.saved()).toEqual({ profileDir: "/new-profile" });
          expect(current.profileDirOverride).toBe("/new-profile");
          const item = yield* Queue.take(started);
          expect(item).toBe(prefsOf("/new-profile"));
          yield* f.runtime.disposeEffect;
          const stoppedPath = yield* Queue.take(stopped);
          expect(stoppedPath).toBe(prefsOf("/new-profile"));
        }
      }),
  );
}

it.effect("builds with settled preferences before the first read", () =>
  Effect.gen(function* () {
    const started = yield* Queue.unbounded<void>();
    const first = yield* zoteroPrefFixture(() =>
      Queue.offer(started, undefined).pipe(
        Effect.andThen(Effect.sleep("1 second")),
        Effect.as(
          'user_pref("extensions.zotero.useDataDir", true);\nuser_pref("extensions.zotero.dataDir", "/research-data");',
        ),
      ),
    ).pipe(
      Effect.flatMap((f) => f.pref.current),
      Effect.forkChild,
    );
    yield* Queue.take(started);
    yield* TestClock.adjust("1 second");
    const snapshot = yield* Fiber.join(first);
    const sourceId: unknown = expect.any(String);
    expect(snapshot).toMatchObject({
      state: "ready",
      resolvedProfileDir: "/profile",
      dataDir: "/research-data",
      databasePath: join("/research-data", "zotero.sqlite"),
      sourceId,
    });
    expect(snapshot.acceptedSourceIds).toEqual([snapshot.sourceId]);
  }),
);

it.effect("publishes and persists the data directory Device Override", () =>
  Effect.gen(function* () {
    const f = yield* zoteroPrefFixture();
    const changes = yield* Stream.toPull(f.pref.changes);
    yield* changes;
    yield* f.pref.setDataDir("/chosen-library");
    const next = yield* changes;
    expect(next[0]).toMatchObject({
      dataDirOverride: "/chosen-library",
      dataDir: "/chosen-library",
      databasePath: join("/chosen-library", "zotero.sqlite"),
    });
    expect(f.saved()).toEqual({
      profileDir: "/profile",
      dataDir: "/chosen-library",
    });
  }),
);

it.effect("keeps the latest profile and interrupts reads on scope close", () =>
  Effect.gen(function* () {
    const started = yield* Queue.unbounded<string>();
    const stopped = yield* Queue.unbounded<string>();
    const read = (path: string) =>
      Effect.gen(function* () {
        if (path === prefsOf("/profile")) return "";
        yield* Queue.offer(started, path);
        yield* Effect.sleep(
          path === prefsOf("/slow-profile") ? "2 seconds" : "1 second",
        );
        return `user_pref("extensions.zotero.baseAttachmentPath", ${JSON.stringify(path)});`;
      }).pipe(Effect.ensuring(Queue.offer(stopped, path)));
    const f = yield* zoteroPrefFixture(read);
    yield* Queue.take(stopped);
    yield* f.pref.setProfileDir("/slow-profile");
    const item = yield* Queue.take(started);
    expect(item).toBe(prefsOf("/slow-profile"));
    yield* f.pref.setProfileDir("/new-profile");
    const nextStart = yield* Queue.take(started);
    expect(nextStart).toBe(prefsOf("/new-profile"));
    yield* TestClock.adjust("1 second");
    yield* Queue.take(stopped);
    const { baseAttachmentPath } = yield* f.pref.current;
    expect(baseAttachmentPath).toBe(prefsOf("/new-profile"));
    yield* TestClock.adjust("1 second");
    yield* Queue.take(stopped);
    expect((yield* f.pref.current).resolvedProfileDir).toBe("/new-profile");
    yield* f.pref.setProfileDir("/pending-profile");
    yield* Queue.take(started);
    yield* f.runtime.disposeEffect;
    const interruptedPath = yield* Queue.take(stopped);
    expect(interruptedPath).toBe(prefsOf("/pending-profile"));
    const before = yield* f.pref.current;
    yield* f.pref.setDataDir("/after-close");
    yield* f.pref.setProfileDir("/after-close");
    const current = yield* f.pref.current;
    expect(current).toBe(before);
    expect(f.saved()).toEqual({ profileDir: "/pending-profile" });
  }),
);

it.effect(
  "detects the default profile and degrades on an unreadable replacement",
  () =>
    Effect.gen(function* () {
      const f = yield* zoteroPrefFixture((path) => {
        if (path.endsWith("profiles.ini"))
          return Effect.succeed(
            "[Profile0]\nName=Research\nIsRelative=0\nPath=/research-profile\nDefault=1",
          );
        if (path === prefsOf("/research-profile"))
          return Effect.succeed(
            'user_pref("extensions.zotero.useDataDir", true);\nuser_pref("extensions.zotero.dataDir", "/research-data");\nuser_pref("extensions.zotero.httpServer.port", 45678);',
          );
        return Effect.fail(unreadable(path));
      }, null);
      yield* Stream.runHead(
        Stream.filter(f.pref.changes, (s) => s.state === "ready"),
      );
      const current = yield* f.pref.current;
      expect(current).toMatchObject({
        resolvedProfileDir: "/research-profile",
        dataDir: "/research-data",
        httpPort: 45678,
      });
      const profiles = yield* f.pref.listProfiles;
      expect(profiles).toEqual([
        { name: "Research", dir: "/research-profile", isDefault: true },
      ]);
      yield* f.pref.setDataDir("/override");
      yield* f.pref.setDataDir(null);
      expect((yield* f.pref.current).dataDir).toBe("/research-data");
      expect(f.saved()).toBeNull();
      yield* f.pref.setProfileDir("/unreadable");
      yield* Stream.runHead(
        Stream.filter(f.pref.changes, (s) => s.state === "degraded"),
      );
      const degraded = yield* f.pref.current;
      expect(degraded).toMatchObject({
        state: "degraded",
        resolvedProfileDir: "/unreadable",
        dataDir: join(homedir(), "Zotero"),
      });
      const getResult = yield* f.pref.get("useDataDir");
      expect(getResult).toBeUndefined();
      const companionInstalled = yield* f.pref.companionInstalled;
      expect(companionInstalled).toBe(false);
    }),
);

it.effect("reads the preferences again only after the file changed", () =>
  Effect.gen(function* () {
    let syncsFiles = true;
    let version = "1";
    let reads = 0;
    const f = yield* zoteroPrefFixture(
      () =>
        Effect.sync(() => {
          reads += 1;
          return `user_pref("extensions.zotero.sync.storage.enabled", ${syncsFiles});`;
        }),
      undefined,
      { version: () => version },
    );
    yield* Stream.runHead(
      Stream.filter(f.pref.changes, (s) => s.state === "ready"),
    );
    const before = yield* f.pref.current;
    const unchanged = yield* f.pref.get("sync.storage.enabled");
    expect({ unchanged, reads }).toEqual({ unchanged: true, reads: 1 });

    syncsFiles = false;
    version = "2";
    const changed = yield* f.pref.get("sync.storage.enabled");
    expect({ changed, reads }).toEqual({ changed: false, reads: 2 });
    const again = yield* f.pref.get("sync.storage.enabled");
    expect({ again, reads }).toEqual({ again: false, reads: 2 });
    const after = yield* f.pref.current;
    expect(after).toBe(before);
  }),
);

it.effect("keeps the last read preferences while the file is unreadable", () =>
  Effect.gen(function* () {
    let syncsFiles = false;
    let version = "1";
    let readable = true;
    const f = yield* zoteroPrefFixture(
      (path) =>
        Effect.suspend(() =>
          readable
            ? Effect.succeed(
                `user_pref("extensions.zotero.sync.storage.enabled", ${syncsFiles});`,
              )
            : Effect.fail(unreadable(path)),
        ),
      undefined,
      { version: () => version },
    );
    syncsFiles = true;
    version = "2";
    const last = yield* f.pref.get("sync.storage.enabled");
    expect(last).toBe(true);

    version = "3";
    readable = false;
    const kept = yield* f.pref.get("sync.storage.enabled");
    expect(kept).toBe(true);

    syncsFiles = false;
    readable = true;
    const now = yield* f.pref.get("sync.storage.enabled");
    expect(now).toBe(false);
  }),
);

it.effect("reads a changed file one time for two callers", () =>
  Effect.gen(function* () {
    let version = "1";
    let reads = 0;
    const finish = yield* Deferred.make<void>();
    const f = yield* zoteroPrefFixture(
      () =>
        Effect.gen(function* () {
          reads += 1;
          if (version === "2") yield* Deferred.await(finish);
          return `user_pref("extensions.zotero.fontSize", ${version});`;
        }),
      undefined,
      { version: () => version },
    );
    version = "2";
    const stopped = yield* Effect.forkChild(f.pref.get("fontSize"), {
      startImmediately: true,
    });
    const waiting = yield* Effect.forkChild(f.pref.get("fontSize"), {
      startImmediately: true,
    });
    yield* Fiber.interrupt(stopped);
    yield* Deferred.succeed(finish, undefined);
    const value = yield* Fiber.join(waiting);
    expect({ value, reads }).toEqual({ value: 2, reads: 2 });
  }),
);

it.effect("gives a preference file another version after a change", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const folder = yield* fs.makeTempDirectoryScoped();
    const path = prefsOf(folder);
    const files = yield* ZoteroPrefFiles;
    yield* fs.writeFileString(path, "true ");
    yield* fs.utimes(path, 0, 1);
    const before = yield* files.version(path);
    const unchanged = yield* files.version(path);
    expect(unchanged).toBe(before);

    yield* fs.writeFileString(path, "false");
    yield* fs.utimes(path, 0, 2);
    const later = yield* files.version(path);
    yield* fs.writeFileString(path, "longer");
    yield* fs.utimes(path, 0, 2);
    const longer = yield* files.version(path);
    expect(new Set([before, later, longer]).size).toBe(3);
  }).pipe(
    Effect.provide(
      layerZoteroPrefFiles.pipe(Layer.provideMerge(NodeFileSystem.layer)),
    ),
  ),
);

it.effect("ends its changes Stream when the layer scope closes", () =>
  Effect.gen(function* () {
    const f = yield* zoteroPrefFixture();
    const observed = yield* Queue.unbounded<void>();
    const listener = yield* Stream.runForEach(f.pref.changes, () =>
      Queue.offer(observed, undefined),
    ).pipe(Effect.forkChild);
    yield* Queue.take(observed);
    yield* f.runtime.disposeEffect;
    yield* Fiber.join(listener);
  }),
);

it.effect("passes an interrupted profile list through without a warning", () =>
  Effect.gen(function* () {
    const f = yield* zoteroPrefFixture((path) =>
      path.endsWith("profiles.ini")
        ? Effect.interrupt
        : Effect.fail(unreadable(path)),
    );
    using logs = captureLogRecords();
    const exit = yield* f.pref.listProfiles.pipe(Effect.exit);
    expect(Exit.hasInterrupts(exit)).toBe(true);
    expect(logs.records).toEqual([]);
  }),
);

it.effect("bounds profile-root discovery and publishes its late result", () =>
  Effect.gen(function* () {
    const started = yield* Deferred.make<void>();
    const root = yield* Deferred.make<string>();
    const first = yield* zoteroPrefFixture(
      (path) =>
        Effect.succeed(
          path.endsWith("profiles.ini")
            ? "[Profile0]\nName=Research\nIsRelative=1\nPath=research.default\nDefault=1"
            : 'user_pref("extensions.zotero.useDataDir", true);\nuser_pref("extensions.zotero.dataDir", "/research-data");',
        ),
      null,
      {
        profilesRoot: Deferred.succeed(started, undefined).pipe(
          Effect.andThen(Deferred.await(root)),
        ),
      },
    ).pipe(Effect.forkChild);
    yield* Deferred.await(started);
    yield* TestClock.adjust("5 seconds");
    const f = yield* Fiber.join(first);
    expect((yield* f.pref.current).state).toBe("loading-slow");
    yield* Deferred.succeed(root, "/custom-config/zotero/zotero");
    const ready = yield* Stream.runHead(
      Stream.filter(f.pref.changes, (s) => s.state === "ready"),
    );
    expect(ready).toMatchObject({
      value: {
        resolvedProfileDir: join(
          "/custom-config/zotero/zotero",
          "research.default",
        ),
        dataDir: "/research-data",
      },
    });
    const profilesRoot = yield* f.pref.profilesRoot;
    expect(profilesRoot).toBe("/custom-config/zotero/zotero");
  }),
);
