import type {
  ZoteroPrefRead,
  ZoteroPrefSnapshot,
  ZoteroPrefValues,
  ZoteroProfileInfo,
} from "#core/zotero-pref/service.ts";
import type { PlatformError } from "effect";
import {
  Cache,
  Cause,
  Context,
  Duration,
  Effect,
  Exit,
  Fiber,
  FiberHandle,
  FileSystem,
  Layer,
  Option,
  PubSub,
  Schema,
  SubscriptionRef,
} from "effect";
import { homedir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

import { ObsidianApp } from "@zotlit/obsidian-kit/obsidian-app.ts";
import {
  COMPANION_ADDON_ID,
  ZOTERO_DB_FILENAME,
} from "@zotlit/plugin-kernel/constants.ts";
import { recover } from "@zotlit/plugin-kernel/effect-cause.ts";
import { withLogCategory } from "@zotlit/plugin-kernel/effect-log.ts";
import { isScopeClosed } from "@zotlit/plugin-kernel/effect-scope.ts";
import { acceptedSourceIds, sourceIdFromUris } from "@zotlit/protocol";

import {
  EXTENSIONS_FILENAME,
  isAddonActive,
  parsePrefsJs,
  parseZoteroProfiles,
  PREF_BRANCH,
  PREFS_FILENAME,
  PROFILES_INI_FILENAME,
  resolveZoteroHttpPort,
  resolveProfileDir,
  selectDefaultProfile,
  ZOTERO_HTTP_PORT_PREF,
} from "./prefs-file.ts";
import { zoteroProfilesRoot } from "./profile-root.ts";

import { ZoteroPref } from "#core/zotero-pref/service.ts";
import {
  loadZoteroPathOverrides,
  saveZoteroPathOverrides,
} from "#obsidian/zotero-pref/device-paths.ts";

export class ZoteroPrefFiles extends Context.Service<
  ZoteroPrefFiles,
  {
    read(path: string): Effect.Effect<string, PlatformError.PlatformError>;
    /** Differs after the file changed. */
    version(path: string): Effect.Effect<string, PlatformError.PlatformError>;
    readonly profilesRoot: Effect.Effect<string, PlatformError.PlatformError>;
  }
>()("zotlit/zotero-pref/ZoteroPrefFiles") {}

export const layerZoteroPrefFiles = Layer.effect(
  ZoteroPrefFiles,
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    return ZoteroPrefFiles.of({
      profilesRoot: zoteroProfilesRoot.pipe(
        Effect.provideService(FileSystem.FileSystem, fs),
      ),
      read: Effect.fn("ZoteroPrefFiles.read")(function* (path: string) {
        return yield* fs.readFileString(path);
      }),
      version: Effect.fn("ZoteroPrefFiles.version")(function* (path: string) {
        const { mtime, size } = yield* fs.stat(path);
        const changedAt = Option.match(mtime, {
          onNone: () => "",
          onSome: (date) => date.getTime(),
        });
        return `${changedAt}/${size}`;
      }),
    });
  }),
);

class NoDefaultZoteroProfile extends Schema.TaggedError<
  NoDefaultZoteroProfile,
  { readonly brand: unique symbol }
>()("NoDefaultZoteroProfile", { message: Schema.String }) {}

