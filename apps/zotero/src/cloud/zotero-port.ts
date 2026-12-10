import type { ZoteroStoragePrefKey } from "#prefs/index.ts";
import { Redacted } from "effect";

import type { ZoteroFileSyncPort } from "./file-sync.ts";

import { prefs, zoteroStoragePrefs } from "#prefs/index.ts";

const LOGIN_ORIGIN = "chrome://zotero";
const LOGIN_REALM = "Zotero Storage Server";
const RECORD_PREF = "extensions.zotlit.cloud-file-sync";

const PATCH_KEYS = [
  "enabled",
  "protocol",
  "scheme",
  "url",
  "username",
  "verified",
] as const;

const sync = (): ZoteroSync => Zotero.Sync as ZoteroSync;

async function realmLogins(): Promise<nsILoginInfo[]> {
  return (await Services.logins.searchLoginsAsync({
    origin: LOGIN_ORIGIN,
    httpRealm: LOGIN_REALM,
  })) as nsILoginInfo[];
}

async function removeLogin(username: string): Promise<void> {
  for (const login of await realmLogins()) {
    if (login.username === username) Services.logins.removeLogin(login);
  }
}

function text(key: ZoteroStoragePrefKey): string {
  const value = zoteroStoragePrefs.get(key);
  return typeof value === "string" ? value : "";
}

export const zoteroFileSyncPort: ZoteroFileSyncPort = {
  read: () => ({
    enabled: zoteroStoragePrefs.get("sync.storage.enabled") === true,
    protocol: text("sync.storage.protocol") === "webdav" ? "webdav" : "zotero",
    scheme: text("sync.storage.scheme") === "http" ? "http" : "https",
    url: text("sync.storage.url"),
    username: text("sync.storage.username"),
  }),
  write(patch) {
    for (const key of PATCH_KEYS) {
      const value = patch[key];
      if (value !== undefined)
        zoteroStoragePrefs.set(`sync.storage.${key}`, value);
    }
  },
  readRecord: () => prefs.get<string>(RECORD_PREF) ?? "",
  saveRecord: (json) => prefs.set(RECORD_PREF, json),
  async addLogin(login) {
    await removeLogin(login.username);
    const LoginInfo = Components.Constructor(
      "@mozilla.org/login-manager/loginInfo;1",
      Ci.nsILoginInfo,
      "init",
    );
    await Services.logins.addLoginAsync(
      new LoginInfo(
        LOGIN_ORIGIN,
        null,
        LOGIN_REALM,
        login.username,
        Redacted.value(login.password),
        "",
        "",
      ),
    );
  },
  removeLogin,
  async readPassword(username) {
    const login = (await realmLogins()).find((l) => l.username === username);
    return login ? Redacted.make(login.password) : undefined;
  },
  resetSyncStates: () =>
    sync().Storage.Local.resetAllSyncStates(Zotero.Libraries.userLibraryID),
  dropController() {
    sync().Runner.getStorageController("webdav").clearCachedCredentials();
    sync().Runner.resetStorageController("webdav");
  },
  async verify(window) {
    const controller = sync().Runner.getStorageController("webdav");
    try {
      await controller.checkServer();
      return true;
    } catch (error) {
      return controller.handleVerificationError(error, window);
    }
  },
};
