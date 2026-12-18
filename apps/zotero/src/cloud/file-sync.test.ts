import type { LogRecord } from "@logtape/logtape";
import { configure, reset } from "@logtape/logtape";
import { Redacted } from "effect";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { initialFlow, refreshedFlow, step } from "./device-flow.ts";
import type {
  FileSyncPatch,
  WebdavLogin,
  ZoteroFileSync,
  ZoteroFileSyncPort,
} from "./file-sync.ts";
import {
  fileSyncState,
  readFileSyncState,
  stopCloudFileSync,
  storageAddress,
  useCloudFileSync,
} from "./file-sync.ts";

const PASSWORD = "pw-4f9c1e7a-secret";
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
    pending: false,
    writes: [] as FileSyncPatch[],
    resets: 0,
    drops: 0,
  };
  const port: ZoteroFileSyncPort = {
    read: () => {
      const { verified: _, ...rest } = zotero.settings;
      return rest;
    },
    write(patch) {
      zotero.writes.push(patch);
      Object.assign(zotero.settings, patch);
    },
    readRecord: () => zotero.record,
    accountCheckPending: () => zotero.pending,
    setAccountCheckPending(value) {
      zotero.pending = value;
    },
    saveRecord(json) {
      zotero.record = json;
    },
    async addLogin(login) {
      if (refusesLogins) throw new Error("User canceled OS unlock entry");
      zotero.logins[login.username] = Redacted.value(login.password);
    },
    async removeLogin(username) {
      delete zotero.logins[username];
    },
    async readPassword(username) {
      const password = zotero.logins[username];
      return password === undefined ? undefined : Redacted.make(password);
    },
    async resetSyncStates() {
      zotero.resets += 1;
    },
    dropController() {
      zotero.drops += 1;
    },
    verify: async () => true,
  };
  return { zotero, port };
}

const logs: LogRecord[] = [];
beforeAll(async () => {
  await configure({
    reset: true,
    sinks: { memory: (record) => logs.push(record) },
    loggers: [
      { category: "zotlit", lowestLevel: "trace", sinks: ["memory"] },
      { category: ["logtape", "meta"], lowestLevel: "warning", sinks: [] },
    ],
  });
});
afterAll(async () => {
  await reset();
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
    const { zotero, port } = fakeZotero(ZOTERO_STORAGE, {});

    await useCloudFileSync(port, "beta", OURS);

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
      username: "wd_ours",
      prior: ZOTERO_STORAGE,
    });
    expect(zotero.resets).toBe(1);
    expect(readFileSyncState(port)).toMatchObject({ _tag: "InUse" });
  });

  it("keeps the login of the researcher's own WebDAV server and records its settings", async () => {
    const { zotero, port } = fakeZotero(OWN_WEBDAV, { researcher: "theirs" });

    await useCloudFileSync(port, "production", OURS);

    expect(zotero.logins).toEqual({ researcher: "theirs", wd_ours: PASSWORD });
    expect(zotero.settings.url).toBe("storage.zotlit.com");
    expect(JSON.parse(zotero.record)).toMatchObject({ prior: OWN_WEBDAV });
    expect(zotero.resets).toBe(1);
    expect(zotero.drops).toBe(1);
  });

  it("changes nothing and says so when Zotero does not save the password", async () => {
    const { zotero, port } = fakeZotero(
      OWN_WEBDAV,
      { researcher: "theirs" },
      { refusesLogins: true },
    );

    expect(await useCloudFileSync(port, "beta", OURS)).toBe(
      "password-not-saved",
    );

    expect(zotero.settings).toEqual({ ...OWN_WEBDAV, verified: true });
    expect(zotero.writes).toEqual([]);
    expect(zotero.record).toBe("");
    expect(zotero.logins).toEqual({ researcher: "theirs" });
    expect(JSON.stringify(logs)).not.toContain(PASSWORD);
  });

  it("replaces its earlier login when it is used again after a change by hand", async () => {
    const { zotero, port } = fakeZotero(ZOTERO_STORAGE, {});
    await useCloudFileSync(port, "beta", OURS);
    Object.assign(zotero.settings, OWN_WEBDAV);
    zotero.logins.researcher = "theirs";

    expect(
      await useCloudFileSync(port, "beta", {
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
    const { zotero, port } = fakeZotero(sameServer, {});

    await useCloudFileSync(port, "beta", OURS);
    await stopCloudFileSync(port);

    expect(zotero.resets).toBe(0);
    expect(zotero.settings).toMatchObject(sameServer);
  });
});

describe("stopping ZotLit Cloud file sync", () => {
  it("gives back the prior settings exactly and removes only its own login", async () => {
    const { zotero, port } = fakeZotero(OWN_WEBDAV, { researcher: "theirs" });
    await useCloudFileSync(port, "beta", OURS);

    await stopCloudFileSync(port);

    expect(zotero.settings).toEqual({ ...OWN_WEBDAV, verified: false });
    expect(zotero.logins).toEqual({ researcher: "theirs" });
    expect(zotero.record).toBe("");
    expect(zotero.resets).toBe(2);
  });

  it("writes no setting after the researcher changed the settings, and still removes its login and record", async () => {
    const { zotero, port } = fakeZotero(ZOTERO_STORAGE, {});
    await useCloudFileSync(port, "beta", OURS);
    Object.assign(zotero.settings, { url: "dav.example.org" });
    readFileSyncState(port);
    const writes = zotero.writes.length;

    await stopCloudFileSync(port);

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
    const { zotero, port } = fakeZotero(ZOTERO_STORAGE, {});
    await useCloudFileSync(port, "beta", OURS);
    Object.assign(zotero.settings, { protocol: "zotero" });

    expect(readFileSyncState(port)._tag).toBe("Off");
    expect(zotero.logins).toEqual({ wd_ours: PASSWORD });
    expect(zotero.record).not.toBe("");

    Object.assign(zotero.settings, { protocol: "webdav" });
    expect(readFileSyncState(port)._tag).toBe("InUse");
  });

  it("is still in use while the researcher pauses file sync in Zotero, so the password stays", async () => {
    const { zotero, port } = fakeZotero(ZOTERO_STORAGE, {});
    await useCloudFileSync(port, "beta", OURS);
    Object.assign(zotero.settings, { enabled: false });

    expect(readFileSyncState(port)._tag).toBe("InUse");
  });
});

describe("secrets", () => {
  it("keeps the password out of the record and the log records", async () => {
    const { zotero, port } = fakeZotero(OWN_WEBDAV, {});
    await useCloudFileSync(port, "beta", OURS);
    const record = zotero.record;
    await stopCloudFileSync(port);

    expect(record).not.toContain(PASSWORD);
    expect(logs.length).toBeGreaterThan(0);
    expect(JSON.stringify(logs)).not.toContain(PASSWORD);
  });
});

it.each([ZOTERO_STORAGE, OWN_WEBDAV])(
  "restores a pending account check over $protocol settings",
  (settings) => {
    const { port } = fakeZotero(settings, {});
    const idle = initialFlow(readFileSyncState(port));
    port.setAccountCheckPending(true);
    const reopened = initialFlow(readFileSyncState(port));
    expect(reopened).toEqual({ _tag: "Failed", reason: "mint-unknown" });
    expect(refreshedFlow(idle, readFileSyncState(port))).toEqual(reopened);
    expect(step(reopened, { _tag: "Start", otherServer: undefined })).toBe(
      reopened,
    );
    port.setAccountCheckPending(false);
    expect(refreshedFlow(reopened, readFileSyncState(port))).toEqual(idle);
    expect(port.read()).toEqual(settings);
  },
);