export const layerZoteroPref = Layer.effect(
  ZoteroPref,
  Effect.gen(function* () {
    const app = yield* ObsidianApp;
    const files = yield* ZoteroPrefFiles;
    const scope = yield* Effect.scope;
    const overrides = loadZoteroPathOverrides(app);
    const state = yield* SubscriptionRef.make(
      snapshot(
        { state: "loading" },
        {
          profileDirOverride: overrides.profileDir,
          dataDirOverride: overrides.dataDir,
          prefs: new Map(),
          resolvedProfileDir: null,
        },
      ),
    );
    yield* Effect.addFinalizer(() => PubSub.shutdown(state.pubsub));
    const current = SubscriptionRef.get(state);
    const reading = yield* FiberHandle.make();

    const readProfiles = Effect.fn("ZoteroPref.readProfiles")(function* () {
      const root = yield* files.profilesRoot;
      const readResult = yield* files.read(join(root, PROFILES_INI_FILENAME));
      const profiles = parseZoteroProfiles(readResult);
      return { root, profiles };
    });

    const lastRead = new Map<string, ZoteroPrefValues["prefs"]>();
    const parsed = yield* Cache.makeWith(
      ({ path }: { path: string; version: string }) =>
        Effect.map(files.read(path), (content) => parsePrefsJs(content)),
      {
        capacity: 1,
        timeToLive: (exit) => (Exit.isSuccess(exit) ? Duration.infinity : 0),
      },
    );
    const readPrefs = Effect.fn("ZoteroPref.readPrefs")(function* (
      profileDir: string,
    ) {
      const path = join(profileDir, PREFS_FILENAME);
      const version = yield* files.version(path);
      const prefs = yield* Cache.get(parsed, { path, version });
      lastRead.set(profileDir, prefs);
      return prefs;
    });

    const reload = Effect.fn("ZoteroPref.reload")(function* (
      overrideDir: string | null,
    ) {
      let profileDir = overrideDir;
      const loaded = yield* Effect.gen(function* () {
        if (profileDir === null) {
          const { root, profiles } = yield* readProfiles();
          const profile = selectDefaultProfile(profiles);
          if (!profile)
            return yield* NoDefaultZoteroProfile.make({
              message: `No default Zotero profile found in ${join(root, PROFILES_INI_FILENAME)}`,
            });
          profileDir = resolveProfileDir(root, profile);
        }
        return yield* readPrefs(profileDir);
      }).pipe(Effect.exit);
      if (loaded._tag === "Success") {
        yield* SubscriptionRef.update(state, (before) =>
          snapshot(
            { state: "ready" },
            { ...before, prefs: loaded.value, resolvedProfileDir: profileDir },
          ),
        );
        yield* Effect.logDebug("Loaded Zotero prefs").pipe(
          Effect.annotateLogs({ profileDir, count: loaded.value.size }),
        );
      } else {
        const { cause } = loaded;
        if (Cause.hasInterruptsOnly(cause)) return;
        yield* SubscriptionRef.update(state, (before) =>
          snapshot(
            { state: "degraded", cause },
            { ...before, prefs: new Map(), resolvedProfileDir: profileDir },
          ),
        );
        yield* Effect.logWarning("Failed to read Zotero prefs").pipe(
          Effect.annotateLogs({
            error: Cause.squash(cause),
            profileDir,
          }),
        );
      }
    }, withLogCategory("zotero-pref"));
    const startRead = (overrideDir: string | null) =>
      FiberHandle.run(reading, Effect.interruptible(reload(overrideDir)), {
        startImmediately: true,
      });

    const setDataDir = Effect.fn("ZoteroPref.setDataDir")(
      function* (dir: string | null) {
        const before = yield* current;
        if (isScopeClosed(scope) || dir === before.dataDirOverride) return;
        saveZoteroPathOverrides(app, {
          profileDir: before.profileDirOverride,
          dataDir: dir,
        });
        yield* SubscriptionRef.set(
          state,
          snapshot(before, { ...before, dataDirOverride: dir }),
        );
        yield* Effect.logDebug("Data dir override changed").pipe(
          Effect.annotateLogs({ dir }),
        );
      },
      Effect.uninterruptible,
      withLogCategory("zotero-pref"),
    );

    const setProfileDir = Effect.fn("ZoteroPref.setProfileDir")(
      function* (dir: string | null) {
        const before = yield* current;
        if (isScopeClosed(scope) || dir === before.profileDirOverride) return;
        saveZoteroPathOverrides(app, {
          profileDir: dir,
          dataDir: before.dataDirOverride,
        });
        yield* SubscriptionRef.set(
          state,
          snapshot(before, { ...before, profileDirOverride: dir }),
        );
        yield* Effect.logDebug(
          "Profile dir override changed; re-reading prefs",
        ).pipe(Effect.annotateLogs({ dir }));
        yield* startRead(dir);
      },
      Effect.uninterruptible,
      withLogCategory("zotero-pref"),
    );

    const firstRead = yield* startRead(overrides.profileDir);
    yield* Fiber.join(firstRead).pipe(
      Effect.timeoutOrElse({
        duration: "5 seconds",
        orElse: () =>
          SubscriptionRef.update(state, (before) =>
            before.state === "loading"
              ? snapshot({ state: "loading-slow" }, before)
              : before,
          ).pipe(
            Effect.andThen(
              Effect.logWarning(
                "Zotero preferences are still loading; using fallback paths",
              ),
            ),
          ),
      }),
    );

    return ZoteroPref.of({
      profilesRoot: files.profilesRoot,
      current,
      changes: SubscriptionRef.changes(state),
      get: Effect.fn("ZoteroPref.get")(function* (name: string) {
        const { prefs, resolvedProfileDir } = yield* current;
        const now =
          resolvedProfileDir === null
            ? prefs
            : yield* readPrefs(resolvedProfileDir).pipe(
                Effect.orElseSucceed(
                  () => lastRead.get(resolvedProfileDir) ?? prefs,
                ),
              );
        return now.get(PREF_BRANCH + name);
      }),
      setDataDir,
      setProfileDir,
      companionInstalled: Effect.gen(function* () {
        const { resolvedProfileDir: profileDir } = yield* current;
        if (!profileDir) return false;
        return yield* files.read(join(profileDir, EXTENSIONS_FILENAME)).pipe(
          Effect.map((content) => isAddonActive(content, COMPANION_ADDON_ID)),
          Effect.catchCause((error) =>
            Effect.logDebug("Cannot read the Zotero add-on list").pipe(
              Effect.annotateLogs({ error, profileDir }),
              Effect.as(false),
            ),
          ),
        );
      }).pipe(
        withLogCategory("zotero-pref"),
        Effect.withSpan("ZoteroPref.companionInstalled"),
      ),
      listProfiles: readProfiles().pipe(
        Effect.map(({ root, profiles }) =>
          profiles.map((p) => ({
            name: p.name,
            dir: resolveProfileDir(root, p),
            isDefault: p.isDefault,
          })),
        ),
        recover(
          (error) =>
            Effect.logWarning("Failed to list Zotero profiles").pipe(
              Effect.annotateLogs({ error }),
            ),
          Effect.succeed<ZoteroProfileInfo[]>([]),
        ),
        withLogCategory("zotero-pref"),
        Effect.withSpan("ZoteroPref.listProfiles"),
      ),
    });
  }).pipe(withLogCategory("zotero-pref")),
);

