import { Context, Effect, Layer, Option, Schema } from "effect";

import { ZoteroPrefs } from "#kit/prefs.ts";
import { CompanionPrefs } from "#prefs/index.ts";

const ACCOUNT_CHECK_PREF = "extensions.zotlit.cloud-account-check";
const RECORD_PREF = "extensions.zotlit.cloud-file-sync";

const SETTING_KEYS = [
  "enabled",
  "protocol",
  "scheme",
  "url",
  "username",
  "verified",
] as const;

export const ZoteroFileSync = Schema.Struct({
  enabled: Schema.Boolean,
  protocol: Schema.Literals(["zotero", "webdav"]),
  scheme: Schema.Literals(["http", "https"]),
  // host[:port][/path], as Zotero stores it: no scheme, no trailing /zotero.
  url: Schema.String,
  username: Schema.String,
});
export type ZoteroFileSync = typeof ZoteroFileSync.Type;

export const FileSyncRecord = Schema.Struct({
  line: Schema.Literals(["production", "beta", "development"]),
  username: Schema.String,
  prior: ZoteroFileSync,
});
export type FileSyncRecord = typeof FileSyncRecord.Type;

export interface UnverifiedFileSync extends ZoteroFileSync {
  readonly verified: false;
}

const decodeRecordJson = Schema.decodeUnknownOption(
  Schema.fromJsonString(FileSyncRecord),
);

export function decodeRecord(json: string): FileSyncRecord | undefined {
  return json === ""
    ? undefined
    : Option.getOrUndefined(decodeRecordJson(json));
}

export function encodeRecord(record: FileSyncRecord): string {
  return JSON.stringify(record);
}

/** The file sync settings of Zotero, and what ZotLit keeps about its use of them. */
export class ZoteroStorage extends Context.Service<
  ZoteroStorage,
  {
    readonly settings: Effect.Effect<ZoteroFileSync>;
    readonly write: (settings: UnverifiedFileSync) => Effect.Effect<void>;
    readonly record: Effect.Effect<FileSyncRecord | undefined>;
    readonly saveRecord: (
      record: FileSyncRecord | undefined,
    ) => Effect.Effect<void>;
    readonly accountCheckPending: Effect.Effect<boolean>;
    readonly setAccountCheckPending: (value: boolean) => Effect.Effect<void>;
  }
>()("zotlit/zotero/ZoteroStorage") {}

export const layerZoteroStorage = Layer.effect(
  ZoteroStorage,
  Effect.gen(function* () {
    const zotero = yield* ZoteroPrefs;
    const own = yield* CompanionPrefs;
    const setting = (key: (typeof SETTING_KEYS)[number]) =>
      zotero.get(`sync.storage.${key}`, false);
    const text = (key: "url" | "username") =>
      Effect.map(setting(key), (value) =>
        typeof value === "string" ? value : "",
      );
    return ZoteroStorage.of({
      settings: Effect.gen(function* () {
        return {
          enabled: (yield* setting("enabled")) === true,
          protocol:
            (yield* setting("protocol")) === "webdav" ? "webdav" : "zotero",
          scheme: (yield* setting("scheme")) === "http" ? "http" : "https",
          url: yield* text("url"),
          username: yield* text("username"),
        };
      }),
      write: Effect.fnUntraced(function* (settings: UnverifiedFileSync) {
        for (const key of SETTING_KEYS)
          yield* zotero.set(`sync.storage.${key}`, settings[key], false);
      }),
      record: Effect.map(own.get(RECORD_PREF), (json) =>
        typeof json === "string" ? decodeRecord(json) : undefined,
      ),
      saveRecord: Effect.fnUntraced(function* (record) {
        yield* own.set(RECORD_PREF, record ? encodeRecord(record) : "");
      }),
      accountCheckPending: Effect.map(
        own.get(ACCOUNT_CHECK_PREF),
        (value) => value === true,
      ),
      setAccountCheckPending: Effect.fnUntraced(function* (value) {
        yield* own.set(ACCOUNT_CHECK_PREF, value);
      }),
    });
  }),
);
