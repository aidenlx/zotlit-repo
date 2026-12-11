import { Context, Effect, Layer, Option } from "effect";
import { HttpClient } from "effect/http";

import {
  cloudSource,
  layerFileHttpClient,
  openCloudFile,
} from "@zotlit/account/core/file-source.ts";
import type { AccountFiles } from "@zotlit/account/core/files.ts";
import { CloudFiles } from "@zotlit/account/obsidian/cloud-files.ts";
import { AccountPlan } from "@zotlit/obsidian-kit/account-plan.ts";
import { requestUrlHttpClient } from "@zotlit/obsidian-kit/http-client.ts";
import type {
  AttachmentRef,
  FileSyncSource,
  RangedFileSyncSource,
  WholeFileSyncSource,
} from "@zotlit/plugin-services/core/attachment-file/file-sync.ts";
import { defaultFileSyncSource } from "@zotlit/plugin-services/core/attachment-file/file-sync.ts";
import type { WebDav } from "@zotlit/plugin-services/core/attachment-file/webdav.ts";
import { makeWebDav } from "@zotlit/plugin-services/core/attachment-file/webdav.ts";
import type {
  ZoteroLibraryRef,
  ZoteroStorage,
  ZoteroStorageTransport,
} from "@zotlit/plugin-services/core/attachment-file/zotero-storage.ts";
import { makeZoteroStorage } from "@zotlit/plugin-services/core/attachment-file/zotero-storage.ts";
import { layerFileSync } from "@zotlit/plugin-services/obsidian/attachment-file/file-sync.ts";
import { WebDavAccount } from "@zotlit/plugin-services/obsidian/attachment-file/webdav-account.ts";
import { LibrarySource } from "@zotlit/plugin-services/obsidian/library-source/tag.ts";
import { SourceReadFailed } from "@zotlit/plugin-services/worker/attachment-file/source.ts";
import { formatIndexedKey } from "@zotlit/zotero-types/keys";

/**
 * ZotLit Cloud as a source: it reads ranges on demand, a signed-out account
 * signs in first, and ZotLit Cloud answers whether the account has a plan.
 */
export const zotlitCloudSource = (
  files: AccountFiles,
  plan: AccountPlan["Service"],
  http: HttpClient.HttpClient,
): RangedFileSyncSource => ({
  id: "zotlit-cloud",
  shape: "ranged",
  need: Option.match(plan, {
    onNone: () => Effect.succeed(null),
    onSome: ({ current }) =>
      Effect.map(current, (state) =>
        state === "signed-out" ? ({ kind: "signed-out" } as const) : null,
      ),
  }),
  locate: ({ key }) =>
    openCloudFile(files, key).pipe(
      Effect.provideService(HttpClient.HttpClient, http),
    ),
  network: (key) =>
    cloudSource(files, key).pipe(
      Effect.provideService(HttpClient.HttpClient, http),
    ),
});

/**
 * How Zotero storage reaches the file host on a phone: Obsidian's requestUrl,
 * as the file host sends no CORS headers.
 */
export class ZoteroStorageNetwork extends Context.Reference<ZoteroStorageTransport>(
  "zotlit/attachment-file/ZoteroStorageNetwork",
  { defaultValue: () => ({ files: requestUrlHttpClient() }) },
) {}

const notRead = (what: string) =>
  SourceReadFailed.make({
    reason: "failed",
    message: `The online library could not tell ${what}`,
  });

const STORAGE_PATH_PREFIX = "storage:";

/** The file name in a Zotero storage path (`storage:<name>`). */
const storedName = (path: string | null, key: string) =>
  path?.startsWith(STORAGE_PATH_PREFIX)
    ? path.slice(STORAGE_PATH_PREFIX.length)
    : `${key}.pdf`;

const replicaFileOf = Effect.fnUntraced(function* (
  reads: LibrarySource["Service"]["reads"],
  { key, groupID }: AttachmentRef,
) {
  const indexedKey = formatIndexedKey(key, groupID);
  const file = yield* reads
    .AttachmentFile({ attachmentKey: indexedKey })
    .pipe(Effect.mapError(() => notRead("the file of an attachment")));
  const { attachments } = yield* reads
    .AttachmentSources({ attachmentKeys: [indexedKey], username: null })
    .pipe(Effect.mapError(() => notRead("an attachment")));
  const row = attachments.find(
    (attachment) => attachment.indexedKey === indexedKey,
  );
  return {
    key,
    linkMode: row?.linkMode ?? null,
    file,
    name: storedName(row?.path ?? null, key),
  };
});

