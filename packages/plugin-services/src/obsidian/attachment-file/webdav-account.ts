import type {
  WebDavAccess,
  WebDavSetting,
} from "#core/attachment-file/webdav.ts";
import { Context, Effect, Equal, Layer, Redacted, Schema } from "effect";

import { ObsidianApp } from "@zotlit/obsidian-kit/obsidian-app.ts";
import type { DeviceStorageError } from "@zotlit/obsidian-kit/obsidian-device-storage.ts";
import { DeviceStorage } from "@zotlit/obsidian-kit/obsidian-device-storage.ts";

import { webDavAddressOf } from "#core/attachment-file/webdav.ts";

export const WEBDAV_KEYS = {
  address: "zotlit-webdav-address",
  user: "zotlit-webdav-user",
  password: "zotlit-webdav-password-secret",
} as const satisfies Record<WebDavSetting, string>;

export type WebDavReadiness =
  | { readonly kind: "ready"; readonly access: WebDavAccess }
  | { readonly kind: "setup"; readonly missing: readonly WebDavSetting[] };

export interface WebDavAccountShape {
  /** The value of a setting as the user entered it; for the password, its secret's name. */
  entered(setting: WebDavSetting): Effect.Effect<string>;
  enter(
    setting: WebDavSetting,
    value: string,
  ): Effect.Effect<void, DeviceStorageError>;
  /** An address that does not read as a WebDAV address counts as missing. */
  readonly readiness: Effect.Effect<WebDavReadiness>;
}

class KeychainUnreadable extends Schema.TaggedError<
  KeychainUnreadable,
  { readonly brand: unique symbol }
>()("KeychainUnreadable", { cause: Schema.Defect() }) {}

const NO_PASSWORD = Redacted.make("");

export class WebDavAccount extends Context.Service<
  WebDavAccount,
  WebDavAccountShape
>()("zotlit/attachment-file/WebDavAccount") {}

export const layerWebDavAccount = Layer.effect(
  WebDavAccount,
  Effect.gen(function* () {
    const device = yield* DeviceStorage;
    const { secretStorage } = yield* ObsidianApp;
    const entered = Effect.fn("WebDavAccount.entered")(
      (setting: WebDavSetting) =>
        device.load(WEBDAV_KEYS[setting]).pipe(
          Effect.map((value) => (typeof value === "string" ? value : "")),
          Effect.catch((error) =>
            Effect.as(
              Effect.logWarning("A WebDAV setting was not read", error),
              "",
            ),
          ),
        ),
    );
    const password = Effect.flatMap(entered("password"), (name) =>
      name === ""
        ? Effect.succeed(null)
        : Effect.try({
            try: () => Redacted.make(secretStorage.getSecret(name) ?? ""),
            catch: (cause) => KeychainUnreadable.make({ cause }),
          }).pipe(
            Effect.map((secret) =>
              Equal.equals(secret, NO_PASSWORD) ? null : secret,
            ),
            Effect.catch(() =>
              Effect.as(
                Effect.logWarning("Obsidian's keychain refused to answer"),
                null,
              ),
            ),
          ),
    );
    const readiness = Effect.gen(function* () {
      const entry = yield* entered("address");
      const address = webDavAddressOf(entry);
      const user = (yield* entered("user")).trim();
      const secret = yield* password;
      if (address.kind === "root" && user !== "" && secret !== null)
        return {
          kind: "ready",
          access: {
            root: address.root,
            user: Redacted.make(user),
            password: secret,
          },
        } satisfies WebDavReadiness;
      const missing: WebDavSetting[] = [];
      if (address.kind !== "root") missing.push("address");
      if (user === "") missing.push("user");
      if (secret === null) missing.push("password");
      return { kind: "setup", missing } satisfies WebDavReadiness;
    }).pipe(Effect.withSpan("WebDavAccount.readiness"));
    return WebDavAccount.of({
      entered,
      enter: Effect.fn("WebDavAccount.enter")(
        (setting: WebDavSetting, value: string) =>
          device.save(WEBDAV_KEYS[setting], value.trim() === "" ? null : value),
      ),
      readiness,
    });
  }),
);
