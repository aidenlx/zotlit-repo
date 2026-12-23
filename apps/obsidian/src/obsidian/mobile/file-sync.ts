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
import { accountWithoutKeyOf } from "@zotlit/plugin-services/obsidian/library-source/status.ts";
import { LibrarySource } from "@zotlit/plugin-services/obsidian/library-source/tag.ts";
import { SourceReadFailed } from "@zotlit/plugin-services/worker/attachment-file/source.ts";
import { formatIndexedKey } from "@zotlit/zotero-types/keys";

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
  planEnded: Option.match(plan, {
    onNone: () => Effect.succeed(false),
    onSome: ({ current }) => Effect.map(current, (state) => state === "none"),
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

const accountUnreachable = (library: LibrarySource["Service"]) =>
  Effect.map(
    library.view,
    ({ status }) => accountWithoutKeyOf(status)?.kind === "unavailable",
  );

export const zoteroStorageSource = (
  library: LibrarySource["Service"],
  storage: ZoteroStorage,
): WholeFileSyncSource => ({
  id: "zotero-storage",
  shape: "whole",
  need: Effect.gen(function* () {
    if ((yield* library.webApi) !== null) return null;
    return (yield* accountUnreachable(library))
      ? null
      : ({ kind: "no-api-key" } as const);
  }),
  locate: Effect.fnUntraced(function* (attachment) {
    const access = yield* library.webApi;
    if (access === null && (yield* accountUnreachable(library)))
      return { kind: "unavailable", reason: { kind: "offline" } };
    if (access === null)
      return yield* SourceReadFailed.make({
        reason: "refused",
        message: "The online library has no API key",
      });
    const libraryRef = yield* libraryOf(library.reads, attachment.groupID);
    const known = yield* replicaFileOf(library.reads, attachment);
    const wanted = { ...known, library: libraryRef };
    const answer = yield* storage.locate(access, wanted);
    if (
      answer.kind !== "unavailable" ||
      answer.reason.kind !== "no-file-access"
    )
      return answer;
    const renewed = yield* library.renewWebApi(access);
    return renewed === null ? answer : yield* storage.locate(renewed, wanted);
  }),
});

/** How the WebDAV source reaches the user's server on a phone: Obsidian's requestUrl, as the server sends no CORS headers. */
export class WebDavNetwork extends Context.Reference<HttpClient.HttpClient>(
  "zotlit/attachment-file/WebDavNetwork",
  { defaultValue: () => requestUrlHttpClient() },
) {}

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

export const layerMobileFileSync = layerFileSync(mobileFileSources).pipe(
  Layer.provide(layerFileHttpClient),
);
