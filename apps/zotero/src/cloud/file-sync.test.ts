import type { WebdavLogin } from "#kit/credential-store.ts";
import type { LogRecord } from "#kit/log.ts";
import { Effect, Fiber, Layer, Redacted } from "effect";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

import type {
  FileSyncRecord,
  UnverifiedFileSync,
  ZoteroFileSync,
} from "./zotero-storage.ts";

vi.hoisted(() => {
  (globalThis as { Localization?: unknown }).Localization = class {};
});

import { initialFlow, refreshedFlow, step } from "./device-flow.ts";
import {
  fileSyncState,
  readFileSyncState,
  stopCloudFileSync,
  storageAddress,
  useCloudFileSync,
} from "./file-sync.ts";
import { decodeRecord, encodeRecord, ZoteroStorage } from "./zotero-storage.ts";

import { CredentialStore, LoginNotSaved } from "#kit/credential-store.ts";
import { layerZoteroLog, replaceLogSink } from "#kit/log.ts";
import { ZoteroSync } from "#kit/zotero-sync.ts";

const PASSWORD = "pw-4f9c1e7a-secret";
const NAME = "Zotero on lab-mac";
const OURS: WebdavLogin = {
  username: "wd_ours",
  password: Redacted.make(PASSWORD),
};

const ZOTERO_STORAGE: ZoteroFileSync = {
  enabled: true,
  protocol: "zotero",
  scheme: "https",
  url: "",
  username: "",
};

const OWN_WEBDAV: ZoteroFileSync = {
  enabled: true,
  protocol: "webdav",
  scheme: "https",
  url: "dav.example.org/remote.php/dav",
  username: "researcher",
};

function fakeZotero(
  settings: ZoteroFileSync,
  logins: Record<string, string>,
  { refusesLogins = false } = {},
) {
  const zotero = {
    settings: { ...settings, verified: true },
    logins: { ...logins },
    record: "",
    nameToCheck: undefined as string | undefined,
    writes: [] as UnverifiedFileSync[],
    resets: 0,
    drops: 0,
  };
  const zoteroStorage = Layer.succeed(ZoteroStorage, {
    settings: Effect.sync(() => {
      const { verified: _, ...rest } = zotero.settings;
      return rest;
    }),
    write: Effect.fn("write")((settings: UnverifiedFileSync) =>
      Effect.sync(() => {
        zotero.writes.push(settings);
        Object.assign(zotero.settings, settings);
      }),
    ),
    record: Effect.sync(() => decodeRecord(zotero.record)),
    saveRecord: Effect.fn("saveRecord")((record: FileSyncRecord | undefined) =>
      Effect.sync(() => {
        zotero.record = record ? encodeRecord(record) : "";
      }),
    ),
    nameToCheck: Effect.sync(() => zotero.nameToCheck),
    saveNameToCheck: Effect.fn("saveNameToCheck")((name: string | undefined) =>
      Effect.sync(() => {
        zotero.nameToCheck = name;
      }),
    ),
  });
  const credentialStore = Layer.succeed(CredentialStore, {
    save: Effect.fn("save")(function* (login: WebdavLogin) {
      yield* Effect.yieldNow;
      if (refusesLogins)
        return yield* LoginNotSaved.make({
          cause: new Error("User canceled OS unlock entry"),
        });
      zotero.logins[login.username] = Redacted.value(login.password);
    }),
    remove: Effect.fn("remove")((username: string) =>
      Effect.sync(() => {
        delete zotero.logins[username];
      }),
    ),
  });
  const zoteroSync = Layer.mock(ZoteroSync, {
    resetFileStates: Effect.sync(() => {
      zotero.resets += 1;
    }),
    dropController: Effect.sync(() => {
      zotero.drops += 1;
    }),
  });
  const services = Layer.mergeAll(zoteroStorage, credentialStore, zoteroSync);
  const run = <A>(
    effect: Effect.Effect<A, never, Layer.Success<typeof services>>,
  ) =>
    Effect.runFork(
      effect.pipe(Effect.provide(services), Effect.provide(logging)),
    );
  return {
    zotero,
    /** Uses ZotLit Cloud, and closes the pane while Zotero saves the password. */
    useAndClose: async (line: "production" | "beta", login: WebdavLogin) => {
      const change = run(useCloudFileSync(line, login, NAME));
      change.interruptUnsafe();
      await Effect.runPromise(Fiber.await(change));
    },
    use: (line: "production" | "beta", login: WebdavLogin) =>
      Effect.runPromise(Fiber.join(run(useCloudFileSync(line, login, NAME)))),
    stop: () => Effect.runPromise(Fiber.join(run(stopCloudFileSync))),
    state: () =>
      Effect.runSync(readFileSyncState.pipe(Effect.provide(services))),
  };
}

