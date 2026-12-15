import { describe, expect, it } from "@effect/vitest";
import { Effect, Layer, Redacted } from "effect";
import type { App } from "obsidian";

import { ObsidianApp } from "@zotlit/obsidian-kit/obsidian-app.ts";
import { layerDeviceStorageFrom } from "@zotlit/obsidian-kit/obsidian-device-storage.ts";
import { captureLogRecords } from "@zotlit/plugin-kernel/__fixtures__/log-capture.ts";
import { stubService } from "@zotlit/plugin-kernel/__fixtures__/service-stub.ts";

import {
  layerWebDavAccount,
  WEBDAV_KEYS,
  WebDavAccount,
} from "./webdav-account.ts";

const accountOf = (
  device: Map<string, unknown>,
  secrets: Pick<ReadonlyMap<string, string>, "get">,
) =>
  layerWebDavAccount.pipe(
    Layer.provide([
      layerDeviceStorageFrom({
        loadLocalStorage: (key) => device.get(key) ?? null,
        saveLocalStorage: (key, value) => {
          if (value) device.set(key, value);
          else device.delete(key);
        },
        keys: () => [...device.keys()],
      }),
      Layer.succeed(
        ObsidianApp,
        stubService<App>("App", {
          secretStorage: stubService<App["secretStorage"]>("SecretStorage", {
            getSecret: (name) => secrets.get(name) ?? null,
          }),
        }),
      ),
    ]),
  );

describe("WebDavAccount", () => {
  it.effect(
    "is ready once the address reads as a WebDAV address and the user name and password are there, and names what is missing until then",
    () =>
      Effect.gen(function* () {
        const device = new Map<string, unknown>();
        const secrets = new Map([["dav-password", "s3cret pass"]]);
        const readiness = Effect.flatMap(
          WebDavAccount,
          ({ readiness: r }) => r,
        ).pipe(
          Effect.map((r) =>
            r.kind === "ready"
              ? {
                  root: r.access.root,
                  user: Redacted.value(r.access.user),
                  password: Redacted.value(r.access.password),
                }
              : r,
          ),
          Effect.provide(accountOf(device, secrets)),
        );
        const enter = (setting: keyof typeof WEBDAV_KEYS, value: string) =>
          Effect.flatMap(WebDavAccount, (account) =>
            account.enter(setting, value),
          ).pipe(Effect.provide(accountOf(device, secrets)));
        const none = yield* readiness;
        yield* enter("address", "dav.example.org/dav");
        yield* enter("user", " reader ");
        yield* enter("password", "no-such-secret");
        const notYet = yield* readiness;
        yield* enter("address", "https://dav.example.org/dav/");
        yield* enter("password", "dav-password");
        const ready = yield* readiness;
        yield* enter("user", "  ");
        expect({
          none,
          notYet,
          ready,
          user: device.has(WEBDAV_KEYS.user),
        }).toEqual({
          none: { kind: "setup", missing: ["address", "user", "password"] },
          notYet: { kind: "setup", missing: ["address", "password"] },
          ready: {
            root: "https://dav.example.org/dav/zotero/",
            user: "reader",
            password: "s3cret pass",
          },
          user: false,
        });
      }),
  );

  it.effect(
    "names the password as missing when its secret is not in the keychain or is empty",
    () =>
      Effect.gen(function* () {
        const device = new Map<string, unknown>([
          [WEBDAV_KEYS.address, "https://dav.example.org/dav"],
          [WEBDAV_KEYS.user, "reader"],
        ]);
        const readiness = (secrets: ReadonlyMap<string, string>) =>
          Effect.flatMap(WebDavAccount, ({ readiness: r }) => r).pipe(
            Effect.provide(accountOf(device, secrets)),
          );
        const none = yield* readiness(new Map());
        device.set(WEBDAV_KEYS.password, "dav-password");
        const gone = yield* readiness(new Map());
        const empty = yield* readiness(new Map([["dav-password", ""]]));
        const missing = { kind: "setup", missing: ["password"] };
        expect({ none, gone, empty }).toEqual({
          none: missing,
          gone: missing,
          empty: missing,
        });
      }),
  );

  it.effect(
    "keeps the spaces of a password, and names the password as missing with a warning when the keychain cannot be read",
    () =>
      Effect.gen(function* () {
        using logs = captureLogRecords();
        const device = new Map<string, unknown>([
          [WEBDAV_KEYS.address, "https://dav.example.org/dav"],
          [WEBDAV_KEYS.user, "reader"],
          [WEBDAV_KEYS.password, "dav-password"],
        ]);
        const readiness = (secrets: Pick<ReadonlyMap<string, string>, "get">) =>
          Effect.flatMap(WebDavAccount, ({ readiness: r }) => r).pipe(
            Effect.provide(accountOf(device, secrets)),
          );
        const spaces = yield* readiness(new Map([["dav-password", "  "]]));
        const locked = yield* readiness({
          get: () => {
            throw new Error("The keychain is locked");
          },
        });
        expect(
          spaces.kind === "ready" && Redacted.value(spaces.access.password),
        ).toBe("  ");
        expect(locked).toEqual({ kind: "setup", missing: ["password"] });
        expect(
          logs.records.map(({ level, text }) => ({ level, text })),
        ).toEqual([
          { level: "warning", text: "Obsidian's keychain refused to answer" },
        ]);
      }),
  );
});
