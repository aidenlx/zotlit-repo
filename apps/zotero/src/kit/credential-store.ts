import { Context, Effect, Layer, Redacted, Schema } from "effect";

const LOGIN_ORIGIN = "chrome://zotero";
// Zotero 10 keeps the password in the encrypted realm and copies a password
// of the plaintext realm of Zotero 9 into it, so a removal covers both.
const LOGIN_REALM = "Zotero Storage Server";
const ENCRYPTED_REALM = "Zotero Storage Server (encrypted)";

export interface WebdavLogin {
  readonly username: string;
  readonly password: Redacted.Redacted<string>;
}

export class LoginNotSaved extends Schema.TaggedError<
  LoginNotSaved,
  { readonly brand: unique symbol }
>()("LoginNotSaved", { cause: Schema.Defect() }) {}

/** The WebDAV logins of Zotero's file sync in the login manager. */
export class CredentialStore extends Context.Service<
  CredentialStore,
  {
    readonly save: (login: WebdavLogin) => Effect.Effect<void, LoginNotSaved>;
    readonly remove: (username: string) => Effect.Effect<void>;
  }
>()("zotlit/zotero/CredentialStore") {}

async function removeLogin(username: string): Promise<void> {
  const { logins } = Services;
  for (const httpRealm of [LOGIN_REALM, ENCRYPTED_REALM]) {
    const stored = await logins.searchLoginsAsync({
      origin: LOGIN_ORIGIN,
      httpRealm,
    });
    for (const login of stored) {
      if (login.username !== username) continue;
      if (logins.removeLoginAsync) await logins.removeLoginAsync(login);
      else logins.removeLogin?.(login);
    }
  }
}

async function saveLogin(login: WebdavLogin): Promise<void> {
  await removeLogin(login.username);
  // Zotero 9 has no OSKeyStore.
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
}

export const layerCredentialStore = Layer.succeed(CredentialStore, {
  save: Effect.fnUntraced(function* (login: WebdavLogin) {
    yield* Effect.tryPromise({
      try: () => saveLogin(login),
      catch: (cause) => LoginNotSaved.make({ cause }),
    });
  }),
  remove: Effect.fnUntraced(function* (username: string) {
    yield* Effect.promise(() => removeLogin(username));
  }),
});