const logs: LogRecord[] = [];
let capture: Disposable;
const logging = Effect.runSync(Effect.scoped(Layer.build(layerZoteroLog)));
beforeAll(() => {
  capture = replaceLogSink((record) => logs.push(record));
});
afterAll(() => {
  capture[Symbol.dispose]();
});
beforeEach(() => {
  logs.length = 0;
});

describe("storageAddress", () => {
  it("gives Zotero's scheme and url without the scheme", () => {
    expect(storageAddress("https://storage-beta.zotlit.com")).toEqual({
      scheme: "https",
      url: "storage-beta.zotlit.com",
    });
    expect(storageAddress("http://127.0.0.1:8896")).toEqual({
      scheme: "http",
      url: "127.0.0.1:8896",
    });
  });
});

describe("using ZotLit Cloud for file sync", () => {
  it("replaces Zotero storage with the WebDAV server of the line and records what was there", async () => {
    const { zotero, use, state } = fakeZotero(ZOTERO_STORAGE, {});

    await use("beta", OURS);

    expect(zotero.settings).toEqual({
      enabled: true,
      protocol: "webdav",
      scheme: "https",
      url: "storage-beta.zotlit.com",
      username: "wd_ours",
      verified: false,
    });
    expect(zotero.logins).toEqual({ wd_ours: PASSWORD });
    expect(JSON.parse(zotero.record)).toEqual({
      line: "beta",
      credentialName: NAME,
      username: "wd_ours",
      prior: ZOTERO_STORAGE,
    });
    expect(zotero.resets).toBe(1);
    expect(state()).toMatchObject({ _tag: "InUse" });
  });

  it("keeps the login of the researcher's own WebDAV server and records its settings", async () => {
    const { zotero, use } = fakeZotero(OWN_WEBDAV, { researcher: "theirs" });

    await use("production", OURS);

    expect(zotero.logins).toEqual({ researcher: "theirs", wd_ours: PASSWORD });
    expect(zotero.settings.url).toBe("storage.zotlit.com");
    expect(JSON.parse(zotero.record)).toMatchObject({ prior: OWN_WEBDAV });
    expect(zotero.resets).toBe(1);
    expect(zotero.drops).toBe(1);
  });

  it("changes nothing and says so when Zotero does not save the password", async () => {
    const { zotero, use } = fakeZotero(
      OWN_WEBDAV,
      { researcher: "theirs" },
      { refusesLogins: true },
    );

    expect(await use("beta", OURS)).toBe("password-not-saved");

    expect(zotero.settings).toEqual({ ...OWN_WEBDAV, verified: true });
    expect(zotero.writes).toEqual([]);
    expect(zotero.record).toBe("");
    expect(zotero.logins).toEqual({ researcher: "theirs" });
    expect(JSON.stringify(logs)).not.toContain(PASSWORD);
  });

  it("changes Zotero to the end when the pane closes while Zotero saves the password", async () => {
    const { zotero, useAndClose, state } = fakeZotero(ZOTERO_STORAGE, {});

    await useAndClose("beta", OURS);

    expect(zotero.logins).toEqual({ wd_ours: PASSWORD });
    expect(state()).toMatchObject({ _tag: "InUse" });
  });

  it("replaces its earlier login when it is used again after a change by hand", async () => {
    const { zotero, use } = fakeZotero(ZOTERO_STORAGE, {});
    await use("beta", OURS);
    Object.assign(zotero.settings, OWN_WEBDAV);
    zotero.logins.researcher = "theirs";

    expect(
      await use("beta", {
        username: "wd_second",
        password: Redacted.make("pw-second-secret"),
      }),
    ).toBe("in-use");

    expect(zotero.logins).toEqual({
      researcher: "theirs",
      wd_second: "pw-second-secret",
    });
    expect(JSON.parse(zotero.record)).toMatchObject({ prior: OWN_WEBDAV });
  });

  it("resets the sync states only when the protocol or the url changes", async () => {
    const sameServer = {
      ...OWN_WEBDAV,
      url: "storage-beta.zotlit.com",
      username: "wd_typed_by_hand",
    };
    const { zotero, use, stop } = fakeZotero(sameServer, {});

    await use("beta", OURS);
    await stop();

    expect(zotero.resets).toBe(0);
    expect(zotero.settings).toMatchObject(sameServer);
  });
});