const libraryOf = Effect.fnUntraced(function* (
  reads: LibrarySource["Service"]["reads"],
  groupID: number | null,
): Effect.fn.Return<ZoteroLibraryRef, SourceReadFailed> {
  const identity = yield* reads
    .SourceIdentity({})
    .pipe(Effect.mapError(() => notRead("its account")));
  if (groupID !== null) return { type: "groups", id: groupID };
  if (identity.kind === "web-api" && identity.userID !== null)
    return { type: "users", id: identity.userID };
  return yield* notRead("its account");
});

/**
 * Zotero storage as a source: it downloads a whole file with the API key of
 * the online library, for My Library and each group library, and needs that
 * key first. The replica gives the md5, the size and the link mode.
 */
export const zoteroStorageSource = (
  library: LibrarySource["Service"],
  storage: ZoteroStorage,
): WholeFileSyncSource => ({
  id: "zotero-storage",
  shape: "whole",
  need: Effect.map(library.webApi, (access) =>
    access === null ? ({ kind: "no-api-key" } as const) : null,
  ),
  locate: Effect.fnUntraced(function* (attachment) {
    const access = yield* library.webApi;
    if (access === null)
      return yield* SourceReadFailed.make({
        reason: "refused",
        message: "The online library has no API key",
      });
    const libraryRef = yield* libraryOf(library.reads, attachment.groupID);
    const known = yield* replicaFileOf(library.reads, attachment);
    return yield* storage.locate(access, { ...known, library: libraryRef });
  }),
});

/** How the WebDAV source reaches the user's server on a phone: Obsidian's requestUrl, as the server sends no CORS headers. */
export class WebDavNetwork extends Context.Reference<HttpClient.HttpClient>(
  "zotlit/attachment-file/WebDavNetwork",
  { defaultValue: () => requestUrlHttpClient() },
) {}

/**
 * The user's WebDAV server as a source of My Library: it downloads a whole
 * file from the ZIP that Zotero wrote there, and needs the address, user name
 * and password of this device first. Group libraries never read from it.
 */
export const webDavSource = (
  library: LibrarySource["Service"],
  account: WebDavAccount["Service"],
  webdav: WebDav,
): WholeFileSyncSource => ({
  id: "webdav",
  shape: "whole",
  need: Effect.map(account.readiness, (readiness) =>
    readiness.kind === "ready" ? null : ({ kind: "webdav-setup" } as const),
  ),
  locate: Effect.fnUntraced(function* (attachment) {
    const readiness = yield* account.readiness;
    if (readiness.kind !== "ready")
      return yield* SourceReadFailed.make({
        reason: "refused",
        message: "The WebDAV source is not set up on this device",
      });
    const known = yield* replicaFileOf(library.reads, attachment);
    return yield* webdav.locate(readiness.access, known);
  }),
});

/**
 * The sources of a Mobile build: Zotero storage and WebDAV on every build,
 * and ZotLit Cloud when the build has its line.
 */
export const mobileFileSources = Effect.gen(function* () {
  const cloud = yield* CloudFiles;
  const plan = yield* AccountPlan;
  const http = yield* HttpClient.HttpClient;
  const library = yield* LibrarySource;
  const network = yield* ZoteroStorageNetwork;
  const storage = yield* makeZoteroStorage(network);
  const zotero = zoteroStorageSource(library, storage);
  const account = yield* WebDavAccount;
  const davNetwork = yield* WebDavNetwork;
  const webdav = webDavSource(library, account, makeWebDav(davNetwork));
  return Option.match(cloud, {
    onNone: (): FileSyncSource[] => [zotero, webdav],
    onSome: (files) => [zotero, webdav, zotlitCloudSource(files, plan, http)],
  });
});

/**
 * The source of My Library with no stored choice: ZotLit Cloud when this
 * build has it and the account can read from it, else Zotero storage.
 */
export const mobileDefaultSource = Effect.gen(function* () {
  const cloud = yield* CloudFiles;
  const plan = yield* AccountPlan;
  if (Option.isNone(cloud)) return defaultFileSyncSource(null);
  return defaultFileSyncSource(
    Option.isNone(plan) ? "signed-out" : yield* plan.value.current,
  );
});

export const layerMobileFileSync = layerFileSync(
  mobileFileSources,
  mobileDefaultSource,
).pipe(Layer.provide(layerFileHttpClient));
