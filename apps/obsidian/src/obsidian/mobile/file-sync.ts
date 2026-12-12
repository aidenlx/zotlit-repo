import { Context, Effect, Layer, Option } from "effect";
import { HttpClient, HttpClientRequest } from "effect/http";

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
import { LibrarySource } from "@zotlit/plugin-services/obsidian/library-source/tag.ts";
import { SourceReadFailed } from "@zotlit/plugin-services/worker/attachment-file/source.ts";
import { formatIndexedKey } from "@zotlit/zotero-types/keys";

/**
 * The host of ZotLit Cloud's file addresses. An open sends it a HEAD as it asks
 * for an address, so that the first handshake with the host, which a VPN on a
 * phone can make take seconds, runs during that request. The host refuses the
 * HEAD, which is not signed. The Mobile host names it from the line of the
 * build.
 */
export class CloudFileHost extends Context.Reference<string | null>(
  "zotlit/attachment-file/CloudFileHost",
  { defaultValue: () => null },
) {}

const LINE_FILE_HOST =
  __CLOUD_LINE__ === "production" || __CLOUD_LINE__ === "beta"
    ? "https://59e07522f32f1f75ab9c2b26c3fbcb57.r2.cloudflarestorage.com"
    : null;

const warm = (http: HttpClient.HttpClient, host: string | null) =>
  host === null
    ? Effect.void
    : Effect.asVoid(
        Effect.forkDetach(
          Effect.ignore(http.execute(HttpClientRequest.head(host))),
        ),
      );

export const zotlitCloudSource = (
  files: AccountFiles,
  plan: AccountPlan["Service"],
  {
    http,
    host,
  }: { readonly http: HttpClient.HttpClient; readonly host: string | null },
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
    Effect.andThen(warm(http, host), openCloudFile(files, key)).pipe(
      Effect.provideService(HttpClient.HttpClient, http),
    ),
  network: (key) =>
    Effect.andThen(warm(http, host), cloudSource(files, key)).pipe(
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
  const host = yield* CloudFileHost;
  const webdav = webDavSource(library, account, makeWebDav(davNetwork));
  return Option.match(cloud, {
    onNone: (): FileSyncSource[] => [zotero, webdav],
    onSome: (files) => [
      zotero,
      webdav,
      zotlitCloudSource(files, plan, { http, host }),
    ],
  });
});

export const layerMobileFileSync = layerFileSync(mobileFileSources).pipe(
  Layer.provide(layerFileHttpClient),
  Layer.provide(Layer.succeed(CloudFileHost, LINE_FILE_HOST)),
);
