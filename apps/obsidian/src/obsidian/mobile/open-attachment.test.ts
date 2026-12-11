import { expect, it } from "@effect/vitest";
import type { Scope } from "effect";
import { Effect, Layer, Option, Queue, Redacted, Schema, Stream } from "effect";
import { TestClock } from "effect/testing";
// @vitest-environment happy-dom
import { createHash } from "node:crypto";
import type {
  App,
  PluginManifest,
  RequestUrlParam,
  RequestUrlResponse,
} from "obsidian";
import { afterEach, vi } from "vitest";

import { AccountApiFailed } from "@zotlit/account/core/api.ts";
import { layerFileHttpClient } from "@zotlit/account/core/file-source.ts";
import type { FileLocation } from "@zotlit/account/core/files.ts";
import { CloudFiles } from "@zotlit/account/obsidian/cloud-files.ts";
import { TargetOpener } from "@zotlit/annotations/obsidian/attachment-open/open-target.ts";
import type {
  OpenOutcome,
  OpenTarget,
} from "@zotlit/annotations/obsidian/attachment-open/open-target.ts";
import type { ReaderConnectionState } from "@zotlit/annotations/obsidian/reader-connection/service.ts";
import {
  ConnectionRounds,
  ReaderConnection,
} from "@zotlit/annotations/obsidian/reader-connection/service.ts";
import { PRICING_URL } from "@zotlit/cloud-contract";
import { formatAnnotationSubpath } from "@zotlit/db";
import type { AnnotationSources, Attachment, Item } from "@zotlit/db";
import {
  noticeContentOf,
  testNotifier,
} from "@zotlit/obsidian-kit/__fixtures__/notifier.ts";
import { MemoryDeviceStorage } from "@zotlit/obsidian-kit/__fixtures__/obsidian-device-storage.ts";
import {
  resetMockPlatform,
  setMockPlatform,
} from "@zotlit/obsidian-kit/__mocks__/obsidian.ts";
import { AccountEntry } from "@zotlit/obsidian-kit/account-entry.ts";
import { AccountPlan } from "@zotlit/obsidian-kit/account-plan.ts";
import type { AccountPlanState } from "@zotlit/obsidian-kit/account-plan.ts";
import { requestUrlHttpClient } from "@zotlit/obsidian-kit/http-client.ts";
import { ObsidianApp } from "@zotlit/obsidian-kit/obsidian-app.ts";
import { layerDeviceStorageFrom } from "@zotlit/obsidian-kit/obsidian-device-storage.ts";
import { showPluginPage } from "@zotlit/obsidian-kit/plugin-page.ts";
import { stubService } from "@zotlit/plugin-kernel/__fixtures__/service-stub.ts";
import * as m from "@zotlit/plugin-messages/messages.ts";
import type { MemoryStoreFolder } from "@zotlit/plugin-services/__fixtures__/memory-store-folder.ts";
import { memoryStoreFolder } from "@zotlit/plugin-services/__fixtures__/memory-store-folder.ts";
import {
  davStand,
  propXml,
} from "@zotlit/plugin-services/core/attachment-file/__fixtures__/webdav-stand.ts";
import { zipOf } from "@zotlit/plugin-services/core/attachment-file/__fixtures__/zip.ts";
import type { FileSyncSource } from "@zotlit/plugin-services/core/attachment-file/file-sync.ts";
import { FILE_SYNC_SOURCE_KEY } from "@zotlit/plugin-services/core/attachment-file/file-sync.ts";
import { layerFileSync } from "@zotlit/plugin-services/obsidian/attachment-file/file-sync.ts";
import { AttachmentSpace } from "@zotlit/plugin-services/obsidian/attachment-file/space.ts";
import {
  layerWebDavAccount,
  WEBDAV_KEYS,
} from "@zotlit/plugin-services/obsidian/attachment-file/webdav-account.ts";
import { LibrarySource } from "@zotlit/plugin-services/obsidian/library-source/tag.ts";
import { makeFileStore } from "@zotlit/plugin-services/worker/attachment-file/file-store.ts";
import type {
  FileIdentity,
  RangedSource,
} from "@zotlit/plugin-services/worker/attachment-file/source.ts";
import {
  Md5,
  downloadOfBytes,
  SourceReadFailed,
} from "@zotlit/plugin-services/worker/attachment-file/source.ts";
import {
  AttachmentStore,
  StoreFailed,
} from "@zotlit/plugin-services/worker/attachment-file/store.ts";
import {
  FakeZoteroApi,
  READ_ALL_ACCESS,
} from "@zotlit/web-library/fake-zotero-api";
import type { Group } from "@zotlit/zotero-api";
import publicGroup from "@zotlit/zotero-api/fixtures/web-api-public-group.json" with { type: "json" };
import { DbUnavailable } from "@zotlit/zotero-reads/contract/db-unavailable.ts";

import {
  mobileDefaultSource,
  mobileFileSources,
  ZoteroStorageNetwork,
  WebDavNetwork,
} from "./file-sync.ts";
import type { OpenRefusal } from "./open-attachment.ts";
import {
  EVICT_AFTER_OPEN,
  layerMobileTargetOpener,
  openAttachmentKeys,
  refusalNotice,
} from "./open-attachment.ts";

type ReaderApi = Extract<ReaderConnectionState, { status: "connected" }>["api"];
type DocumentSource = Parameters<ReaderApi["openSource"]>[0];
type SourceResolver = Parameters<ReaderApi["addSourceResolver"]>[0];

const MD5 = Schema.decodeSync(Md5)("0123456789abcdef0123456789abcdef");
const OLD_MD5 = Schema.decodeSync(Md5)("fedcba9876543210fedcba9876543210");
const PDF = new TextEncoder().encode("%PDF-1.7 a small file");
const WEB = "https://www.zotero.org/sandbox_reader/items/ABCD2345";

const ANNOTATION: OpenTarget = {
  kind: "annotation",
  attachmentKey: "ABCD2345",
  annotationKey: "FDRFQ7C2",
  pageIndex: 1,
  pageLabel: "2",
};

const located: FileLocation = {
  kind: "located",
  file: {
    url: "https://r2.test/raw/ABCD2345",
    expiresAt: Number.MAX_SAFE_INTEGER,
    size: PDF.byteLength,
    md5: MD5,
    name: "Lovelace 2020.pdf",
  },
};

