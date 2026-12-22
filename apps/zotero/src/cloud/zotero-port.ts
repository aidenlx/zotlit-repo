import type { ZoteroStoragePrefKey } from "#prefs/index.ts";
import { Redacted } from "effect";

import type { ZoteroFileSyncPort } from "./file-sync.ts";

import { prefs, zoteroStoragePrefs } from "#prefs/index.ts";

const LOGIN_ORIGIN = "chrome://zotero";
// Zotero 10 keeps the password in the encrypted realm and copies a password
// of the plaintext realm of Zotero 9 into it, so a removal covers both.
const LOGIN_REALM = "Zotero Storage Server";
const ENCRYPTED_REALM = "Zotero Storage Server (encrypted)";
const ACCOUNT_CHECK_PREF = "extensions.zotlit.cloud-account-check";
const RECORD_PREF = "extensions.zotlit.cloud-file-sync";

const PATCH_KEYS = [
  "enabled",
  "protocol",
  "scheme",
  "url",
  "username",
  "verified",
] as const;

const sync = (): ZoteroSync => Zotero.Sync;

async function realmLogins(realm: string): Promise<nsILoginInfo[]> {
  return await Services.logins.searchLoginsAsync({
    origin: LOGIN_ORIGIN,
    httpRealm: realm,
  });
}

// Firefox 140 of Zotero 9 and 10 has only removeLogin, and Firefox 153 of
// Zotero 11 has only removeLoginAsync.
async function removeStoredLogin(login: nsILoginInfo): Promise<void> {
  const { logins } = Services;
  if (logins.removeLoginAsync) await logins.removeLoginAsync(login);
  else logins.removeLogin?.(login);
}

async function removeLogin(username: string): Promise<void> {
  for (const realm of [LOGIN_REALM, ENCRYPTED_REALM]) {
    for (const login of await realmLogins(realm)) {
      if (login.username === username) await removeStoredLogin(login);
    }
  }
}

function text(key: ZoteroStoragePrefKey): string {
  const value = zoteroStoragePrefs.get(key);
  return typeof value === "string" ? value : "";
}

// Zotero's Sync pane draws the file sync settings only when it loads. When it
// is open beside the ZotLit pane, draw it again after a write.
export async function redrawZoteroFileSync(window: Window): Promise<void> {
  const pane = window.Zotero_Preferences?.Sync;
  if (!pane) return;
  pane.storeLastStorageSettings();
  await pane.updateStorageSettingsUI();
  const password = window.document.getElementById(
    "storage-password",
  ) as HTMLInputElement | null;
  if (password) {
    password.value = await sync()
      .Runner.getStorageController("webdav")
      .getPassword();
  }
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
  accountCheckPending: () => prefs.get<boolean>(ACCOUNT_CHECK_PREF) === true,
  setAccountCheckPending: (value) => prefs.set(ACCOUNT_CHECK_PREF, value),
  readRecord: () => prefs.get<string>(RECORD_PREF) ?? "",
  saveRecord: (json) => prefs.set(RECORD_PREF, json),
  async addLogin(login) {
    await removeLogin(login.username);
    const store = Zotero.OSKeyStore;
    const password = Redacted.value(login.password);
    const LoginInfo = Components.Constructor(
      "@mozilla.org/login-manager/loginInfo;1",
      Ci.nsILoginInfo,
      "init",
    );
    await Services.logins.addLoginAsync(
      new LoginInfo(
        LOGIN_ORIGIN,
        null,
        store ? ENCRYPTED_REALM : LOGIN_REALM,
        login.username,
        store ? await store.encrypt(password) : password,
        "",
        "",
      ),
    );
  },
  removeLogin,
  async readPassword(username) {
    if (zoteroStoragePrefs.get("sync.storage.username") !== username)
      return undefined;
    const password = await sync()
      .Runner.getStorageController("webdav")
      .getPassword();
    return password ? Redacted.make(password) : undefined;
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