describe("stopping ZotLit Cloud file sync", () => {
  it("gives back the prior settings exactly and removes only its own login", async () => {
    const { zotero, use, stop } = fakeZotero(OWN_WEBDAV, {
      researcher: "theirs",
    });
    await use("beta", OURS);

    await stop();

    expect(zotero.settings).toEqual({ ...OWN_WEBDAV, verified: false });
    expect(zotero.logins).toEqual({ researcher: "theirs" });
    expect(zotero.record).toBe("");
    expect(zotero.resets).toBe(2);
  });

  it("writes no setting after the researcher changed the settings, and still removes its login and record", async () => {
    const { zotero, use, stop, state } = fakeZotero(ZOTERO_STORAGE, {});
    await use("beta", OURS);
    Object.assign(zotero.settings, { url: "dav.example.org" });
    state();
    const writes = zotero.writes.length;

    await stop();

    expect(zotero.writes).toHaveLength(writes);
    expect(zotero.settings.url).toBe("dav.example.org");
    expect(zotero.logins).toEqual({});
    expect(zotero.record).toBe("");
  });
});

describe("the file sync state", () => {
  it("reads Zotero storage, paused sync and an empty WebDAV server as off", () => {
    expect(fileSyncState(undefined, ZOTERO_STORAGE)._tag).toBe("Off");
    expect(
      fileSyncState(undefined, { ...OWN_WEBDAV, enabled: false })._tag,
    ).toBe("Off");
    expect(fileSyncState(undefined, { ...OWN_WEBDAV, url: "" })._tag).toBe(
      "Off",
    );
  });

  it("names another WebDAV server with its scheme", () => {
    expect(fileSyncState(undefined, OWN_WEBDAV)).toEqual({
      _tag: "OtherServer",
      server: "https://dav.example.org/remote.php/dav",
    });
  });

  it("keeps its login and record while the researcher has changed the settings by hand, and is in use again after they change back", async () => {
    const { zotero, use, state } = fakeZotero(ZOTERO_STORAGE, {});
    await use("beta", OURS);
    Object.assign(zotero.settings, { protocol: "zotero" });

    expect(state()._tag).toBe("Off");
    expect(zotero.logins).toEqual({ wd_ours: PASSWORD });
    expect(zotero.record).not.toBe("");

    Object.assign(zotero.settings, { protocol: "webdav" });
    expect(state()._tag).toBe("InUse");
  });

  it("is still in use while the researcher pauses file sync in Zotero, so the password stays", async () => {
    const { zotero, use, state } = fakeZotero(ZOTERO_STORAGE, {});
    await use("beta", OURS);
    Object.assign(zotero.settings, { enabled: false });

    expect(state()).toMatchObject({ _tag: "InUse", enabled: false });
  });
});

describe("secrets", () => {
  it("keeps the password out of the record and the log records", async () => {
    const { zotero, use, stop } = fakeZotero(OWN_WEBDAV, {});
    await use("beta", OURS);
    const record = zotero.record;
    await stop();

    expect(record).not.toContain(PASSWORD);
    expect(logs.length).toBeGreaterThan(0);
    expect(JSON.stringify(logs)).not.toContain(PASSWORD);
  });
});

it.each([ZOTERO_STORAGE, OWN_WEBDAV])(
  "restores a pending account check over $protocol settings",
  (settings) => {
    const { zotero, state } = fakeZotero(settings, {});
    const idle = initialFlow(state());
    zotero.nameToCheck = NAME;
    const reopened = initialFlow(state());
    expect(reopened).toEqual({
      _tag: "Failed",
      reason: "mint-unknown",
      credentialName: NAME,
    });
    expect(refreshedFlow(idle, state())).toEqual(reopened);
    expect(step(reopened, { _tag: "Start", otherServer: undefined })).toBe(
      reopened,
    );
    zotero.nameToCheck = undefined;
    expect(refreshedFlow(reopened, state())).toEqual(idle);
    expect(zotero.settings).toEqual({ ...settings, verified: true });
  },
);