afterEach(() => {
  resetMockPlatform();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const titleAndLabels = (refusal: OpenRefusal) => {
  const notice = refusalNotice(refusal, {
    web: WEB,
    cloud: false,
    signIn: () => {},
    open: () => {},
  });
  return [notice.title, ...(notice.actions ?? []).map(({ label }) => label)];
};

it.each<[OpenRefusal, string[]]>([
  [
    { kind: "group-library" },
    [m.notice_open_mobile_group_library(), m.notice_open_mobile_web_action()],
  ],
  [
    { kind: "not-in-source", source: "zotlit-cloud" },
    [m.notice_open_mobile_not_in_cloud(), m.notice_open_mobile_web_action()],
  ],
  [
    { kind: "several-files" },
    [m.notice_open_mobile_several_files(), m.notice_open_mobile_web_action()],
  ],
  [
    { kind: "no-cloud" },
    [m.notice_open_mobile_unsupported(), m.notice_open_mobile_web_action()],
  ],
  [
    { kind: "plan-required" },
    [m.notice_open_mobile_plan_required(), m.notice_open_mobile_plans_action()],
  ],
  [
    { kind: "signed-out" },
    [m.notice_open_mobile_signed_out(), m.settings_account_sign_in_action()],
  ],
  [
    { kind: "offline", source: "zotlit-cloud" },
    [m.notice_open_mobile_offline()],
  ],
  [
    { kind: "offline", source: "zotero-storage" },
    [m.notice_open_mobile_zotero_storage_offline()],
  ],
  [
    { kind: "not-in-source", source: "zotero-storage" },
    [
      m.notice_open_mobile_not_in_zotero_storage(),
      m.notice_open_mobile_web_action(),
    ],
  ],
  [
    {
      kind: "over-size-limit",
      size: 30 * 1024 * 1024,
      limit: 20 * 1024 * 1024,
    },
    [
      m.notice_open_mobile_over_size({ limit: 20 }),
      m.notice_open_mobile_web_action(),
    ],
  ],
  [
    { kind: "over-size-limit", size: 1_500_000_000, limit: 1_000_000_000 },
    [
      m.notice_open_mobile_over_file_limit({ limit: 1 }),
      m.notice_open_mobile_web_action(),
    ],
  ],
  [
    { kind: "over-size-limit", size: null, limit: 20 * 1024 * 1024 },
    [m.notice_open_mobile_size_unknown(), m.notice_open_mobile_web_action()],
  ],
  [
    { kind: "no-file-access" },
    [
      m.notice_open_mobile_no_file_access(),
      m.notice_open_mobile_key_settings_action(),
    ],
  ],
  [
    { kind: "no-api-key" },
    [m.notice_open_mobile_no_api_key(), m.notice_open_mobile_web_action()],
  ],
  [{ kind: "rate-limited" }, [m.notice_open_mobile_rate_limited()]],
  [{ kind: "file-changed" }, [m.notice_open_mobile_file_changed()]],
  [
    { kind: "reader", status: "install" },
    [
      m.notice_open_mobile_reader_install(),
      m.settings_reader_status_install_action(),
    ],
  ],
  [
    { kind: "reader", status: "turn-on" },
    [
      m.notice_open_mobile_reader_turn_on(),
      m.settings_reader_status_turn_on_action(),
    ],
  ],
  [
    { kind: "reader", status: "update-reader" },
    [
      m.notice_open_mobile_reader_update({ plugin: "ZotLit Reader" }),
      m.settings_reader_status_update_action(),
    ],
  ],
  [
    { kind: "reader", status: "update-zotlit" },
    [
      m.notice_open_mobile_reader_update({ plugin: "ZotLit" }),
      m.settings_reader_status_update_action(),
    ],
  ],
])("gives the refusal %j its own notice", (refusal, expected) => {
  expect(titleAndLabels(refusal)).toEqual(expected);
});

it("names ZotLit Cloud in the notice of a file over the limit only on a build that has it", () => {
  const over = {
    kind: "over-size-limit",
    size: null,
    limit: 20 * 1024 * 1024,
  } as const;
  const linesOf = (cloud: boolean) =>
    refusalNotice(over, { web: WEB, cloud, signIn: () => {}, open: () => {} })
      .lines ?? [];
  expect({ release: linesOf(false), cloud: linesOf(true) }).toEqual({
    release: [],
    cloud: [m.notice_open_mobile_over_size_cloud()],
  });
  expect(
    [
      m.notice_open_mobile_over_size({ limit: 20 }),
      m.notice_open_mobile_over_file_limit({ limit: 1 }),
      m.notice_open_mobile_size_unknown(),
      m.notice_open_mobile_no_api_key(),
      m.notice_open_mobile_not_in_zotero_storage(),
    ].filter((text) => text.includes("ZotLit Cloud")),
  ).toEqual([]);
});

it("adds the redirect case to the notice of a WebDAV server that refused the user name and password", () => {
  const notice = refusalNotice(
    { kind: "webdav-refused" },
    { web: WEB, cloud: false, signIn: () => {}, open: () => {} },
  );
  expect(notice.lines).toEqual([m.notice_open_mobile_webdav_refused_address()]);
});

it("offers zotero.org only where the library has a page for the attachment", () => {
  const notice = refusalNotice(
    { kind: "not-in-source", source: "zotlit-cloud" },
    { web: null, cloud: false, signIn: () => {}, open: () => {} },
  );
  expect(notice.actions).toEqual([]);
});

it("sends each action of a notice where it names", () => {
  const opened: string[] = [];
  let signIns = 0;
  const actions = {
    web: WEB,
    cloud: false,
    signIn: () => {
      signIns++;
    },
    open: (url: string) => {
      opened.push(url);
    },
  };
  for (const refusal of [
    { kind: "not-in-source", source: "zotlit-cloud" },
    { kind: "plan-required" },
    { kind: "signed-out" },
    { kind: "reader", status: "install" },
  ] as const)
    refusalNotice(refusal, actions).actions?.[0]?.run();
  expect({ opened, signIns }).toEqual({
    opened: [WEB, PRICING_URL, showPluginPage("zotlit-reader")],
    signIns: 1,
  });
});

const FILE: FileIdentity = { md5: MD5, size: PDF.byteLength };
const STORED_OWNER = {
  attachmentKey: "ABCD2345",
  itemKey: "PRNT2345",
  name: "Stored 2020.pdf",
};

type Store = AttachmentStore["Service"];

/** Fills a store folder as an earlier open left it, and closes its handles. */
const filled = (
  folder: MemoryStoreFolder,
  file: FileIdentity,
  ranges: readonly (readonly [number, number])[],
) =>
  Effect.scoped(
    Effect.gen(function* () {
      const store = yield* makeFileStore(folder);
      yield* store.open(file, STORED_OWNER);
      for (const [start, end] of ranges)
        yield* store.write(file, start, PDF.slice(start, end));
      return folder;
    }),
  );

/** What the store in `folder` holds for the attachment, read after the open. */
const storedIn = (folder: MemoryStoreFolder) =>
  Effect.scoped(
    Effect.gen(function* () {
      const store = yield* makeFileStore(folder);
      const found = yield* store.find(STORED_OWNER.attachmentKey);
      const old = yield* store.read({ ...FILE, md5: OLD_MD5 }, 0, 4);
      const current = yield* store.read(FILE, 0, 4);
      return {
        found: Option.map(found, ({ file, owner }) => ({ file, owner })),
        old: Option.isSome(old),
        current: Option.isSome(current),
      };
    }),
  );

/** R2 as the stand-in of ZotLit Cloud answers it: the asked range, 206. */
function serveR2() {
  const ranges: string[] = [];
  vi.stubGlobal(
    "fetch",
    async (input: Request | string, init?: RequestInit) => {
      const range = new Request(input, init).headers.get("range") ?? "";
      ranges.push(range);
      const [start = 0, end = 0] = range.slice(6).split("-").map(Number);
      return new Response(PDF.slice(start, end + 1), {
        status: 206,
        headers: {
          "content-range": `bytes ${start}-${end}/${PDF.byteLength}`,
        },
      });
    },
  );
  return ranges;
}

const failingFind = (errorName?: string): Store => ({
  ...stubService<Store>("AttachmentStore", {}),
  find: () =>
    Effect.fail(
      StoreFailed.make({
        message: "the store failed",
        ...(errorName === undefined ? {} : { errorName }),
      }),
    ),
});

const STORAGE_MD5 = Schema.decodeSync(Md5)(
  createHash("md5").update(PDF).digest("hex"),
);
const ZOTERO_KEY = "k3yOfTheSandboxReader012";

/** A device storage that holds `entries`. */
const deviceWith = (entries: Iterable<readonly [string, unknown]>) => {
  const device = new MemoryDeviceStorage();
  for (const [key, value] of entries) device.saveLocalStorage(key, value);
  return device;
};

/** The device keys of a user who chose ZotLit Cloud for My Library. */
const cloudChosen = () => deviceWith([[FILE_SYNC_SOURCE_KEY, "zotlit-cloud"]]);

/**
 * Zotero storage as the fake Web API serves it: the PDF is the file of the
 * attachment in My Library and in group 7, and `network` reaches it as the
 * phone does, the Web API by fetch and the file host by requestUrl.
 */
function zoteroStand() {
  const api = new FakeZoteroApi({
    userID: 7654321,
    username: "Sandbox Reader",
  });
  api.addKey(ZOTERO_KEY, READ_ALL_ACCESS);
  const group = api.addGroup({
    ...(publicGroup.group as Group),
    id: 7,
    data: { ...(publicGroup.group as Group).data, id: 7 },
  });
  for (const library of [api.user, group])
    library.putItem(
      {
        key: "ABCD2345",
        itemType: "attachment",
        linkMode: "imported_file",
        contentType: "application/pdf",
        filename: "Zotero 2020.pdf",
      },
      {},
      { file: { size: PDF.byteLength, bytes: PDF } },
    );
  const send = async ({
    url,
    method,
    headers,
  }: RequestUrlParam): Promise<RequestUrlResponse> => {
    const response = await api.handle(new Request(url, { method, headers }));
    return {
      status: response.status,
      headers: Object.fromEntries(response.headers),
      arrayBuffer: await response.arrayBuffer(),
      json: undefined,
      text: "",
    };
  };
  return {
    api,
    access: { apiKey: Redacted.make(ZOTERO_KEY), baseUrl: api.baseUrl },
    network: Layer.succeed(ZoteroStorageNetwork, {
      fetch: async (input, init) => api.handle(new Request(input, init)),
      files: requestUrlHttpClient(send),
    }),
  };
}

interface Stand {
  /** The folder of the store; an empty one by default. */
  readonly folder?: MemoryStoreFolder;
  /** A store in place of the one over `folder`. */
  readonly store?: Store;
  /** How many times to open the target in one plugin load. */
  readonly times?: number;
  readonly reader?: ReaderConnectionState["status"] | "incompatible-reader";
  readonly installed?: boolean;
  readonly plan?: AccountPlanState;
  readonly cloud?: boolean;
  readonly locate?: (
    key: string,
  ) => Effect.Effect<FileLocation, AccountApiFailed>;
  readonly shows?: boolean;
  readonly reads?: readonly (readonly [offset: number, length: number])[];
  /** What the Reader connection goes through; it stays as it is by default. */
  readonly changes?: Stream.Stream<"connected" | "absent">;
  /** The read of the replica that names the item of the attachment fails. */
  readonly replicaFails?: boolean;
  /** Runs while the Reader shows the source, before its tab is there. */
  readonly whileShowing?: () => Promise<void>;
  /** The device keys of the vault; none by default. */
  readonly device?: MemoryDeviceStorage;
  /** Sources that the build offers besides those of a Mobile build, or in place of one with the same id. */
  readonly sources?: readonly FileSyncSource[];
  /** The online library has an API key; by default it has. */
  readonly apiKey?: boolean;
  readonly secrets?: ReadonlyMap<string, string>;
  /** The user's WebDAV server; an empty one by default. */
  readonly webdav?: ReturnType<typeof davStand>;
  /** The md5 and size that the replica names for the attachment; those of PDF by default. */
  readonly replicaFile?: { readonly md5: Md5; readonly size: number | null };
}

const webDavAccountOf = (secrets: ReadonlyMap<string, string> = new Map()) =>
  layerWebDavAccount.pipe(
    Layer.provide(
      Layer.succeed(
        ObsidianApp,
        stubService<App>("App", {
          secretStorage: stubService<App["secretStorage"]>("SecretStorage", {
            getSecret: (name) => secrets.get(name) ?? null,
          }),
        }),
      ),
    ),
  );

function standOf(stand: Stand) {
  const notifier = testNotifier();
  const opened: { source: DocumentSource; options: unknown }[] = [];
  const locates: string[] = [];
  const evictions = { count: 0 };
  const syncs = { count: 0 };
  const resolvers: SourceResolver[] = [];
  const api = stubService<ReaderApi>("ReaderApi", {
    addSourceResolver: (resolver) => {
      resolvers.push(resolver);
      return () => {
        resolvers.splice(resolvers.indexOf(resolver), 1);
      };
    },
    openSource: async (source, options) => {
      opened.push({ source, options });
      await stand.whileShowing?.();
      return stand.shows === false
        ? null
        : stubService<
            NonNullable<Awaited<ReturnType<ReaderApi["openSource"]>>>
          >("PdfReader", {});
    },
  });
  const reader = stand.reader ?? "connected";
  const state: ReaderConnectionState =
    reader === "connected"
      ? { status: "connected", api }
      : reader === "absent"
        ? { status: "absent" }
        : {
            status: "incompatible",
            reason: { supported: [1], readerVersion: "0.9.0" },
          };
  const locate = stand.locate ?? (() => Effect.succeed(located));
  const folder = stand.folder ?? memoryStoreFolder();
  const storeLayer: Layer.Layer<AttachmentStore, never, Scope.Scope> =
    stand.store
      ? Layer.succeed(AttachmentStore, stand.store)
      : Layer.effect(AttachmentStore, makeFileStore(folder));
  const device = stand.device ?? new MemoryDeviceStorage();
  const extra = stand.sources ?? [];
  const fileSync = layerFileSync(
    Effect.map(mobileFileSources, (sources) => [
      ...sources.filter(({ id }) => !extra.some((other) => other.id === id)),
      ...extra,
    ]),
    mobileDefaultSource,
  ).pipe(
    Layer.provide(layerFileHttpClient),
    Layer.provide(webDavAccountOf(stand.secrets)),
    Layer.provide(
      Layer.succeed(
        WebDavNetwork,
        requestUrlHttpClient(stand.webdav?.send ?? davStand().send),
      ),
    ),
  );
  const zotero = zoteroStand();
  const layer = layerMobileTargetOpener.pipe(
    Layer.provide(fileSync),
    Layer.provide([
      notifier.layer,
      layerDeviceStorageFrom(device),
      storeLayer,
      Layer.succeed(
        AttachmentSpace,
        AttachmentSpace.of(
          Option.some(
            stubService<Option.Option.Value<AttachmentSpace["Service"]>>(
              "AttachmentSpace",
              {
                evict: Effect.sync(() => {
                  evictions.count++;
                }),
              },
            ),
          ),
        ),
      ),
      Layer.succeed(
        LibrarySource,
        stubService<LibrarySource["Service"]>("LibrarySource", {
          syncNow: Effect.sync(() => {
            syncs.count++;
          }),
          webApi: Effect.succeed(stand.apiKey === false ? null : zotero.access),
          reads: stubService<LibrarySource["Service"]["reads"]>("ZoteroReads", {
            AttachmentFile: (() =>
              Effect.succeed({
                mtime: 1_700_000_000_000,
                ...(stand.replicaFile ?? {
                  md5: STORAGE_MD5,
                  size: PDF.byteLength,
                }),
              })) as LibrarySource["Service"]["reads"]["AttachmentFile"],
            SourceIdentity: (() =>
              Effect.succeed({
                kind: "web-api",
                id: "web-api:7654321",
                userID: 7654321,
                username: "Sandbox Reader",
              })) as LibrarySource["Service"]["reads"]["SourceIdentity"],
            AttachmentSources: (({ attachmentKeys }) =>
              stand.replicaFails
                ? Effect.fail(
                    DbUnavailable.make({
                      message: "The replica could not be read",
                    }),
                  )
                : Effect.succeed(
                    stubService<AnnotationSources>("AnnotationSources", {
                      attachments: attachmentKeys.map((indexedKey) =>
                        stubService<Attachment>("Attachment", {
                          indexedKey,
                          parentItemID: 7,
                          linkMode: 0,
                          path: "storage:Zotero 2020.pdf",
                        }),
                      ),
                      parentItems: [
                        stubService<Item>("Item", {
                          itemID: 7,
                          key: "PRNT2345",
                        }),
                      ],
                    }),
                  )) as LibrarySource["Service"]["reads"]["AttachmentSources"],
          }),
        }),
      ),
      Layer.succeed(
        ReaderConnection,
        ReaderConnection.of({
          current: Effect.succeed(state),
          changes: stand.changes
            ? Stream.map(stand.changes, (status) =>
                status === "connected" ? state : { status },
              )
            : Stream.never,
        }),
      ),
      Layer.succeed(
        AccountPlan,
        AccountPlan.of(
          Option.some({ current: Effect.succeed(stand.plan ?? "active") }),
        ),
      ),
      Layer.succeed(
        AccountEntry,
        AccountEntry.of(
          Option.some({ changes: Stream.never, activate: () => Effect.void }),
        ),
      ),
      Layer.succeed(
        CloudFiles,
        CloudFiles.of(
          stand.cloud === false
            ? Option.none()
            : Option.some({
                locate: (key) => {
                  locates.push(key);
                  return locate(key);
                },
              }),
        ),
      ),
      Layer.succeed(
        ObsidianApp,
        stubService<App>("App", {
          plugins: stubService<App["plugins"]>("Plugins", {
            manifests: stand.installed
              ? {
                  "zotlit-reader": stubService<PluginManifest>(
                    "PluginManifest",
                    {},
                  ),
                }
              : {},
          }),
        }),
      ),
    ]),
  );
  return {
    layer: layer.pipe(Layer.provide(zotero.network)),
    notifier,
    opened,
    locates,
    resolvers,
    evictions,
    syncs,
    zotero: zotero.api,
  };
}

/** Reads each range of `stand.reads` from a ranged source. */
const readsOf = (source: DocumentSource | undefined, stand: Stand) =>
  Effect.gen(function* () {
    const reads: (Uint8Array | string)[] = [];
    for (const [offset, length] of stand.reads ?? []) {
      if (source?.kind !== "ranged") break;
      const read = yield* Effect.promise(() =>
        source.read(offset, length, new AbortController().signal).then(
          (bytes): Uint8Array | string => bytes,
          (error: unknown) =>
            (error as { readonly reason?: string }).reason ?? String(error),
        ),
      );
      reads.push(read);
    }
    return reads;
  });

const titlesOf = (notifier: ReturnType<typeof testNotifier>) =>
  notifier.notices.map(({ messages: [message] }) =>
    typeof message === "string" ? message : message?.title,
  );

function openWith(target: OpenTarget, stand: Stand = {}) {
  const { layer, notifier, opened, locates, evictions, syncs, zotero } =
    standOf(stand);
  return Effect.gen(function* () {
    const opener = yield* TargetOpener;
    const outcomes: OpenOutcome[] = [];
    for (let time = 0; time < (stand.times ?? 1); time++) {
      const outcome = yield* opener.open(target, false);
      outcomes.push(outcome);
    }
    const [outcome] = outcomes;
    const [shown] = opened;
    const reads = yield* readsOf(shown?.source, stand);
    const evictionsAtOpen = evictions.count;
    yield* TestClock.adjust(EVICT_AFTER_OPEN);
    return {
      outcome,
      outcomes,
      notices: notifier.notices.flatMap(({ messages: [message] }) =>
        typeof message === "string" ? [] : [noticeContentOf(message)],
      ),
      titles: titlesOf(notifier),
      opened,
      locates,
      reads,
      evictionsAtOpen,
      evictions: evictions.count,
      syncs: syncs.count,
      zotero: zotero.requests,
    };
  }).pipe(Effect.provide(layer));
}

/** Gives `key` to the resolver that ZotLit adds once the Reader connects, as a restored source view does. */
function restoreWith(key: string, stand: Stand = {}) {
  const { layer, notifier, locates, resolvers } = standOf({
    ...stand,
    changes: Stream.make("connected"),
  });
  return Effect.gen(function* () {
    yield* TargetOpener;
    const [resolver] = resolvers;
    if (resolver === undefined)
      return expect.fail("ZotLit added no source resolver");
    const resolved = yield* Effect.promise(() =>
      resolver.resolve(key, new AbortController().signal).then(
        (source) => ({ source }),
        (error: { readonly reason: string; readonly message: string }) => ({
          refusal: { reason: error.reason, message: error.message },
        }),
      ),
    );
    const source = "source" in resolved ? resolved.source : undefined;
    return {
      resolved,
      source,
      titles: titlesOf(notifier),
      locates,
      reads: yield* readsOf(source, stand),
    };
  }).pipe(Effect.provide(layer));
}

it.effect(
  "opens the file that ZotLit Cloud holds in the ZotLit Reader as a ranged source at the page of the annotation, and reads it by range",
  () =>
    Effect.gen(function* () {
      const fetches: { url: string; range: string | null }[] = [];
      vi.stubGlobal(
        "fetch",
        async (input: Request | string, init?: RequestInit) => {
          const request = new Request(input, init);
          fetches.push({
            url: request.url,
            range: request.headers.get("range"),
          });
          return new Response(PDF.slice(0, 4), {
            status: 206,
            headers: { "content-range": `bytes 0-3/${PDF.byteLength}` },
          });
        },
      );

      const { outcome, titles, opened, locates, reads } = yield* openWith(
        ANNOTATION,
        { reads: [[0, 4]] },
      );
      const [shown] = opened;
      if (shown?.source.kind !== "ranged")
        return expect.fail("the Reader got no ranged source");

      expect({
        outcome,
        titles,
        locates,
        source: {
          kind: shown.source.kind,
          key: shown.source.key,
          name: shown.source.name,
          size: shown.source.size,
        },
        options: shown.options,
        reads,
        fetches,
      }).toEqual({
        outcome: { kind: "reader" },
        titles: [],
        locates: ["ABCD2345"],
        source: {
          kind: "ranged",
          key: "ABCD2345",
          name: "Lovelace 2020.pdf",
          size: PDF.byteLength,
        },
        options: {
          pane: false,
          subpath: formatAnnotationSubpath({ page: 2, annotation: "FDRFQ7C2" }),
        },
        reads: [PDF.slice(0, 4)],
        fetches: [{ url: "https://r2.test/raw/ABCD2345", range: "bytes=0-3" }],
      });
    }),
);

it.effect(
  "opens My Library from Zotero storage on a release build and for a user ZotLit Cloud cannot read for, a group library from Zotero storage always, and ZotLit Cloud with no plan known to be missing",
  () =>
    Effect.gen(function* () {
      const group = {
        kind: "attachment",
        attachmentKey: "ABCD2345g7",
      } as const;
      serveR2();
      const cases = {
        release: yield* openWith(ANNOTATION, { cloud: false }),
        releaseGroup: yield* openWith(group, { cloud: false }),
        signedOut: yield* openWith(ANNOTATION, { plan: "signed-out" }),
        noPlan: yield* openWith(ANNOTATION, { plan: "none" }),
        group: yield* openWith(group),
        active: yield* openWith(ANNOTATION, { plan: "active" }),
        unknown: yield* openWith(ANNOTATION, { plan: "unknown" }),
      };

      expect(
        Object.fromEntries(
          Object.entries(cases).map(
            ([name, { titles, locates, opened, outcome, zotero }]) => [
              name,
              {
                titles,
                cloud: locates.length,
                zotero: zotero
                  .filter(({ path }) => path.endsWith("/file/view/url"))
                  .map(({ path }) => path),
                name: opened[0]?.source.name,
                outcome,
              },
            ],
          ),
        ),
      ).toEqual({
        release: {
          titles: [],
          cloud: 0,
          zotero: ["/users/7654321/items/ABCD2345/file/view/url"],
          name: "Zotero 2020.pdf",
          outcome: { kind: "reader" },
        },
        releaseGroup: {
          titles: [],
          cloud: 0,
          zotero: ["/groups/7/items/ABCD2345/file/view/url"],
          name: "Zotero 2020.pdf",
          outcome: { kind: "reader" },
        },
        signedOut: {
          titles: [],
          cloud: 0,
          zotero: ["/users/7654321/items/ABCD2345/file/view/url"],
          name: "Zotero 2020.pdf",
          outcome: { kind: "reader" },
        },
        noPlan: {
          titles: [],
          cloud: 0,
          zotero: ["/users/7654321/items/ABCD2345/file/view/url"],
          name: "Zotero 2020.pdf",
          outcome: { kind: "reader" },
        },
        group: {
          titles: [],
          cloud: 0,
          zotero: ["/groups/7/items/ABCD2345/file/view/url"],
          name: "Zotero 2020.pdf",
          outcome: { kind: "reader" },
        },
        active: {
          titles: [],
          cloud: 1,
          zotero: [],
          name: "Lovelace 2020.pdf",
          outcome: { kind: "reader" },
        },
        unknown: {
          titles: [],
          cloud: 1,
          zotero: [],
          name: "Lovelace 2020.pdf",
          outcome: { kind: "reader" },
        },
      });
    }),
);

it.effect(
  "refuses with no request a signed-out account that chose ZotLit Cloud, and a Zotero storage with no API key",
  () =>
    Effect.gen(function* () {
      const signedOut = yield* openWith(ANNOTATION, {
        plan: "signed-out",
        reader: "absent",
        device: cloudChosen(),
      });
      const noKey = yield* openWith(ANNOTATION, {
        cloud: false,
        apiKey: false,
        reader: "absent",
      });
      expect(
        [signedOut, noKey].map(({ titles, locates, zotero, outcome }) => [
          titles,
          locates.length + zotero.length,
          outcome,
        ]),
      ).toEqual([
        [[m.notice_open_mobile_signed_out()], 0, { kind: "failed" }],
        [[m.notice_open_mobile_no_api_key()], 0, { kind: "failed" }],
      ]);
    }),
);

it.effect(
  "names a missing, off or too old ZotLit Reader only after ZotLit Cloud answers that it holds the file",
  () =>
    Effect.gen(function* () {
      const cases = {
        install: yield* openWith(ANNOTATION, { reader: "absent" }),
        turnOn: yield* openWith(ANNOTATION, {
          reader: "absent",
          installed: true,
        }),
        update: yield* openWith(ANNOTATION, { reader: "incompatible" }),
        notInCloud: yield* openWith(ANNOTATION, {
          reader: "absent",
          locate: () =>
            Effect.succeed({
              kind: "unavailable",
              reason: { kind: "not-in-source" },
            }),
        }),
      };

      expect(
        Object.fromEntries(
          Object.entries(cases).map(
            ([name, { titles, locates, opened, outcome }]) => [
              name,
              {
                titles,
                locates: locates.length,
                opened: opened.length,
                outcome,
              },
            ],
          ),
        ),
      ).toEqual({
        install: {
          titles: [m.notice_open_mobile_reader_install()],
          locates: 1,
          opened: 0,
          outcome: { kind: "failed" },
        },
        turnOn: {
          titles: [m.notice_open_mobile_reader_turn_on()],
          locates: 1,
          opened: 0,
          outcome: { kind: "failed" },
        },
        update: {
          titles: [
            m.notice_open_mobile_reader_update({ plugin: "ZotLit Reader" }),
          ],
          locates: 1,
          opened: 0,
          outcome: { kind: "failed" },
        },
        notInCloud: {
          titles: [m.notice_open_mobile_not_in_cloud()],
          locates: 1,
          opened: 0,
          outcome: { kind: "failed" },
        },
      });
    }),
);

it.effect(
  "asks ZotLit Cloud when the last account read shows no plan or none yet, and lets its answer decide",
  () =>
    Effect.gen(function* () {
      const planEnded = yield* openWith(ANNOTATION, {
        plan: "none",
        device: cloudChosen(),
        locate: () =>
          Effect.succeed({
            kind: "unavailable",
            reason: { kind: "plan-required" },
          }),
      });
      const boughtJustNow = yield* openWith(ANNOTATION, {
        plan: "none",
        device: cloudChosen(),
      });
      const notReadYet = yield* openWith(ANNOTATION, { plan: "unknown" });

      expect({
        planEnded: [planEnded.titles, planEnded.locates.length],
        boughtJustNow: [boughtJustNow.outcome, boughtJustNow.locates.length],
        notReadYet: [notReadYet.outcome, notReadYet.locates.length],
      }).toEqual({
        planEnded: [[m.notice_open_mobile_plan_required()], 1],
        boughtJustNow: [{ kind: "reader" }, 1],
        notReadYet: [{ kind: "reader" }, 1],
      });
    }),
);

it.effect(
  "shows the reason ZotLit Cloud gives, with the zotero.org page of the item where the reason keeps it",
  () =>
    Effect.gen(function* () {
      const open = vi.spyOn(window, "open").mockReturnValue(null);
      const answer = (kind: "not-in-source" | "several-files" | "offline") =>
        openWith(ANNOTATION, {
          locate: () =>
            Effect.succeed({ kind: "unavailable", reason: { kind } }),
        });
      const missing = yield* answer("not-in-source");
      const snapshot = yield* answer("several-files");
      const offline = yield* answer("offline");
      missing.notices[0]?.actions?.[0]?.run();

      expect({
        titles: [missing, snapshot, offline].flatMap(({ titles }) => titles),
        opened: [missing, snapshot, offline].flatMap(({ opened }) => opened),
      }).toEqual({
        titles: [
          m.notice_open_mobile_not_in_cloud(),
          m.notice_open_mobile_several_files(),
          m.notice_open_mobile_offline(),
        ],
        opened: [],
      });
      expect(open).toHaveBeenCalledWith(WEB);
    }),
);

it.effect(
  "tells the user that the attachment could not open when ZotLit Cloud fails",
  () =>
    Effect.gen(function* () {
      const failed = yield* openWith(ANNOTATION, {
        locate: () =>
          Effect.fail(AccountApiFailed.make({ category: "malformed" })),
      });
      const invalid = yield* openWith({
        kind: "attachment",
        attachmentKey: "not a key",
      });

      expect(
        [failed, invalid].map(({ titles, outcome }) => [titles, outcome]),
      ).toEqual([
        [[m.notice_attachment_open_failed()], { kind: "failed" }],
        [[], { kind: "unknown" }],
      ]);
    }),
);

it.effect(
  "shows no notice when the Reader shows no view, as when the user closes its tab while it loads",
  () =>
    Effect.gen(function* () {
      const notShown = yield* openWith(ANNOTATION, { shows: false });

      expect({
        outcome: notShown.outcome,
        titles: notShown.titles,
        evictions: notShown.evictions,
      }).toEqual({ outcome: { kind: "failed" }, titles: [], evictions: 0 });
    }),
);

it.effect(
  "opens a file whose bytes are all in the store with no request, offline and after the plan ended, with its stored name",
  () =>
    Effect.gen(function* () {
      const ranges = serveR2();
      const opens = [];
      for (const [plan, reason] of [
        ["active", "offline"],
        ["none", "plan-required"],
      ] as const) {
        const folder = yield* filled(memoryStoreFolder(), FILE, [
          [0, PDF.byteLength],
        ]);
        const { outcome, titles, opened, locates, reads } = yield* openWith(
          ANNOTATION,
          {
            folder,
            plan,
            locate: () =>
              Effect.succeed({ kind: "unavailable", reason: { kind: reason } }),
            reads: [[0, PDF.byteLength]],
          },
        );
        opens.push({
          outcome,
          titles,
          name: opened[0]?.source.name,
          locates: locates.length,
          reads,
        });
      }

      expect({ opens, ranges }).toEqual({
        opens: Array(2).fill({
          outcome: { kind: "reader" },
          titles: [],
          name: STORED_OWNER.name,
          locates: 0,
          reads: [PDF],
        }),
        ranges: [],
      });
    }),
);

it.effect(
  "opens a file that is partly in the store when ZotLit Cloud cannot be reached, shows what it holds, and fails a read of a missing range as offline",
  () =>
    Effect.gen(function* () {
      const ranges = serveR2();
      const folder = yield* filled(memoryStoreFolder(), FILE, [[0, 8]]);

      const { outcome, titles, locates, reads } = yield* openWith(ANNOTATION, {
        folder,
        locate: () =>
          Effect.succeed({ kind: "unavailable", reason: { kind: "offline" } }),
        reads: [
          [0, 8],
          [8, 8],
        ],
      });

      expect({
        outcome,
        titles,
        locates: locates.length,
        reads,
        ranges,
      }).toEqual({
        outcome: { kind: "reader" },
        titles: [m.notice_open_mobile_offline()],
        locates: 2,
        reads: [PDF.slice(0, 8), "offline"],
        ranges: [],
      });
    }),
);

it.effect(
  "reads a partly stored file through the store, asking R2 for the missing range only",
  () =>
    Effect.gen(function* () {
      const ranges = serveR2();
      const folder = yield* filled(memoryStoreFolder(), FILE, [[0, 8]]);

      const { outcome, locates, reads } = yield* openWith(ANNOTATION, {
        folder,
        reads: [[0, PDF.byteLength]],
      });
      const after = yield* storedIn(folder);

      expect({
        outcome,
        locates: locates.length,
        reads,
        ranges,
        after,
      }).toEqual({
        outcome: { kind: "reader" },
        locates: 1,
        reads: [PDF],
        ranges: [`bytes=8-${PDF.byteLength - 1}`],
        after: {
          found: Option.some({ file: FILE, owner: STORED_OWNER }),
          old: false,
          current: true,
        },
      });
    }),
);

it.effect(
  "reads from ZotLit Cloud with no cache when the store fails, and asks once in a load to update Android System WebView when OPFS refuses with SecurityError, on Android only",
  () =>
    Effect.gen(function* () {
      const ranges = serveR2();
      setMockPlatform({ isMobile: true, isAndroidApp: true });
      const refused = yield* openWith(ANNOTATION, {
        store: failingFind("SecurityError"),
        times: 2,
        reads: [[0, 4]],
      });
      const dead = yield* openWith(ANNOTATION, {
        store: failingFind(),
        reads: [[4, 4]],
      });
      setMockPlatform({ isAndroidApp: false, isIosApp: true });
      const iPhone = yield* openWith(ANNOTATION, {
        store: failingFind("SecurityError"),
        reads: [[8, 4]],
      });

      expect({
        refused: [refused.outcomes, refused.titles, refused.reads],
        dead: [dead.outcomes, dead.titles, dead.reads],
        iPhone: [iPhone.outcomes, iPhone.titles, iPhone.reads],
        ranges,
      }).toEqual({
        refused: [
          [{ kind: "reader" }, { kind: "reader" }],
          [m.notice_open_mobile_update_webview()],
          [PDF.slice(0, 4)],
        ],
        dead: [[{ kind: "reader" }], [], [PDF.slice(4, 8)]],
        iPhone: [[{ kind: "reader" }], [], [PDF.slice(8, 12)]],
        ranges: ["bytes=0-3", "bytes=4-7", "bytes=8-11"],
      });
    }),
);

it.effect(
  "drops the stored bytes of the old file when ZotLit Cloud holds another one, and opens the new one",
  () =>
    Effect.gen(function* () {
      serveR2();
      const folder = yield* filled(
        memoryStoreFolder(),
        { md5: OLD_MD5, size: PDF.byteLength },
        [[0, 8]],
      );

      const { outcome, opened, reads } = yield* openWith(ANNOTATION, {
        folder,
        reads: [[0, 4]],
      });
      const { found, old } = yield* storedIn(folder);

      expect({
        outcome,
        name: opened[0]?.source.name,
        reads,
        found,
        old,
      }).toEqual({
        outcome: { kind: "reader" },
        name: "Lovelace 2020.pdf",
        reads: [PDF.slice(0, 4)],
        found: Option.some({
          file: FILE,
          owner: { ...STORED_OWNER, name: "Lovelace 2020.pdf" },
        }),
        old: false,
      });
    }),
);

it.effect(
  "keeps what is stored when ZotLit Cloud no longer holds the file or the plan ended, and says why the rest does not load",
  () =>
    Effect.gen(function* () {
      serveR2();
      const cases = [];
      for (const reason of ["not-in-source", "plan-required"] as const) {
        const folder = yield* filled(memoryStoreFolder(), FILE, [[0, 8]]);
        const { outcome, titles, reads } = yield* openWith(ANNOTATION, {
          folder,
          locate: () =>
            Effect.succeed({ kind: "unavailable", reason: { kind: reason } }),
          reads: [
            [0, 8],
            [8, 8],
          ],
        });
        cases.push({ outcome, titles, reads, after: yield* storedIn(folder) });
      }

      expect(cases).toEqual([
        {
          outcome: { kind: "reader" },
          titles: [m.notice_open_mobile_not_in_cloud()],
          reads: [PDF.slice(0, 8), "gone"],
          after: {
            found: Option.some({ file: FILE, owner: STORED_OWNER }),
            old: false,
            current: true,
          },
        },
        {
          outcome: { kind: "reader" },
          titles: [m.notice_open_mobile_plan_required()],
          reads: [PDF.slice(0, 8), "refused"],
          after: {
            found: Option.some({ file: FILE, owner: STORED_OWNER }),
            old: false,
            current: true,
          },
        },
      ]);
    }),
);

it.effect(
  "adds its source resolver to the ZotLit Reader while the Reader is connected, and takes it back when the Reader goes or ZotLit unloads",
  () =>
    Effect.gen(function* () {
      const changes = yield* Queue.unbounded<"connected" | "absent">();
      const rounds = yield* Queue.unbounded<string>();
      const { layer, resolvers } = standOf({
        changes: Stream.fromQueue(changes),
      });
      const owners = yield* Effect.gen(function* () {
        yield* TargetOpener;
        const owners: string[][] = [];
        for (const status of ["connected", "absent", "connected"] as const) {
          yield* Queue.offer(changes, status);
          yield* Queue.take(rounds);
          owners.push(resolvers.map(({ owner }) => owner));
        }
        return owners;
      }).pipe(
        Effect.provide(layer),
        Effect.provideService(ConnectionRounds, {
          settled: (state) => Queue.offerUnsafe(rounds, state.status),
        }),
      );

      expect({ owners, unloaded: resolvers.length }).toEqual({
        owners: [["zotlit-attachment"], [], ["zotlit-attachment"]],
        unloaded: 0,
      });
    }),
);

it.effect(
  "hands the ZotLit Reader each attachment source under the owner zotlit-attachment and its name ZotLit, keyed by the indexed key",
  () =>
    Effect.gen(function* () {
      serveR2();
      const cloud = yield* openWith(ANNOTATION);
      const stored = yield* openWith(ANNOTATION, {
        folder: yield* filled(memoryStoreFolder(), FILE, [[0, PDF.byteLength]]),
      });

      expect(
        [...cloud.opened, ...stored.opened].map(({ source }) => [
          source.owner,
          source.ownerName,
          source.key,
        ]),
      ).toEqual([
        ["zotlit-attachment", "ZotLit", "ABCD2345"],
        ["zotlit-attachment", "ZotLit", "ABCD2345"],
      ]);
    }),
);

it.effect(
  "gives a restored source view a partly stored file that reads through the store, with the requests of a tap",
  () =>
    Effect.gen(function* () {
      const reads = [[0, PDF.byteLength]] as const;
      const tapRanges = serveR2();
      const tap = yield* openWith(ANNOTATION, {
        folder: yield* filled(memoryStoreFolder(), FILE, [[0, 8]]),
        reads,
      });
      const restoreRanges = serveR2();
      const folder = yield* filled(memoryStoreFolder(), FILE, [[0, 8]]);
      const restore = yield* restoreWith("ABCD2345", { folder, reads });
      const { source } = restore;

      expect({
        source: source && {
          kind: source.kind,
          key: source.key,
          name: source.name,
          owner: source.owner,
        },
        titles: restore.titles,
        locates: restore.locates.length,
        reads: restore.reads,
        ranges: restoreRanges,
        after: yield* storedIn(folder),
      }).toEqual({
        source: {
          kind: "ranged",
          key: "ABCD2345",
          name: STORED_OWNER.name,
          owner: "zotlit-attachment",
        },
        titles: [],
        locates: tap.locates.length,
        reads: tap.reads,
        ranges: tapRanges,
        after: {
          found: Option.some({ file: FILE, owner: STORED_OWNER }),
          old: false,
          current: true,
        },
      });
      expect(restoreRanges).toEqual([`bytes=8-${PDF.byteLength - 1}`]);
    }),
);

it.effect(
  "refuses a restore with the text of the notice that a tap shows, and shows no notice",
  () =>
    Effect.gen(function* () {
      const signedOut = yield* restoreWith("ABCD2345", {
        plan: "signed-out",
        device: cloudChosen(),
      });
      const offline = yield* restoreWith("ABCD2345", {
        locate: () =>
          Effect.succeed({ kind: "unavailable", reason: { kind: "offline" } }),
      });
      const unknown = yield* restoreWith("not a key");

      expect(
        [signedOut, offline, unknown].map(({ resolved, titles }) => [
          resolved,
          titles,
        ]),
      ).toEqual([
        [
          {
            refusal: {
              reason: "signed-out",
              message: m.notice_open_mobile_signed_out(),
            },
          },
          [],
        ],
        [
          {
            refusal: {
              reason: "offline",
              message: m.notice_open_mobile_offline(),
            },
          },
          [],
        ],
        [
          {
            refusal: {
              reason: "unknown",
              message: m.notice_attachment_open_failed(),
            },
          },
          [],
        ],
      ]);
    }),
);

it.effect(
  "evicts once the opens that the Reader shows have settled, and after no open it refuses or does not show",
  () =>
    Effect.gen(function* () {
      serveR2();
      const once = yield* openWith(ANNOTATION);
      const twice = yield* openWith(ANNOTATION, { times: 2 });
      const notShown = yield* openWith(ANNOTATION, { shows: false });
      const refused = yield* openWith(ANNOTATION, {
        cloud: false,
        apiKey: false,
      });
      const noReader = yield* openWith(ANNOTATION, { reader: "absent" });
      expect([
        [once.evictionsAtOpen, once.evictions],
        twice.outcomes.map(({ kind }) => kind),
        twice.evictions,
        notShown.evictions,
        refused.evictions,
        noReader.evictions,
      ]).toEqual([[0, 1], ["reader", "reader"], 1, 0, 0, 0]);
    }),
);

it("names the attachments that a source view of ZotLit shows in any tab", () => {
  const leaf = (state: unknown) => ({
    getViewState: () => ({
      type: "any",
      state: state as Record<string, unknown>,
    }),
  });
  expect(
    openAttachmentKeys([
      leaf({
        source: { owner: "zotlit-attachment", key: "ABCD2345", name: "A.pdf" },
      }),
      leaf({
        source: { owner: "another-plugin", key: "WXYZ6789", name: "B.pdf" },
      }),
      leaf({ file: "Notes/Lovelace.md" }),
      leaf({ source: { owner: "zotlit-attachment", key: "not a key" } }),
      leaf({ source: { owner: "zotlit-attachment", key: 2345 } }),
      leaf({ source: { key: "IJKL2345" } }),
      leaf({ source: "MNPQ2345" }),
      leaf("ABCD2345"),
      leaf(undefined),
      leaf({
        source: { owner: "zotlit-attachment", key: "EFGH2345", name: "C.pdf" },
      }),
    ]),
  ).toEqual(["ABCD2345", "EFGH2345"]);
});

it.effect(
  "writes nothing to the store when the replica cannot name the item of the attachment, so a kept item's file is never stored under another owner",
  () =>
    Effect.gen(function* () {
      serveR2();
      const folder = memoryStoreFolder();
      const opened = yield* openWith(ANNOTATION, {
        folder,
        replicaFails: true,
        reads: [[0, PDF.byteLength]],
      });
      const after = yield* Effect.scoped(
        Effect.gen(function* () {
          const store = yield* makeFileStore(folder);
          const found = yield* store.find(ANNOTATION.attachmentKey);
          const eviction = yield* store.evict(
            { kind: "clear" },
            {
              keptItems: [STORED_OWNER.itemKey],
              open: [],
            },
          );
          return {
            owners: Option.toArray(found).map(({ owner }) => owner.itemKey),
            freed: eviction.freed,
          };
        }),
      );
      expect({
        outcome: opened.outcome?.kind,
        read: opened.reads[0],
        ...after,
      }).toEqual({ outcome: "reader", read: PDF, owners: [], freed: 0 });
    }),
);

it.effect(
  "keeps the file of an open in use until the Reader has shown its tab, and no longer after",
  () =>
    Effect.scoped(
      Effect.gen(function* () {
        serveR2();
        const store = yield* makeFileStore(memoryStoreFolder());
        const context = yield* Effect.context<never>();
        const run = Effect.runPromiseWith(context);
        const clear = () =>
          run(
            Effect.map(
              store.evict({ kind: "clear" }, { keptItems: [], open: [] }),
              ({ freed }) => freed,
            ),
          );
        const freed: number[] = [];
        yield* openWith(ANNOTATION, {
          store,
          reads: [[0, PDF.byteLength]],
          whileShowing: async () => {
            await run(store.write(FILE, 0, PDF));
            freed.push(await clear());
          },
        });
        const afterShown = yield* Effect.promise(() => clear());
        freed.push(afterShown);
        expect(freed).toEqual([0, PDF.byteLength]);
      }),
    ),
);

/** A source that holds the PDF under another name, and records each locate. */
function otherSource(asked: string[]): FileSyncSource {
  const ranged: RangedSource = {
    kind: "ranged",
    md5: MD5,
    size: PDF.byteLength,
    read: (offset, length) =>
      Effect.succeed(PDF.slice(offset, offset + length)),
  };
  return {
    id: "webdav",
    shape: "ranged",
    need: Effect.succeed(null),
    locate: ({ key }) =>
      Effect.sync(() => {
        asked.push(key);
        return { kind: "file", name: "WebDAV 2020.pdf", source: ranged };
      }),
    network: () => Effect.succeed(ranged),
  };
}

it.effect(
  "opens a tap and a restore from the source that the stored choice names, and asks ZotLit Cloud nothing",
  () =>
    Effect.gen(function* () {
      const asked: string[] = [];
      const stand: Stand = {
        sources: [otherSource(asked)],
        device: deviceWith([[FILE_SYNC_SOURCE_KEY, "webdav"]]),
        reads: [[0, 4]],
      };
      const tap = yield* openWith(ANNOTATION, stand);
      const restore = yield* restoreWith("ABCD2345", stand);

      expect({
        tap: [tap.outcome, tap.opened[0]?.source.name, tap.reads],
        restore: [restore.source?.name, restore.reads],
        cloud: [...tap.locates, ...restore.locates],
        asked,
        titles: [...tap.titles, ...restore.titles],
      }).toEqual({
        tap: [{ kind: "reader" }, "WebDAV 2020.pdf", [PDF.slice(0, 4)]],
        restore: ["WebDAV 2020.pdf", [PDF.slice(0, 4)]],
        cloud: [],
        asked: ["ABCD2345", "ABCD2345"],
        titles: [],
      });
    }),
);

it.effect(
  "opens from Zotero storage when the stored choice is a source this build cannot offer, says so once, and keeps the choice",
  () =>
    Effect.gen(function* () {
      const device = cloudChosen();
      const { outcomes, titles, locates } = yield* openWith(ANNOTATION, {
        device,
        cloud: false,
        times: 2,
      });

      expect({
        outcomes,
        titles,
        locates,
        stored: device.loadLocalStorage(FILE_SYNC_SOURCE_KEY),
      }).toEqual({
        outcomes: [{ kind: "reader" }, { kind: "reader" }],
        titles: [
          m.notice_file_sync_fallback({
            chosen: m.settings_file_sync_zotlit_cloud(),
            source: m.settings_file_sync_zotero_storage(),
          }),
        ],
        locates: [],
        stored: "zotlit-cloud",
      });
    }),
);

/**
 * Zotero storage as a whole source that holds the PDF: each locate and each
 * download is counted, and `download` answers what the source downloads.
 */
function storageSource(
  counts: { locates: number; downloads: number },
  download: Effect.Effect<Uint8Array, SourceReadFailed> = Effect.succeed(PDF),
): FileSyncSource {
  return {
    id: "zotero-storage",
    shape: "whole",
    need: Effect.succeed(null),
    locate: () =>
      Effect.sync(() => {
        counts.locates++;
        return {
          kind: "file",
          name: "Storage 2020.pdf",
          source: {
            kind: "whole",
            md5: MD5,
            size: PDF.byteLength,
            download: downloadOfBytes(
              Effect.suspend(() => {
                counts.downloads++;
                return download;
              }),
            ),
          },
        };
      }),
  };
}

const fromStorage = (
  counts: { locates: number; downloads: number },
  stand: Stand = {},
): Stand => ({
  device: deviceWith([[FILE_SYNC_SOURCE_KEY, "zotero-storage"]]),
  ...stand,
  sources: [storageSource(counts)],
});

it.effect(
  "downloads a whole file once, writes it into the store, and opens it from the store as a whole stored file opens; the next open asks no source",
  () =>
    Effect.gen(function* () {
      const counts = { locates: 0, downloads: 0 };
      const folder = memoryStoreFolder();
      const stand = fromStorage(counts, {
        folder,
        reads: [[0, PDF.byteLength]],
      });
      const first = yield* openWith(ANNOTATION, stand);
      const afterFirst = { ...counts };
      const second = yield* openWith(ANNOTATION, stand);
      const stored = yield* storedIn(folder);

      expect({
        first: [first.outcome, first.titles, first.opened[0]?.source.kind],
        name: first.opened[0]?.source.name,
        reads: first.reads,
        afterFirst,
        second: [second.outcome, second.reads],
        counts,
        cloud: first.locates.length + second.locates.length,
        stored,
      }).toEqual({
        first: [{ kind: "reader" }, [], "ranged"],
        name: "Storage 2020.pdf",
        reads: [PDF],
        afterFirst: { locates: 1, downloads: 1 },
        second: [{ kind: "reader" }, [PDF]],
        counts: { locates: 1, downloads: 1 },
        cloud: 0,
        stored: {
          found: Option.some({
            file: FILE,
            owner: { ...STORED_OWNER, name: "Storage 2020.pdf" },
          }),
          old: false,
          current: true,
        },
      });
    }),
);

it.effect(
  "hands the Reader the downloaded file as a whole source only when the store fails",
  () =>
    Effect.gen(function* () {
      const counts = { locates: 0, downloads: 0 };
      const { outcome, opened } = yield* openWith(
        ANNOTATION,
        fromStorage(counts, { store: failingFind() }),
      );
      const [shown] = opened;
      if (shown?.source.kind !== "whole")
        return expect.fail("the Reader got no whole source");
      const bytes = yield* Effect.promise(() =>
        shown.source.kind === "whole"
          ? shown.source.read(new AbortController().signal)
          : Promise.reject(new Error("not whole")),
      );
      expect({ outcome, bytes, counts }).toEqual({
        outcome: { kind: "reader" },
        bytes: PDF,
        counts: { locates: 1, downloads: 1 },
      });
    }),
);

it.effect(
  "discards what the store took of a downloaded file when a write of it fails, and opens the file from memory",
  () =>
    Effect.gen(function* () {
      const counts = { locates: 0, downloads: 0 };
      const inner = yield* makeFileStore(memoryStoreFolder());
      const full: Store = {
        ...inner,
        stage: (part, offset, bytes) =>
          Effect.andThen(
            inner.stage(part, offset, bytes.subarray(0, bytes.byteLength / 2)),
            StoreFailed.make({ message: "The store is full" }),
          ),
      };
      const { outcome } = yield* openWith(
        ANNOTATION,
        fromStorage(counts, { store: full }),
      );
      expect({ outcome, stored: yield* inner.usage([]) }).toEqual({
        outcome: { kind: "reader" },
        stored: { kept: 0, notKept: 0 },
      });
    }),
);

it.effect("opens a whole stored file while signed out, with no request", () =>
  Effect.gen(function* () {
    const folder = yield* filled(memoryStoreFolder(), FILE, [
      [0, PDF.byteLength],
    ]);
    const { outcome, titles, locates, reads } = yield* openWith(ANNOTATION, {
      folder,
      plan: "signed-out",
      reads: [[0, PDF.byteLength]],
    });
    expect({ outcome, titles, locates: locates.length, reads }).toEqual({
      outcome: { kind: "reader" },
      titles: [],
      locates: 0,
      reads: [PDF],
    });
  }),
);

it.effect(
  "downloads nothing while the Reader cannot show the file, and tells a changed file with a sync of the library, and offline by its source",
  () =>
    Effect.gen(function* () {
      const noReader = { locates: 0, downloads: 0 };
      const absent = yield* openWith(
        ANNOTATION,
        fromStorage(noReader, { reader: "absent" }),
      );
      const failing = (reason: "changed" | "offline") => {
        const counts = { locates: 0, downloads: 0 };
        return openWith(ANNOTATION, {
          ...fromStorage(counts),
          sources: [
            storageSource(
              counts,
              Effect.fail(SourceReadFailed.make({ reason, message: reason })),
            ),
          ],
        });
      };
      const changed = yield* failing("changed");
      const offline = yield* failing("offline");
      expect({
        absent: [absent.titles, noReader],
        changed: [changed.titles, changed.syncs, changed.opened.length],
        offline: [offline.titles, offline.syncs],
      }).toEqual({
        absent: [
          [m.notice_open_mobile_reader_install()],
          { locates: 1, downloads: 0 },
        ],
        changed: [[m.notice_open_mobile_file_changed()], 1, 0],
        offline: [[m.notice_open_mobile_zotero_storage_offline()], 0],
      });
    }),
);

const md5Hex = (bytes: Uint8Array) =>
  Schema.decodeSync(Md5)(createHash("md5").update(bytes).digest("hex"));

const DAV_SECRET = "zotlit-webdav-password";
const DAV_SECRETS = new Map([[DAV_SECRET, "s3cret pass"]]);

const WEBDAV_CHOSEN = [
  [FILE_SYNC_SOURCE_KEY, "webdav"],
  [WEBDAV_KEYS.address, "https://dav.example.org/dav"],
  [WEBDAV_KEYS.user, "reader"],
  [WEBDAV_KEYS.password, DAV_SECRET],
] as const;

const webDavChosen = (without: readonly string[] = []) =>
  deviceWith(WEBDAV_CHOSEN.filter(([key]) => !without.includes(key)));

const davHolding = (
  options: Parameters<typeof davStand>[0] = {},
  entries: Parameters<typeof zipOf>[0] = [{ bytes: PDF, method: 8 }],
  md5: string = STORAGE_MD5,
) => {
  const stand = davStand(options);
  stand.files.set("ABCD2345.zip", zipOf(entries));
  stand.files.set("ABCD2345.prop", propXml(md5));
  return stand;
};

it.effect(
  "opens a PDF of My Library from the user's WebDAV server through the store, then from the store with no request",
  () =>
    Effect.gen(function* () {
      const folder = memoryStoreFolder();
      const webdav = davHolding();
      const first = yield* openWith(ANNOTATION, {
        folder,
        device: webDavChosen(),
        secrets: DAV_SECRETS,
        webdav,
        reads: [[0, PDF.byteLength]],
      });
      const sent = webdav.requests.length;
      const offline = davStand({ offline: true });
      const again = yield* openWith(ANNOTATION, {
        folder,
        device: webDavChosen(),
        secrets: DAV_SECRETS,
        webdav: offline,
        reads: [[0, PDF.byteLength]],
      });
      expect({
        first: [first.outcome, first.titles, first.reads, first.locates],
        signedIn: webdav.requests.every(({ signedIn }) => signedIn),
        sent,
        again: [again.outcome, again.titles, again.reads],
        offlineRequests: offline.requests.length,
      }).toEqual({
        first: [{ kind: "reader" }, [], [PDF], []],
        signedIn: true,
        sent: 3,
        again: [{ kind: "reader" }, [], [PDF]],
        offlineRequests: 0,
      });
    }),
);

it.effect(
  "tells what to set up when WebDAV is chosen and a value is missing, and reads from no other source",
  () =>
    Effect.gen(function* () {
      const titles = [];
      for (const missing of [
        [WEBDAV_KEYS.address],
        [WEBDAV_KEYS.user],
        [WEBDAV_KEYS.password],
      ]) {
        const webdav = davHolding();
        const {
          outcome,
          titles: told,
          locates,
          zotero,
        } = yield* openWith(ANNOTATION, {
          device: webDavChosen(missing),
          secrets: DAV_SECRETS,
          webdav,
        });
        titles.push([
          outcome,
          told,
          locates,
          zotero.length,
          webdav.requests.length,
        ]);
      }
      const notAddress = yield* openWith(ANNOTATION, {
        device: deviceWith([
          ...WEBDAV_CHOSEN,
          [WEBDAV_KEYS.address, "dav.example.org/dav"],
        ]),
        secrets: DAV_SECRETS,
      });
      const setup = [
        { kind: "failed" },
        [m.notice_open_mobile_webdav_setup()],
        [],
        0,
        0,
      ];
      expect({ titles, notAddress: notAddress.titles }).toEqual({
        titles: [setup, setup, setup],
        notAddress: [m.notice_open_mobile_webdav_setup()],
      });
    }),
);

it.effect(
  "tells each reason of the WebDAV server, and asks for a sync of the library when the server holds a newer file",
  () =>
    Effect.gen(function* () {
      const told = (webdav: ReturnType<typeof davStand>) =>
        Effect.map(
          openWith(ANNOTATION, {
            device: webDavChosen(),
            secrets: DAV_SECRETS,
            webdav,
          }),
          ({ titles, syncs, opened }) => [titles, syncs, opened.length],
        );
      const big = new Uint8Array(20 * 1024 * 1024 + 1);
      expect({
        missing: yield* told(davStand()),
        refused: yield* told(davHolding({ password: "other" })),
        digest: yield* told(
          davHolding({ password: "other", challenge: 'Digest realm="dav"' }),
        ),
        offline: yield* told(davStand({ offline: true })),
        unreadable: yield* told(davHolding({}, [{ bytes: PDF, flags: 0x1 }])),
        newer: yield* told(davHolding({}, undefined, MD5)),
        noRange: yield* told(davHolding({ ranges: false }, [{ bytes: big }])),
      }).toEqual({
        missing: [[m.notice_open_mobile_not_on_webdav()], 0, 0],
        refused: [[m.notice_open_mobile_webdav_refused()], 0, 0],
        digest: [[m.notice_open_mobile_webdav_digest()], 0, 0],
        offline: [[m.notice_open_mobile_webdav_offline()], 0, 0],
        unreadable: [[m.notice_open_mobile_unreadable_zip()], 0, 0],
        newer: [[m.notice_open_mobile_file_changed()], 1, 0],
        noRange: [[m.notice_open_mobile_webdav_no_range({ limit: 20 })], 0, 0],
      });
    }),
);

it.effect(
  "says that the device is out of space when the store cannot hold a whole file over 20 MiB for that reason",
  () =>
    Effect.gen(function* () {
      const big = new Uint8Array(20 * 1024 * 1024 + 1);
      const md5 = md5Hex(big);
      const inner = yield* makeFileStore(memoryStoreFolder());
      const full: Store = {
        ...inner,
        stage: () =>
          Effect.fail(
            StoreFailed.make({
              message: "QuotaExceededError: The quota has been exceeded.",
              errorName: "QuotaExceededError",
            }),
          ),
      };
      const { outcome, titles, opened } = yield* openWith(ANNOTATION, {
        device: deviceWith([[FILE_SYNC_SOURCE_KEY, "zotero-storage"]]),
        store: full,
        replicaFile: { md5, size: big.byteLength },
        sources: [
          {
            id: "zotero-storage",
            shape: "whole",
            need: Effect.succeed(null),
            locate: () =>
              Effect.succeed({
                kind: "file",
                name: "Storage 2020.pdf",
                source: {
                  kind: "whole",
                  md5,
                  size: big.byteLength,
                  download: downloadOfBytes(Effect.succeed(big)),
                },
              }),
          },
        ],
      });
      expect({
        outcome,
        titles,
        opened: opened.length,
        stored: yield* inner.usage([]),
      }).toEqual({
        outcome: { kind: "failed" },
        titles: [m.notice_attachment_open_device_full()],
        opened: 0,
        stored: { kept: 0, notKept: 0 },
      });
    }),
);

it.effect(
  "refuses a WebDAV file over 20 MiB when the store cannot hold it, as the Reader would hold it whole",
  () =>
    Effect.gen(function* () {
      const big = new Uint8Array(20 * 1024 * 1024 + 1);
      const webdav = davHolding({}, [{ bytes: big }], md5Hex(big));
      const { outcome, titles, opened } = yield* openWith(ANNOTATION, {
        device: webDavChosen(),
        secrets: DAV_SECRETS,
        webdav,
        store: failingFind(),
        replicaFile: { md5: md5Hex(big), size: null },
      });
      expect({
        outcome,
        titles,
        opened: opened.length,
        largest: Math.max(...webdav.requests.map(({ bytes }) => bytes)),
      }).toEqual({
        outcome: { kind: "failed" },
        titles: [m.notice_open_mobile_over_size({ limit: 20 })],
        opened: 0,
        largest: 4 * 1024 * 1024,
      });
    }),
);