function snapshot(
  read: ZoteroPrefRead,
  input: Pick<
    ZoteroPrefValues,
    "prefs" | "resolvedProfileDir" | "profileDirOverride" | "dataDirOverride"
  >,
): ZoteroPrefSnapshot {
  const get = (name: string) => input.prefs.get(PREF_BRANCH + name);
  const prefDir = get("dataDir");
  const dataDir =
    input.dataDirOverride ||
    (get("useDataDir") === true && typeof prefDir === "string" && prefDir
      ? prefDir
      : join(homedir(), "Zotero"));
  const base = get("baseAttachmentPath");
  return {
    ...read,
    prefs: input.prefs,
    resolvedProfileDir: input.resolvedProfileDir,
    profileDirOverride: input.profileDirOverride,
    dataDirOverride: input.dataDirOverride,
    dataDir,
    databasePath: join(dataDir, ZOTERO_DB_FILENAME),
    sourceId: input.resolvedProfileDir
      ? sourceIdFromUris(
          pathToFileURL(input.resolvedProfileDir).href,
          pathToFileURL(dataDir).href,
        )
      : null,
    acceptedSourceIds: input.resolvedProfileDir
      ? acceptedSourceIds(
          input.resolvedProfileDir,
          dataDir,
          (path) => pathToFileURL(path).href,
        )
      : [],
    baseAttachmentPath: typeof base === "string" ? base : null,
    httpPort: resolveZoteroHttpPort(get(ZOTERO_HTTP_PORT_PREF)),
  };
}
