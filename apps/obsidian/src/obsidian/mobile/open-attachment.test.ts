import { expect, it } from "@effect/vitest";
import type { Scope } from "effect";
import {
  Clock,
  Deferred,
  Effect,
  Fiber,
  Layer,
  Option,
  Queue,
  Redacted,
  Schema,
  Stream,
} from "effect";
import { FetchHttpClient } from "effect/http";
import { TestClock } from "effect/testing";
// @vitest-environment happy-dom
import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { setFlagsFromString } from "node:v8";
import { runInNewContext } from "node:vm";
import type {
  App,
  PaneType,
  PluginManifest,
  RequestUrlParam,
  RequestUrlResponse,
  View,
  ViewState,
  WorkspaceLeaf,
} from "obsidian";
import { afterEach, vi } from "vitest";

import { AccountApiFailed } from "@zotlit/account/core/api.ts";
import { layerFileHttpClient } from "@zotlit/account/core/file-source.ts";
import type { FileLocation } from "@zotlit/account/core/files.ts";
import { CloudFiles } from "@zotlit/account/obsidian/cloud-files.ts";
import { answeringReader } from "@zotlit/annotations/__fixtures__/reader-answer.ts";
import { TargetOpener } from "@zotlit/annotations/obsidian/attachment-open/open-target.ts";
import type {
  OpenOutcome,
  OpenTarget,
} from "@zotlit/annotations/obsidian/attachment-open/open-target.ts";
import { readerHandshake } from "@zotlit/annotations/obsidian/reader-connection/handshake.ts";
import type { ReaderConnectionState } from "@zotlit/annotations/obsidian/reader-connection/service.ts";
import {
  ConnectionRounds,
  layerReaderConnection,
  ReaderConnection,
} from "@zotlit/annotations/obsidian/reader-connection/service.ts";
import { lineOrigins } from "@zotlit/cloud-contract/lines";
import type { Attachment, Item } from "@zotlit/db";
import { formatAnnotationSubpath } from "@zotlit/db";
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
import { Workspace } from "@zotlit/obsidian-kit/obsidian-workspace.ts";
import { showPluginPage } from "@zotlit/obsidian-kit/plugin-page.ts";
import { captureLogRecords } from "@zotlit/plugin-kernel/__fixtures__/log-capture.ts";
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
import type { FileIdentity } from "@zotlit/plugin-services/worker/attachment-file/source.ts";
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

import type { SourceFailure, SourceFile } from "./__fixtures__/file-sources.ts";
import {
  attachmentSources,
  deviceWith,
  otherSource,
  scriptedSource,
  serveR2,
  SOURCE_FAILURES,
  storageSource,
} from "./__fixtures__/file-sources.ts";
import {
  mobileFileSources,
  ZoteroStorageNetwork,
  WebDavNetwork,
} from "./file-sync.ts";
import type { MobileOpensShape, OpenRefusal } from "./open-attachment.ts";
import {
  EVICT_AFTER_OPEN,
  MobileOpens,
  OPEN_PENDING_SINCE_MINOR,
  layerMobileTargetOpener,
  openAttachmentKeys,
  refusalNotice,
  SOURCE_OWNER,
} from "./open-attachment.ts";
import type { OpenState } from "./open-progress.ts";

type ReaderApi = Extract<ReaderConnectionState, { status: "connected" }>["api"];
type PdfReader = NonNullable<ReturnType<ReaderApi["readerOf"]>>;
type DocumentSource = Parameters<ReaderApi["openSource"]>[0];
type SourceResolver = Parameters<ReaderApi["addSourceResolver"]>[0];
type RangedDocumentSource = Extract<
  DocumentSource,
  { readonly kind: "ranged" }
>;

const PDF = new TextEncoder().encode("%PDF-1.7 a small file");
const MD5 = Schema.decodeSync(Md5)(createHash("md5").update(PDF).digest("hex"));
const OLD_PDF = new TextEncoder().encode("%PDF-1.7 an old file!");
const OLD_MD5 = Schema.decodeSync(Md5)(
  createHash("md5").update(OLD_PDF).digest("hex"),
);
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
    { kind: "not-in-source", source: "zotlit-cloud" },
    [m.notice_open_mobile_not_in_cloud(), m.notice_open_mobile_web_action()],
  ],
  [
    { kind: "several-files" },
    [m.notice_open_mobile_several_files(), m.notice_open_mobile_web_action()],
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
    opened: [
      WEB,
      lineOrigins("beta").pricingUrl,
      showPluginPage("zotlit-reader"),
    ],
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

const pdfAs = (name: string) => (): SourceFile => ({
  md5: MD5,
  bytes: PDF,
  name,
});

const servePdf = () =>
  serveR2(pdfAs("Lovelace 2020.pdf"), (_key, range) => range).r2.asked;

const ZOTERO_KEY = "k3yOfTheSandboxReader012";

const cloudChosen = () => deviceWith([[FILE_SYNC_SOURCE_KEY, "zotlit-cloud"]]);

function zoteroStand(offline = false) {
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
    if (offline) return Promise.reject(new TypeError("Failed to fetch"));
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
    network: Layer.mergeAll(
      Layer.succeed(ZoteroStorageNetwork, {
        files: requestUrlHttpClient(send),
      }),
      Layer.succeed(FetchHttpClient.Fetch, async (input, init) => {
        if (offline) return Promise.reject(new TypeError("Failed to fetch"));
        const request = new Request(input, init);
        return request.url.startsWith(api.baseUrl)
          ? api.handle(request)
          : globalThis.fetch(input, init);
      }),
    ),
  };
}

interface Stand {
  readonly folder?: MemoryStoreFolder;
  readonly store?: Store;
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
  readonly changes?: Stream.Stream<"connected" | "absent">;
  readonly replicaFails?: boolean;
  readonly whileShowing?: () => Promise<void>;
  readonly device?: MemoryDeviceStorage;
  readonly sources?: readonly FileSyncSource[];
  readonly apiKey?: boolean;
  readonly secrets?: ReadonlyMap<string, string>;
  /** The user's WebDAV server; an empty one by default. */
  readonly webdav?: ReturnType<typeof davStand>;
  /** The md5 and size that the replica names for the attachment; those of PDF by default. */
  readonly replicaFile?: {
    readonly md5: Md5;
    readonly size: number | null;
  } | null;
  readonly zoteroOffline?: boolean;
  readonly readerMinor?: number;
  readonly handshake?: boolean;
  readonly whilePending?: () => Promise<void>;
  readonly readerResolvesPendingTabs?: boolean;
  readonly readerFails?: boolean;
  readonly readerReleases?: boolean;
  readonly readerWaits?: boolean;
  readonly readerAsksAfterPending?: boolean;
  readonly origin?: Origin;
}

type Origin = "library-view" | "note" | "another-pdf";

interface Shown {
  readonly state: ViewState;
  readonly eState: unknown;
}

const SOURCE_VIEW = "zotlit-pdf-source";

const sourceShown = (key: string): Shown => ({
  state: { type: SOURCE_VIEW, state: { source: { owner: SOURCE_OWNER, key } } },
  eState: {},
});

const NOTE: Shown = {
  state: { type: "markdown", state: { file: "Literature/Lovelace 2020.md" } },
  eState: {
    cursor: { from: { line: 12, ch: 4 }, to: { line: 12, ch: 4 } },
    scroll: 340,
  },
};

const OTHER_NOTE: Shown = {
  state: { type: "markdown", state: { file: "Drafts/Chapter 2.md" } },
  eState: {},
};

const LIBRARY_VIEW: Shown = {
  state: { type: "zotlit-library", state: {} },
  eState: {},
};

const NEW_TAB: Shown = { state: { type: "empty", state: {} }, eState: {} };

const OTHER_PDF = sourceShown("WXYZ2345");

const VIEWS_IN_TAB_HISTORY = new Set([NOTE.state.type, SOURCE_VIEW]);

const VIEWS_LENT_TO_AN_OPEN = new Set([
  ...VIEWS_IN_TAB_HISTORY,
  NEW_TAB.state.type,
]);

type ReaderExtension = Parameters<ReaderApi["addExtension"]>[0];

type AttachedReader = Parameters<
  NonNullable<ReaderExtension["attachSource"]>
>[0]["reader"];
type ReaderStateListener = Parameters<AttachedReader["state"]["subscribe"]>[0];

const drawAtOnce = (extensions: readonly ReaderExtension[], key: string) =>
  attachAtOnce(extensions, key, { outcome: "drawn" });

function attachAtOnce(
  extensions: readonly ReaderExtension[],
  key: string,
  {
    outcome,
    view = null,
  }: {
    readonly outcome: "drawn" | "waiting" | "failed" | "released" | "loading";
    readonly view?: View | null;
  },
) {
  for (const extension of extensions) {
    const listeners: (() => void)[] = [];
    const attached = extension.attachSource?.({
      reader: stubService<AttachedReader>("PdfReader", {
        on: (event: string, listener: (...args: never[]) => void) => {
          if (event === "page-rendered" && outcome === "drawn")
            listeners.push(() => listener());
          if (event === "waiting" && outcome === "waiting")
            listeners.push(() =>
              (listener as (event: { readonly pageIndex: number }) => void)({
                pageIndex: 0,
              }),
            );
          return () => {};
        },
        state: {
          get: () => ({ status: "loading", pageIndex: 0, pageCount: 0 }),
          subscribe: (listener: ReaderStateListener) => {
            if (outcome === "failed")
              listeners.push(() =>
                listener(
                  { status: "failed", pageIndex: 0, pageCount: 0 },
                  { status: "loading", pageIndex: 0, pageCount: 0 },
                ),
              );
            return () => {};
          },
        },
      }),
      host: stubService<
        Parameters<NonNullable<ReaderExtension["attachSource"]>>[0]["host"]
      >("ReaderSourceContext", {
        source: { key, name: "", owner: SOURCE_OWNER },
        view,
      }),
      subpath: null,
    });
    queueMicrotask(() => {
      for (const listener of listeners) listener();
      if (outcome === "released") attached?.[Symbol.dispose]();
    });
  }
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

const OTHER_ITEM_KEY = "OTHR2345";

const ASKING_CLOUD: OpenState = {
  kind: "fetching",
  from: "zotlit-cloud",
  received: 0,
  total: null,
};

function standOf(stand: Stand) {
  const notifier = testNotifier();
  const opened: { source: DocumentSource; options: unknown }[] = [];
  const locates: string[] = [];
  const evictions = { count: 0 };
  const syncs = { count: 0 };
  const resolvers: SourceResolver[] = [];
  const extensions: ReaderExtension[] = [];
  const pendings: { source: unknown; options: unknown }[] = [];
  const tabs = {
    leaves: [] as WorkspaceLeaf[],
    active: null as WorkspaceLeaf | null,
    current: null as WorkspaceLeaf | null,
    revealed: 0,
    detached: 0,
    answered: 0,
  };
  const activate = (leaf: WorkspaceLeaf) => {
    if (!tabs.leaves.includes(leaf)) return;
    tabs.active = leaf;
    tabs.current = leaf;
  };
  const navigators = new Map<
    WorkspaceLeaf,
    (next: Shown) => { readonly view: View; readonly signal: AbortSignal }
  >();
  const answers: (string | null)[] = [];
  const given: DocumentSource[] = [];
  const readers = new Map<View, PdfReader>();
  const shownReader = () =>
    stubService<PdfReader>("PdfReader", { navigate: async () => "shown" });
  const tabShowing = (shown: Shown) => {
    const viewOfTab = (): View =>
      stubService<View>("View", {
        get leaf() {
          return leaf;
        },
      });
    let now = {
      ...shown,
      view: viewOfTab(),
      asking: new AbortController(),
    };
    const history = {
      backHistory: [] as Shown[],
      forwardHistory: [] as Shown[],
      back: async () => {
        const entry = history.backHistory.pop();
        if (entry === undefined) return;
        history.forwardHistory.push({ state: now.state, eState: now.eState });
        show(entry);
      },
    };
    const show = (next: Shown) => {
      now.asking.abort();
      now = {
        ...next,
        view: viewOfTab(),
        asking: new AbortController(),
      };
      return { view: now.view, signal: now.asking.signal };
    };
    const navigate = (next: Shown) => {
      if (VIEWS_IN_TAB_HISTORY.has(now.state.type)) {
        history.backHistory.push({ state: now.state, eState: now.eState });
        history.forwardHistory = [];
      }
      return show(next);
    };
    const leaf: WorkspaceLeaf = stubService<WorkspaceLeaf>("WorkspaceLeaf", {
      get view() {
        return now.view;
      },
      history,
      isDeferred: false,
      getViewState: () => now.state,
      getEphemeralState: () => now.eState,
      setEphemeralState: (eState: unknown) => {
        now.eState = eState;
      },
      setViewState: async ({ popstate, ...state }, eState: unknown) => {
        const next = { state, eState };
        const shown =
          popstate || state.type === NEW_TAB.state.type
            ? show(next)
            : navigate(next);
        if (state.type === SOURCE_VIEW && !popstate)
          void ask(
            (state.state as { source: { key: string } }).source.key,
            shown,
          );
      },
      detach: () => {
        if (!tabs.leaves.includes(leaf)) return;
        now.asking.abort();
        readers.delete(now.view);
        tabs.detached++;
        const at = tabs.leaves.indexOf(leaf);
        tabs.leaves.splice(at, 1);
        if (tabs.current === leaf)
          tabs.current =
            tabs.leaves[Math.min(at, tabs.leaves.length - 1)] ?? null;
        if (tabs.active === leaf) tabs.active = tabs.current;
      },
    });
    tabs.leaves.push(leaf);
    navigators.set(leaf, navigate);
    return {
      leaf,
      history,
      navigate,
      shown: (): Shown => ({ state: now.state, eState: now.eState }),
      view: now.view,
      signal: now.asking.signal,
    };
  };
  const addTab = (key: string, shows: boolean) => {
    const tab = tabShowing(sourceShown(key));
    if (shows) readers.set(tab.view, shownReader());
    return tab;
  };
  const madeTab = (key: string) => {
    const made = addTab(key, false);
    activate(made.leaf);
    return made;
  };
  const placeOf = (origin: Origin) => {
    const library = tabShowing(LIBRARY_VIEW);
    const first =
      origin === "library-view"
        ? LIBRARY_VIEW
        : origin === "note"
          ? NOTE
          : OTHER_PDF;
    const start = origin === "library-view" ? library : tabShowing(first);
    if (origin === "another-pdf") readers.set(start.view, shownReader());
    const blank = tabShowing(NEW_TAB);
    activate(start.leaf);
    return { library, start, first, blank };
  };
  const place = stand.origin === undefined ? null : placeOf(stand.origin);
  const ask = (
    key: string,
    { view, signal }: { readonly view: View; readonly signal: AbortSignal },
  ): Promise<void> | undefined =>
    resolvers
      .at(-1)
      ?.resolve(key, signal)
      .then(
        (source) => {
          if (signal.aborted) return;
          given.push(source);
          if (!stand.readerReleases) readers.set(view, shownReader());
          attachAtOnce(extensions, key, {
            view,
            outcome: stand.readerReleases
              ? "released"
              : stand.readerFails
                ? "failed"
                : stand.readerWaits
                  ? "waiting"
                  : "drawn",
          });
        },
        (error: { readonly reason?: unknown }) => {
          answers.push(typeof error.reason === "string" ? error.reason : null);
        },
      );
  const api = stubService<ReaderApi>("ReaderApi", {
    api: { major: 1, minor: stand.readerMinor ?? OPEN_PENDING_SINCE_MINOR - 1 },
    readerVersion: "1.0.0",
    onClose: () => () => {},
    addExtension: (extension) => {
      extensions.push(extension);
      return () => {
        extensions.splice(extensions.indexOf(extension), 1);
      };
    },
    readerOf: (view) => (view ? (readers.get(view) ?? null) : null),
    openPending: async (source, options) => {
      pendings.push({ source, options });
      if (stand.shows === false) return false;
      const active = tabs.active;
      const lent =
        (options?.pane ?? false) === false &&
        active !== null &&
        VIEWS_LENT_TO_AN_OPEN.has(active.getViewState().type)
          ? navigators.get(active)
          : undefined;
      const tab = lent?.(sourceShown(source.key)) ?? madeTab(source.key);
      const asks = stand.readerResolvesPendingTabs === true;
      if (asks && !stand.readerAsksAfterPending) void ask(source.key, tab);
      await stand.whilePending?.();
      if (asks && stand.readerAsksAfterPending) void ask(source.key, tab);
      tabs.answered++;
      return true;
    },
    addSourceResolver: (resolver) => {
      resolvers.push(resolver);
      return () => {
        resolvers.splice(resolvers.indexOf(resolver), 1);
      };
    },
    openSource: async (source, options) => {
      opened.push({ source, options });
      await stand.whileShowing?.();
      if (stand.shows !== false) drawAtOnce(extensions, source.key);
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
  const zotero = zoteroStand(stand.zoteroOffline);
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
              Effect.succeed(
                stand.replicaFile === null
                  ? null
                  : {
                      mtime: 1_700_000_000_000,
                      ...(stand.replicaFile ?? {
                        md5: MD5,
                        size: PDF.byteLength,
                      }),
                    },
              )) as LibrarySource["Service"]["reads"]["AttachmentFile"],
            SourceIdentity: (() =>
              Effect.succeed({
                kind: "web-api",
                id: "web-api:7654321",
                userID: 7654321,
                username: "Sandbox Reader",
              })) as LibrarySource["Service"]["reads"]["SourceIdentity"],
            AttachmentSources: attachmentSources(stand, {
              linkMode: 0,
              path: "storage:Zotero 2020.pdf",
            }),
            ItemsByIndexedKeys: (({ indexedKeys }) =>
              Effect.succeed(
                new Map(
                  indexedKeys.map((key) => [
                    key,
                    stubService<Item>("Item", {
                      itemID: key === OTHER_ITEM_KEY ? 8 : 7,
                      key,
                    }),
                  ]),
                ),
              )) as LibrarySource["Service"]["reads"]["ItemsByIndexedKeys"],
            AttachmentsOf: (({ itemIDs }) =>
              Effect.succeed([
                stubService<Attachment>("Attachment", {
                  indexedKey: itemIDs[0] === 8 ? "EFGH2345" : "ABCD2345",
                  contentType: "application/pdf",
                  path: "storage:Zotero 2020.pdf",
                }),
              ])) as LibrarySource["Service"]["reads"]["AttachmentsOf"],
          }),
        }),
      ),
      stand.handshake
        ? layerReaderConnection(
            readerHandshake({ workspace: answeringReader(api) }, "zotlit"),
          )
        : Layer.succeed(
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
        Workspace,
        stubService<Workspace["Service"]>("Workspace", {
          leaves: Effect.sync(() => tabs.leaves.slice()),
          activeLeaf: Effect.sync(() => tabs.active),
          setActiveLeaf: (leaf) => Effect.sync(() => activate(leaf)),
          revealLeaf: (leaf) =>
            Effect.sync(() => {
              tabs.revealed++;
              if (tabs.leaves.includes(leaf)) tabs.current = leaf;
            }),
        }),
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
  const pressStop = (leaf: WorkspaceLeaf) => {
    activate(leaf);
    const { source } = leaf.getViewState().state as {
      readonly source: { readonly key: string };
    };
    const resolver = resolvers.at(-1);
    if (resolver?.stop)
      resolver.stop(source.key, stubService<View>("View", { leaf }));
    else leaf.detach();
  };
  return {
    layer: layer.pipe(Layer.provide(zotero.network)),
    notifier,
    pressStop,
    opened,
    locates,
    resolvers,
    extensions,
    pendings,
    tabs,
    addTab,
    place,
    answers,
    given,
    inPlace: () => {
      if (place !== null) activate(place.start.leaf);
    },
    inLibraryView: () => {
      if (place !== null) activate(place.library.leaf);
    },
    inNewTab: () => {
      if (place !== null) activate(place.blank.leaf);
    },
    tryAgainIn: (
      key: string,
      tab: { readonly view: View; readonly signal: AbortSignal },
    ) => {
      void ask(key, tab);
    },
    hideActiveBehindLibraryView: (hidden: "start" | "blank") => {
      if (place === null) return null;
      const tab = place[hidden];
      tabs.active = tab.leaf;
      tabs.current = place.library.leaf;
      return tab;
    },
    evictions,
    syncs,
    zotero: zotero.api,
  };
}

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

const storageChosen = () =>
  deviceWith([[FILE_SYNC_SOURCE_KEY, "zotero-storage"]]);

const answering =
  (kind: "plan-required" | "not-in-source" | "offline") =>
  (): Effect.Effect<FileLocation> =>
    Effect.succeed({ kind: "unavailable", reason: { kind } });

it.effect(
  "opens My Library with no choice from ZotLit Cloud in every account state, from Zotero storage on a release build or once chosen, and a group library from Zotero storage always",
  () =>
    Effect.gen(function* () {
      const group = {
        kind: "attachment",
        attachmentKey: "ABCD2345g7",
      } as const;
      servePdf();
      const cases = {
        release: yield* openWith(ANNOTATION, { cloud: false }),
        releaseGroup: yield* openWith(group, { cloud: false }),
        signedOut: yield* openWith(ANNOTATION, { plan: "signed-out" }),
        noPlan: yield* openWith(ANNOTATION, {
          plan: "none",
          locate: answering("plan-required"),
        }),
        unknown: yield* openWith(ANNOTATION, { plan: "unknown" }),
        active: yield* openWith(ANNOTATION, { plan: "active" }),
        storageChosen: yield* openWith(ANNOTATION, {
          plan: "signed-out",
          device: storageChosen(),
        }),
        group: yield* openWith(group, { plan: "signed-out" }),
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
          titles: [m.notice_open_mobile_signed_out()],
          cloud: 0,
          zotero: [],
          name: undefined,
          outcome: { kind: "failed" },
        },
        noPlan: {
          titles: [m.notice_open_mobile_plan_required()],
          cloud: 1,
          zotero: [],
          name: undefined,
          outcome: { kind: "failed" },
        },
        unknown: {
          titles: [],
          cloud: 1,
          zotero: [],
          name: "Lovelace 2020.pdf",
          outcome: { kind: "reader" },
        },
        active: {
          titles: [],
          cloud: 1,
          zotero: [],
          name: "Lovelace 2020.pdf",
          outcome: { kind: "reader" },
        },
        storageChosen: {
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
      });
    }),
);

it.effect(
  "tells a user with no choice what ZotLit Cloud needs with its action, and that Attachment file source reads from Zotero storage once changed",
  () =>
    Effect.gen(function* () {
      const cases = {
        signedOut: yield* openWith(ANNOTATION, { plan: "signed-out" }),
        noPlan: yield* openWith(ANNOTATION, {
          plan: "none",
          locate: answering("plan-required"),
        }),
        notHeld: yield* openWith(ANNOTATION, {
          plan: "active",
          locate: answering("not-in-source"),
        }),
      };

      expect(
        Object.fromEntries(
          Object.entries(cases).map(([name, { notices }]) => [
            name,
            notices.map(({ title, lines, actions }) => ({
              title,
              lines: lines ?? [],
              actions: (actions ?? []).map(({ label }) => label),
            })),
          ]),
        ),
      ).toEqual({
        signedOut: [
          {
            title: m.notice_open_mobile_signed_out(),
            lines: [m.notice_open_mobile_use_zotero_storage()],
            actions: [m.settings_account_sign_in_action()],
          },
        ],
        noPlan: [
          {
            title: m.notice_open_mobile_plan_required(),
            lines: [m.notice_open_mobile_use_zotero_storage()],
            actions: [m.notice_open_mobile_plans_action()],
          },
        ],
        notHeld: [
          {
            title: m.notice_open_mobile_not_in_cloud(),
            lines: [],
            actions: [m.notice_open_mobile_web_action()],
          },
        ],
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
      const ranges = servePdf();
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
  "fails every read of a partial file when ZotLit Cloud is offline",
  () =>
    Effect.gen(function* () {
      const ranges = servePdf();
      const folder = yield* filled(memoryStoreFolder(), FILE, [[0, 8]]);
      using logs = captureLogRecords("debug");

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
        titles: [],
        locates: 2,
        reads: ["offline", "offline"],
        ranges: [],
      });
      expect(
        logs.records
          .filter(({ rawMessage }) => /range|fromStore/i.test(rawMessage))
          .map(({ level, rawMessage, properties }) => [
            level,
            rawMessage,
            properties["offset"] ?? properties["begin"],
            properties["length"] ?? properties["end"],
          ]),
      ).toEqual([
        ["info", "The Reader asked for its first range", 0, 8],
        [
          "debug",
          "readRange of a store-backed source started its first read",
          0,
          8,
        ],
        ["warning", "A range that the Reader asked for failed", 0, 8],
        ["warning", "A range that the Reader asked for failed", 8, 8],
      ]);
    }),
);

it.effect(
  "downloads the requested range again when only part of the file is stored",
  () =>
    Effect.gen(function* () {
      const ranges = servePdf();
      const stored = yield* openWith(ANNOTATION, {
        folder: yield* filled(memoryStoreFolder(), FILE, [[0, 8]]),
        reads: [[0, 8]],
      });
      expect({
        locates: stored.locates.length,
        reads: stored.reads,
        ranges: [...ranges],
      }).toEqual({
        locates: 1,
        reads: [PDF.slice(0, 8)],
        ranges: ["bytes=0-7"],
      });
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
        ranges: ["bytes=0-7", `bytes=0-${PDF.byteLength - 1}`],
        after: {
          found: Option.some({ file: FILE, owner: STORED_OWNER }),
          old: false,
          current: true,
        },
      });
    }),
);

it.effect(
  "asks ZotLit Cloud no address for a missing range of a partly stored file once its open was stopped",
  () =>
    Effect.gen(function* () {
      const ranges = servePdf();
      const t = standOf({
        device: cloudChosen(),
        readerMinor: OPEN_PENDING_SINCE_MINOR,
        changes: Stream.make("connected"),
        folder: yield* filled(memoryStoreFolder(), FILE, [[0, 8]]),
      });
      return yield* Effect.gen(function* () {
        const { openItem, stop } = yield* MobileOpens;
        openItem(ITEM_KEY, false);
        while (t.pendings.length === 0) yield* Effect.yieldNow;
        const answer = yield* resolveOnce(t);
        stop(ITEM_KEY);
        const read =
          answer.kind === "source" && answer.source.kind === "ranged"
            ? yield* Effect.promise(() =>
                answer.source.kind === "ranged"
                  ? answer.source.read(8, 8, new AbortController().signal).then(
                      () => "read",
                      () => "refused",
                    )
                  : Promise.resolve("whole"),
              )
            : answer.kind;
        expect({ read, locates: t.locates.length, ranges }).toEqual({
          read: "refused",
          locates: 0,
          ranges: [],
        });
      }).pipe(Effect.provide(t.layer));
    }),
);

const expiresIn = (ms: number) => () =>
  Effect.map(Clock.currentTimeMillis, (now): FileLocation => ({
    kind: "located",
    file: {
      url: "https://r2.test/raw/ABCD2345",
      expiresAt: now + ms,
      size: PDF.byteLength,
      md5: MD5,
      name: "Lovelace 2020.pdf",
    },
  }));

const partlyStored = (locate?: Stand["locate"]) =>
  Effect.map(filled(memoryStoreFolder(), FILE, [[0, 8]]), (folder) =>
    standOf({
      device: cloudChosen(),
      readerMinor: OPEN_PENDING_SINCE_MINOR,
      changes: Stream.make("connected"),
      folder,
      ...(locate && { locate }),
    }),
  );

const rangedOf = (t: ReturnType<typeof standOf>) =>
  Effect.gen(function* () {
    const { openItem } = yield* MobileOpens;
    openItem(ITEM_KEY, false);
    while (t.pendings.length === 0) yield* Effect.yieldNow;
    const answer = yield* resolveOnce(t);
    if (answer.kind !== "source" || answer.source.kind !== "ranged")
      return expect.fail("The open gave no ranged source");
    const { source } = answer;
    return (offset: number, length: number) =>
      Effect.promise(() =>
        source.read(offset, length, new AbortController().signal).then(
          (bytes): Uint8Array | string => bytes,
          (error: unknown) => String(error),
        ),
      );
  });

it.effect(
  "reads a missing page of a partly stored file minutes after page 1 was drawn, as the tab of an open that ended at page 1 stays live",
  () =>
    Effect.gen(function* () {
      const ranges = servePdf();
      const t = yield* partlyStored();
      return yield* Effect.gen(function* () {
        const { opens } = yield* MobileOpens;
        const read = yield* rangedOf(t);
        const first = yield* read(0, 8);
        drawAtOnce(t.extensions, ATTACHMENT_KEY);
        yield* Effect.promise(() => Promise.resolve());
        const afterDrawn = opens.itemState(ITEM_KEY);
        yield* TestClock.adjust("5 minutes");
        const later = yield* read(8, 8);
        expect({
          first,
          afterDrawn,
          later,
          locates: t.locates.length,
          ranges,
        }).toEqual({
          first: PDF.slice(0, 8),
          afterDrawn: null,
          later: PDF.slice(8, 16),
          locates: 1,
          ranges: ["bytes=0-7", "bytes=8-15"],
        });
      }).pipe(Effect.provide(t.layer));
    }),
);

it.effect(
  "asks ZotLit Cloud one address for the missing ranges of an open, and a new one once when that address has expired",
  () =>
    Effect.gen(function* () {
      const ranges = servePdf();
      const t = yield* partlyStored(expiresIn(10 * 60_000));
      return yield* Effect.gen(function* () {
        const read = yield* rangedOf(t);
        const steps: [string, number, Uint8Array | string][] = [];
        const step = (name: string, offset: number, length: number) =>
          Effect.map(read(offset, length), (bytes) => {
            steps.push([name, t.locates.length, bytes]);
          });
        yield* step("unverified", 0, 8);
        yield* step("first gap", 8, 4);
        yield* TestClock.adjust("9 minutes");
        yield* step("second gap", 12, 4);
        yield* TestClock.adjust("1 minute");
        yield* step("gap after expiry", 16, 4);
        yield* step("gap after renewal", 20, 1);
        expect({ steps, ranges }).toEqual({
          steps: [
            ["unverified", 1, PDF.slice(0, 8)],
            ["first gap", 1, PDF.slice(8, 12)],
            ["second gap", 1, PDF.slice(12, 16)],
            ["gap after expiry", 2, PDF.slice(16, 20)],
            ["gap after renewal", 2, PDF.slice(20, 21)],
          ],
          ranges: [
            "bytes=0-7",
            "bytes=8-11",
            "bytes=12-15",
            "bytes=16-19",
            "bytes=20-20",
          ],
        });
      }).pipe(Effect.provide(t.layer));
    }),
);

it.effect(
  "asks ZotLit Cloud one new address for two missing ranges that start at the same instant after the address expired",
  () =>
    Effect.gen(function* () {
      servePdf();
      const renewed = yield* Deferred.make<void>();
      let asked = 0;
      const t = yield* partlyStored(() =>
        asked++ === 0
          ? expiresIn(10 * 60_000)()
          : Deferred.await(renewed).pipe(
              Effect.andThen(expiresIn(10 * 60_000)()),
            ),
      );
      return yield* Effect.gen(function* () {
        const read = yield* rangedOf(t);
        const first = yield* read(8, 4);
        yield* TestClock.adjust("11 minutes");
        const both = yield* Effect.forkChild(
          Effect.all([read(12, 4), read(16, 4)], { concurrency: 2 }),
        );
        while (t.locates.length < 2) yield* Effect.yieldNow;
        yield* Deferred.succeed(renewed, undefined);
        const reads = yield* Fiber.join(both);
        expect({ first, reads, locates: t.locates.length }).toEqual({
          first: PDF.slice(8, 12),
          reads: [PDF.slice(12, 16), PDF.slice(16, 20)],
          locates: 2,
        });
      }).pipe(Effect.provide(t.layer));
    }),
);

it.effect(
  "asks for a fresh address for a partial file even while the plan is unknown",
  () =>
    Effect.gen(function* () {
      const ranges = servePdf();
      const cases = [];
      for (const network of ["online", "offline"] as const) {
        const { outcome, titles, locates, reads } = yield* openWith(
          ANNOTATION,
          {
            folder: yield* filled(memoryStoreFolder(), FILE, [[0, 8]]),
            plan: "unknown",
            ...(network === "offline" && {
              locate: () =>
                Effect.succeed({
                  kind: "unavailable",
                  reason: { kind: "offline" },
                }),
            }),
            reads: [[0, 8]],
          },
        );
        cases.push({
          network,
          outcome,
          titles,
          locates: locates.length,
          reads,
        });
      }

      expect({ cases, ranges }).toEqual({
        cases: ["online", "offline"].map((network) => ({
          network,
          outcome: { kind: "reader" },
          titles: [],
          locates: 1,
          reads: [network === "online" ? PDF.slice(0, 8) : "offline"],
        })),
        ranges: ["bytes=0-7"],
      });
    }),
);

it.effect(
  "reads from ZotLit Cloud with no cache when the store fails, and asks once in a load to update Android System WebView when OPFS refuses with SecurityError, on Android only",
  () =>
    Effect.gen(function* () {
      const ranges = servePdf();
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
      servePdf();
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
  "keeps what is stored when ZotLit Cloud no longer holds the file or the plan ended: a plan that the last account read shows ended asks first and says so at the open, and else a read of the rest fails with the reason",
  () =>
    Effect.gen(function* () {
      servePdf();
      const cases = [];
      for (const [reason, plan] of [
        ["not-in-source", "active"],
        ["plan-required", "active"],
        ["plan-required", "none"],
      ] as const) {
        const folder = yield* filled(memoryStoreFolder(), FILE, [[0, 8]]);
        const { outcome, titles, reads, locates } = yield* openWith(
          ANNOTATION,
          {
            folder,
            plan,
            locate: () =>
              Effect.succeed({ kind: "unavailable", reason: { kind: reason } }),
            reads: [
              [0, 8],
              [8, 8],
            ],
          },
        );
        cases.push({
          outcome,
          titles,
          reads,
          locates: locates.length,
          after: yield* storedIn(folder),
        });
      }

      const kept = {
        found: Option.some({ file: FILE, owner: STORED_OWNER }),
        old: false,
        current: false,
      };
      expect(cases).toEqual([
        {
          outcome: { kind: "reader" },
          titles: [],
          reads: ["gone", "gone"],
          locates: 2,
          after: kept,
        },
        {
          outcome: { kind: "reader" },
          titles: [],
          reads: ["refused", "refused"],
          locates: 2,
          after: kept,
        },
        {
          outcome: { kind: "failed" },
          titles: [m.notice_open_mobile_plan_required()],
          reads: [],
          locates: 1,
          after: kept,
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
      servePdf();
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
      const tapRanges = servePdf();
      const tap = yield* openWith(ANNOTATION, {
        folder: yield* filled(memoryStoreFolder(), FILE, [[0, 8]]),
        reads,
      });
      const restoreRanges = servePdf();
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
      expect(restoreRanges).toEqual([`bytes=0-${PDF.byteLength - 1}`]);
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
      servePdf();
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

it("names the attachments that a source view of ZotLit shows in any tab, from its view state alone, so also in a tab that has not loaded yet", () => {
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
      servePdf();
      const folder = memoryStoreFolder();
      const opened = yield* openWith(ANNOTATION, {
        folder,
        replicaFails: true,
        reads: [[0, PDF.byteLength]],
      });
      const after = yield* Effect.scoped(
        Effect.gen(function* () {
          const store = yield* makeFileStore(folder);
          yield* store.setKept(STORED_OWNER.itemKey, true);
          const found = yield* store.find(ANNOTATION.attachmentKey);
          const eviction = yield* store.evict(
            { kind: "clear" },
            {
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
        servePdf();
        const store = yield* makeFileStore(memoryStoreFolder());
        const context = yield* Effect.context<never>();
        const run = Effect.runPromiseWith(context);
        const clear = () =>
          run(
            Effect.map(
              store.evict({ kind: "clear" }, { open: [] }),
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

it.effect(
  "opens a tap and a restore from the source that the stored choice names, and asks ZotLit Cloud nothing",
  () =>
    Effect.gen(function* () {
      const asked: string[] = [];
      const stand: Stand = {
        sources: [otherSource(asked, pdfAs("WebDAV 2020.pdf"))],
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

const counted = (counts: { locates: number; downloads: number }) => ({
  onLocate: () => {
    counts.locates++;
  },
  onDownload: () => {
    counts.downloads++;
  },
});

const fromStorage = (
  counts: { locates: number; downloads: number },
  stand: Stand = {},
): Stand => ({
  device: deviceWith([[FILE_SYNC_SOURCE_KEY, "zotero-storage"]]),
  ...stand,
  sources: [storageSource(pdfAs("Storage 2020.pdf"), counted(counts))],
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
      expect({ outcome, stored: yield* inner.usage }).toEqual({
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
            storageSource(pdfAs("Storage 2020.pdf"), {
              ...counted(counts),
              download: () =>
                Effect.fail(SourceReadFailed.make({ reason, message: reason })),
            }),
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
  md5: string = MD5,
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
        newer: yield* told(davHolding({}, undefined, OLD_MD5)),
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
        stored: yield* inner.usage,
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

const OLD_FILE: FileIdentity = { md5: OLD_MD5, size: OLD_PDF.byteLength };

const storedWhole = (file: FileIdentity, bytes: Uint8Array) =>
  Effect.scoped(
    Effect.gen(function* () {
      const folder = memoryStoreFolder();
      const store = yield* makeFileStore(folder);
      yield* store.open(file, STORED_OWNER);
      yield* store.write(file, 0, bytes);
      return folder;
    }),
  );

const holdingsOf = (folder: MemoryStoreFolder) =>
  Effect.scoped(
    Effect.gen(function* () {
      const store = yield* makeFileStore(folder);
      const old = yield* store.read(OLD_FILE, 0, OLD_PDF.byteLength);
      const current = yield* store.read(FILE, 0, PDF.byteLength);
      return {
        old: Option.isSome(old),
        current: Option.isSome(current),
        usage: yield* store.usage,
      };
    }),
  );

type SourceKind = "zotlit-cloud" | "zotero-storage" | "webdav";

const SOURCE_KINDS: SourceKind[] = ["zotlit-cloud", "zotero-storage", "webdav"];

const sourceStand = (kind: SourceKind, online: boolean) => {
  const r2 = servePdf();
  switch (kind) {
    case "zotlit-cloud":
      return {
        stand: online
          ? {}
          : {
              locate: () =>
                Effect.succeed({
                  kind: "unavailable",
                  reason: { kind: "offline" },
                } as const),
            },
        sent: (opened: { readonly locates: readonly string[] }) =>
          opened.locates.length + r2.length,
        offline: m.notice_open_mobile_offline(),
      };
    case "zotero-storage":
      return {
        stand: {
          device: deviceWith([[FILE_SYNC_SOURCE_KEY, "zotero-storage"]]),
          zoteroOffline: !online,
        },
        sent: (opened: { readonly zotero: readonly unknown[] }) =>
          opened.zotero.length,
        offline: m.notice_open_mobile_zotero_storage_offline(),
      };
    case "webdav": {
      const webdav = online ? davHolding() : davStand({ offline: true });
      return {
        stand: { device: webDavChosen(), secrets: DAV_SECRETS, webdav },
        sent: () => webdav.requests.length,
        offline: m.notice_open_mobile_webdav_offline(),
      };
    }
  }
};

const openStored = (
  kind: SourceKind,
  [file, bytes]: readonly [FileIdentity, Uint8Array],
  {
    online = true,
    replicaFile,
  }: Pick<Stand, "replicaFile"> & { readonly online?: boolean } = {},
) =>
  Effect.gen(function* () {
    const folder = yield* storedWhole(file, bytes);
    const source = sourceStand(kind, online);
    using logs = captureLogRecords("info");
    const opened = yield* openWith(ANNOTATION, {
      ...source.stand,
      folder,
      reads: [[0, PDF.byteLength]],
      ...(replicaFile === undefined ? {} : { replicaFile }),
    });
    const compared = logs.records.find(({ rawMessage }) =>
      rawMessage.startsWith("An open compared the stored file"),
    )?.properties;
    const held = yield* holdingsOf(folder);
    return {
      sent: source.sent(opened),
      offline: source.offline,
      seen: {
        outcome: opened.outcome,
        shown: opened.reads.map((read) =>
          typeof read === "string" ? read : new TextDecoder().decode(read),
        ),
        located: logs.records.filter(
          ({ rawMessage }) =>
            rawMessage === "The source answered where the file is",
        ).length,
        notices: opened.notices.map(({ title, lines }) => ({ title, lines })),
        held,
        compared: [
          compared?.["storedMd5"],
          compared?.["replicaMd5"],
          compared?.["path"],
        ],
      },
    };
  });

const SHOWN = new TextDecoder().decode(PDF);

it.effect.each(SOURCE_KINDS)(
  "reuses a verified file of %s only with the current digest",
  (kind) =>
    Effect.gen(function* () {
      const same = yield* openStored(kind, [FILE, PDF]);
      const unnamed = yield* openStored(kind, [FILE, PDF], {
        replicaFile: null,
        online: false,
      });
      expect(unnamed.seen.shown).toEqual([]);
      expect(unnamed.seen.outcome).toEqual({ kind: "failed" });
      expect(same.sent).toBe(0);
      expect(same.seen).toEqual({
        outcome: { kind: "reader" },
        shown: [SHOWN],
        located: 0,
        notices: [],
        held: {
          old: false,
          current: true,
          usage: { kept: 0, notKept: PDF.byteLength },
        },
        compared: [MD5, MD5, "stored"],
      });
    }),
);

it.effect.each(SOURCE_KINDS)(
  "opens the file that the online library names when %s holds a newer one than the whole stored file, and drops the old one",
  (kind) =>
    Effect.gen(function* () {
      const newer = yield* openStored(kind, [OLD_FILE, OLD_PDF]);
      expect(newer.sent).toBeGreaterThan(0);
      expect(newer.seen).toEqual({
        outcome: { kind: "reader" },
        shown: [SHOWN],
        located: 1,
        notices: [],
        held: {
          old: false,
          current: true,
          usage: { kept: 0, notKept: PDF.byteLength },
        },
        compared: [OLD_MD5, MD5, "locate"],
      });
    }),
);

it.effect.each(SOURCE_KINDS)(
  "refuses the older file when %s cannot be reached",
  (kind) =>
    Effect.gen(function* () {
      const { seen, offline } = yield* openStored(kind, [OLD_FILE, OLD_PDF], {
        online: false,
      });
      expect(seen).toEqual({
        outcome: { kind: "failed" },
        shown: [],
        located: 1,
        notices: [{ title: offline, lines: undefined }],
        held: {
          old: true,
          current: false,
          usage: { kept: 0, notKept: OLD_PDF.byteLength },
        },
        compared: [OLD_MD5, MD5, "locate"],
      });
    }),
);

it.effect.each(SOURCE_KINDS)(
  "says the PDF was replaced when a tab shows the whole stored file of %s and Keep on this device completes the newer one",
  (kind) =>
    Effect.scoped(
      Effect.gen(function* () {
        const folder = yield* storedWhole(OLD_FILE, OLD_PDF);
        const store = yield* makeFileStore(folder);
        const context = yield* Effect.context<never>();
        const run = Effect.runPromiseWith(context);
        const { reads } = yield* openWith(ANNOTATION, {
          ...sourceStand(kind, true).stand,
          store,
          replicaFile: { md5: OLD_MD5, size: OLD_PDF.byteLength },
          whileShowing: () =>
            run(
              Effect.gen(function* () {
                yield* store.open(FILE, STORED_OWNER);
                const part = yield* store.begin(FILE, STORED_OWNER);
                yield* store.stage(part, 0, PDF);
                yield* store.commit(part);
              }),
            ),
          reads: [[0, OLD_PDF.byteLength]],
        });
        expect(reads).toEqual(["changed"]);
      }),
    ),
);

const OFFLINE_NOTICE: Record<SourceKind, () => string> = {
  "zotlit-cloud": () => m.notice_open_mobile_offline(),
  "zotero-storage": () => m.notice_open_mobile_zotero_storage_offline(),
  webdav: () => m.notice_open_mobile_webdav_offline(),
};

const NEWER_PDF: SourceFile = { md5: MD5, bytes: PDF, name: "Zotero 2020.pdf" };

const decoded = (reads: readonly (Uint8Array | string)[]) =>
  reads.map((read) =>
    typeof read === "string" ? read : new TextDecoder().decode(read),
  );

const openThrough = (
  kind: SourceKind,
  failure: SourceFailure | "unreachable" | null,
  { folder, log = [] }: { folder: MemoryStoreFolder; log?: string[] },
) =>
  Effect.gen(function* () {
    const open = openWith(ANNOTATION, {
      folder,
      device: deviceWith([[FILE_SYNC_SOURCE_KEY, kind]]),
      sources: [scriptedSource(kind, NEWER_PDF, { failure, log })],
      reads:
        failure === null
          ? [[0, PDF.byteLength]]
          : [
              [0, HALF],
              [HALF, PDF.byteLength - HALF],
            ],
    });
    if (failure !== "waits-until-stopped") {
      const { outcome, reads, notices } = yield* open;
      return Option.some({
        outcome,
        shown: decoded(reads),
        notices: notices.map(({ title, lines }) => ({ title, lines })),
      });
    }
    const running = yield* Effect.forkChild(open);
    while (!log.includes("waiting")) yield* Effect.yieldNow;
    yield* Fiber.interrupt(running);
    return Option.none();
  });

const storeOf = (folder: MemoryStoreFolder) =>
  Effect.scoped(
    Effect.gen(function* () {
      const store = yield* makeFileStore(folder);
      const found = yield* store.find("ABCD2345");
      const old = yield* store.read(OLD_FILE, 0, OLD_PDF.byteLength);
      const current = yield* store.read(FILE, 0, PDF.byteLength);
      return {
        found: Option.map(found, ({ file }) => file.md5),
        old: Option.isSome(old),
        current: Option.isSome(current),
        usage: yield* store.usage,
      };
    }),
  );

const HALF = Math.floor(PDF.byteLength / 2);

it.effect.each(
  SOURCE_KINDS.flatMap((kind) =>
    SOURCE_FAILURES.map((failure) => [kind, failure] as const),
  ),
)(
  "does not fall back to an older file when the newer one from %s fails as %s",
  ([kind, failure]) =>
    Effect.gen(function* () {
      const folder = yield* storedWhole(OLD_FILE, OLD_PDF);
      const first = yield* openThrough(kind, failure, { folder });
      const afterFirst = yield* storeOf(folder);
      const offline = yield* openThrough(kind, "unreachable", { folder });
      const ranged = kind === "zotlit-cloud";
      const refused = (title: string | null) => ({
        outcome: { kind: "failed" },
        shown: [],
        notices: title === null ? [] : [{ title, lines: undefined }],
      });
      const seenFirst = (): Option.Option<unknown> => {
        if (failure === "waits-until-stopped") return Option.none();
        if (!ranged)
          return Option.some(
            refused(failure === "refused" ? null : OFFLINE_NOTICE[kind]()),
          );
        return Option.some({
          outcome: { kind: "reader" },
          shown:
            failure === "offline-at-half"
              ? [SHOWN.slice(0, HALF), "offline"]
              : Array(2).fill(failure === "refused" ? "refused" : "offline"),
          notices: [],
        });
      };
      expect({ first, afterFirst, offline }).toEqual({
        first: seenFirst(),
        afterFirst: {
          found: Option.some(OLD_MD5),
          old: true,
          current: false,
          usage: {
            kept: 0,
            notKept:
              OLD_PDF.byteLength +
              (ranged && failure === "offline-at-half" ? HALF : 0),
          },
        },
        offline: Option.some(refused(OFFLINE_NOTICE[kind]())),
      });
      const afterOffline = yield* storeOf(folder);
      expect(afterOffline).toEqual(afterFirst);
    }),
);

it.effect.each(SOURCE_KINDS)(
  "replaces the whole stored file once the newer one from %s is whole, and the next open sends no request",
  (kind) =>
    Effect.gen(function* () {
      const folder = yield* storedWhole(OLD_FILE, OLD_PDF);
      const log: string[] = [];
      const reads = (opened: Option.Option<{ readonly shown: unknown }>) =>
        Option.map(opened, ({ shown }) => shown);
      const firstOpen = yield* openThrough(kind, null, { folder, log });
      const first = reads(firstOpen);
      const sent = log.length;
      const afterFirst = yield* storeOf(folder);
      using logs = captureLogRecords("info");
      const secondOpen = yield* openThrough(kind, null, { folder, log });
      const second = reads(secondOpen);
      expect({
        first,
        afterFirst,
        second,
        sentAgain: log.length - sent,
        path: logs.records.find(({ rawMessage }) =>
          rawMessage.startsWith("An open compared the stored file"),
        )?.properties["path"],
      }).toEqual({
        first: Option.some([SHOWN]),
        afterFirst: {
          found: Option.some(MD5),
          old: false,
          current: true,
          usage: { kept: 0, notKept: PDF.byteLength },
        },
        second: Option.some([SHOWN]),
        sentAgain: 0,
        path: "stored",
      });
    }),
);

it.effect(
  "refuses the older file when the phone goes offline after reading the first page of a newer one",
  () =>
    Effect.gen(function* () {
      const folder = yield* storedWhole(OLD_FILE, OLD_PDF);
      const asked = servePdf();
      const first = yield* openWith(ANNOTATION, { folder, reads: [[0, 8]] });
      const afterFirst = yield* holdingsOf(folder);
      const second = yield* openWith(ANNOTATION, {
        folder,
        locate: () =>
          Effect.succeed({
            kind: "unavailable",
            reason: { kind: "offline" },
          } as const),
        reads: [
          [0, 8],
          [8, 13],
        ],
      });
      const both = {
        old: true,
        current: false,
        usage: { kept: 0, notKept: OLD_PDF.byteLength + 8 },
      };
      expect({
        first: decoded(first.reads),
        asked: asked.slice(),
        afterFirst,
        second: {
          outcome: second.outcome,
          notices: second.notices.map(({ title, lines }) => ({ title, lines })),
          shown: decoded(second.reads),
        },
        afterSecond: yield* holdingsOf(folder),
      }).toEqual({
        first: ["%PDF-1.7"],
        asked: ["bytes=0-7"],
        afterFirst: both,
        second: {
          outcome: { kind: "failed" },
          notices: [
            { title: m.notice_open_mobile_offline(), lines: undefined },
          ],
          shown: [],
        },
        afterSecond: both,
      });
    }),
);

it.effect.each(SOURCE_KINDS)(
  "opens the newer file from the store with no request after %s replaced the whole stored file",
  (kind) =>
    Effect.gen(function* () {
      const folder = yield* storedWhole(OLD_FILE, OLD_PDF);
      const one = sourceStand(kind, true);
      const first = yield* openWith(ANNOTATION, {
        ...one.stand,
        folder,
        reads: [[0, PDF.byteLength]],
      });
      const two = sourceStand(kind, true);
      using logs = captureLogRecords("info");
      const second = yield* openWith(ANNOTATION, {
        ...two.stand,
        folder,
        reads: [[0, PDF.byteLength]],
      });
      expect(one.sent(first)).toBeGreaterThan(0);
      expect({
        sent: two.sent(second),
        shown: decoded(second.reads),
        located: logs.records.filter(
          ({ rawMessage }) =>
            rawMessage === "The source answered where the file is",
        ).length,
        path: logs.records.find(({ rawMessage }) =>
          rawMessage.startsWith("An open compared the stored file"),
        )?.properties["path"],
      }).toEqual({ sent: 0, shown: [SHOWN], located: 0, path: "stored" });
    }),
);

it.effect(
  "refuses an older WebDAV file and asks the library to sync again",
  () =>
    Effect.gen(function* () {
      const folder = yield* storedWhole(OLD_FILE, OLD_PDF);
      const opened = yield* openWith(ANNOTATION, {
        device: webDavChosen(),
        secrets: DAV_SECRETS,
        webdav: davHolding({}, [{ bytes: OLD_PDF, method: 8 }], OLD_MD5),
        folder,
        reads: [[0, OLD_PDF.byteLength]],
      });
      expect({
        outcome: opened.outcome,
        notices: opened.notices.map(({ title, lines }) => ({ title, lines })),
        shown: decoded(opened.reads),
        syncs: opened.syncs,
        held: yield* holdingsOf(folder),
      }).toEqual({
        outcome: { kind: "failed" },
        notices: [
          { title: m.notice_open_mobile_file_changed(), lines: undefined },
        ],
        shown: [],
        syncs: 1,
        held: {
          old: true,
          current: false,
          usage: { kept: 0, notKept: OLD_PDF.byteLength },
        },
      });
    }),
);

it.effect.each([
  [
    "a ZotLit Cloud plan",
    { plan: "none" as AccountPlanState, locate: answering("plan-required") },
    [
      m.notice_open_mobile_plan_required(),
      m.notice_open_mobile_use_zotero_storage(),
    ],
  ],
  [
    "a sign-in to ZotLit",
    { plan: "signed-out" as AccountPlanState },
    [
      m.notice_open_mobile_signed_out(),
      m.notice_open_mobile_use_zotero_storage(),
    ],
  ],
  [
    "a Zotero API key",
    {
      device: deviceWith([[FILE_SYNC_SOURCE_KEY, "zotero-storage"]]),
      apiKey: false,
    },
    [m.notice_open_mobile_no_api_key()],
  ],
  [
    "a pause that Zotero asked for",
    {
      device: deviceWith([[FILE_SYNC_SOURCE_KEY, "zotero-storage"]]),
      sources: [
        {
          id: "zotero-storage",
          shape: "whole",
          need: Effect.succeed(null),
          locate: () =>
            Effect.succeed({
              kind: "unavailable",
              reason: { kind: "rate-limited" },
            }),
        },
      ] satisfies FileSyncSource[],
    },
    [m.notice_open_mobile_rate_limited()],
  ],
] as const)(
  "refuses the older file when the newer one needs %s",
  ([, stand, lines]) =>
    Effect.gen(function* () {
      const folder = yield* storedWhole(OLD_FILE, OLD_PDF);
      const opened = yield* openWith(ANNOTATION, {
        ...stand,
        folder,
        reads: [[0, OLD_PDF.byteLength]],
      });
      expect({
        outcome: opened.outcome,
        notices: opened.notices.map(({ title, lines }) => ({ title, lines })),
        shown: decoded(opened.reads),
      }).toEqual({
        outcome: { kind: "failed" },
        notices: [
          {
            title: lines[0],
            lines: lines.length > 1 ? lines.slice(1) : undefined,
          },
        ],
        shown: [],
      });
    }),
);

const ITEM_KEY = "PRNT2345";
const ATTACHMENT_KEY = "ABCD2345";

const slowCloud = (
  gate: Deferred.Deferred<void>,
  readerMinor = OPEN_PENDING_SINCE_MINOR - 1,
) => ({
  device: cloudChosen(),
  readerMinor,
  changes: Stream.make("connected" as const),
  locate: () => Deferred.await(gate).pipe(Effect.as(located)),
});

it.effect(
  "asks ZotLit Cloud once and opens one tab for three taps during a slow open, as the second and third join the first",
  () =>
    Effect.gen(function* () {
      servePdf();
      const gate = yield* Deferred.make<void>();
      const t = standOf(slowCloud(gate));
      return yield* Effect.gen(function* () {
        const opener = yield* TargetOpener;
        const taps = yield* Effect.forEach(
          [1, 2, 3],
          () =>
            Effect.forkChild(
              opener.open(
                { kind: "attachment", attachmentKey: ATTACHMENT_KEY },
                false,
              ),
            ),
          { concurrency: 1 },
        );
        while (t.locates.length === 0) yield* Effect.yieldNow;
        yield* Deferred.succeed(gate, undefined);
        const outcomes = yield* Fiber.joinAll(taps);
        expect({
          outcomes,
          locates: t.locates.length,
          tabs: t.opened.length,
        }).toEqual({
          outcomes: Array(3).fill({ kind: "reader" }),
          locates: 1,
          tabs: 1,
        });
      }).pipe(Effect.provide(t.layer));
    }),
);

it.effect(
  "acknowledges a tap on Open PDF at once, before the slow source answers, and opens the Reader's tab before the address comes",
  () =>
    Effect.gen(function* () {
      servePdf();
      const gate = yield* Deferred.make<void>();
      const t = standOf(slowCloud(gate, OPEN_PENDING_SINCE_MINOR));
      return yield* Effect.gen(function* () {
        const { opens, openItem } = yield* MobileOpens;
        const woken: string[] = [];
        opens.subscribeItem(ITEM_KEY, () =>
          woken.push(opens.itemState(ITEM_KEY)?.kind ?? "none"),
        );
        openItem(ITEM_KEY, false);
        const atTap = { state: opens.itemState(ITEM_KEY), woken: [...woken] };
        while (t.pendings.length === 0) yield* Effect.yieldNow;
        expect({
          atTap,
          pending: t.pendings[0],
          locates: t.locates.length,
          tabs: t.tabs.leaves.length,
        }).toEqual({
          atTap: { state: { kind: "asked" }, woken: ["asked"] },
          pending: {
            source: {
              key: ATTACHMENT_KEY,
              name: "Zotero 2020.pdf",
              owner: SOURCE_OWNER,
              ownerName: "ZotLit",
            },
            options: { pane: false },
          },
          locates: 0,
          tabs: 1,
        });
        yield* Deferred.succeed(gate, undefined);
      }).pipe(Effect.provide(t.layer));
    }),
);

it.effect(
  "loads the PDF in the Reader's tab with progress from ZotLit Cloud, joins a second and third tap there, ends the open at the first page drawn, and logs a timeline of it",
  () =>
    Effect.gen(function* () {
      servePdf();
      const gate = yield* Deferred.make<void>();
      const t = standOf(slowCloud(gate, OPEN_PENDING_SINCE_MINOR));
      using logs = captureLogRecords("trace");
      return yield* Effect.gen(function* () {
        const { opens, openItem } = yield* MobileOpens;
        openItem(ITEM_KEY, false);
        while (!tabOpened(opens)) yield* Effect.yieldNow;
        openItem(ITEM_KEY, false);
        openItem(ITEM_KEY, false);
        const reported: unknown[] = [];
        const resolving = yield* Effect.forkChild(
          Effect.promise((signal) =>
            t.resolvers
              .at(-1)!
              .resolve(ATTACHMENT_KEY, signal, (progress) =>
                reported.push(progress),
              ),
          ),
        );
        yield* TestClock.adjust("300 millis");
        yield* Deferred.succeed(gate, undefined);
        const source = yield* Fiber.join(resolving);
        const bytes =
          source.kind === "ranged"
            ? yield* Effect.promise(() =>
                source.read(0, 8, new AbortController().signal),
              )
            : null;
        const loading = opens.itemState(ITEM_KEY);
        drawAtOnce(t.extensions, ATTACHMENT_KEY);
        yield* Effect.promise(() => Promise.resolve());
        const lines = logs.records.filter(
          ({ properties }) => properties["openId"] === 1,
        );
        expect({
          tabs: t.pendings.length,
          revealed: t.tabs.revealed,
          locates: t.locates.length,
          read: bytes?.byteLength,
          reported,
          loading,
          after: opens.itemState(ITEM_KEY),
          timeline: lines.map(({ rawMessage, level, properties }) => [
            rawMessage,
            level,
            properties["ms"],
          ]),
          end: Object.fromEntries(
            [
              "openId",
              "via",
              "outcome",
              "source",
              "stored",
              "addressMs",
              "tabMs",
              "networkReads",
              "networkBytes",
              "readerReads",
              "drawnMs",
              "bytesBeforeDrawn",
            ].map((name) => [name, lines.at(-1)?.properties[name]]),
          ),
        }).toEqual({
          tabs: 1,
          revealed: 2,
          locates: 1,
          read: 8,
          reported: [
            { from: "ZotLit Cloud", received: 0 },
            { from: "ZotLit Cloud", received: 8, held: 8 },
          ],
          loading: {
            kind: "fetching",
            from: "zotlit-cloud",
            received: 8,
            total: null,
          },
          after: null,
          timeline: [
            ["An open of the PDF of a paper was asked", "info", 0],
            ["The Reader opened the tab of an open", "info", 0],
            ["A tap joined the open that runs", "info", 0],
            ["A tap joined the open that runs", "info", 0],
            ["An open chose its source", "info", 0],
            ["The source answered where the file is", "info", 300],
            ["The Reader asked for its first range", "info", 300],
            ["The first bytes of an open arrived", "info", 300],
            ["A range came from the network", "info", 300],
            ["The Reader got its first range", "info", 300],
            ["An open of an attachment ended", "info", 300],
          ],
          end: {
            openId: 1,
            via: "item",
            outcome: "opened",
            source: "zotlit-cloud",
            stored: false,
            addressMs: 300,
            tabMs: 0,
            networkReads: 1,
            networkBytes: 8,
            readerReads: 1,
            drawnMs: 300,
            bytesBeforeDrawn: 8,
          },
        });
      }).pipe(Effect.provide(t.layer));
    }),
);

it.effect(
  "ends the open of a paper once the Reader holds its first page in a hidden tab, so the Library View no longer shows it opening, and a tap then shows that tab with no new request",
  () =>
    Effect.gen(function* () {
      servePdf();
      const gate = yield* Deferred.make<void>();
      const t = standOf({
        ...slowCloud(gate, OPEN_PENDING_SINCE_MINOR),
        readerResolvesPendingTabs: true,
        readerWaits: true,
      });
      using logs = captureLogRecords("trace");
      return yield* Effect.gen(function* () {
        const { opens, openItem } = yield* MobileOpens;
        openItem(ITEM_KEY, false);
        while (!tabOpened(opens)) yield* Effect.yieldNow;
        const opening = opens.itemState(ITEM_KEY)?.kind;
        yield* Deferred.succeed(gate, undefined);
        yield* until(() => opens.itemState(ITEM_KEY) === null);
        const revealed = t.tabs.revealed;
        openItem(ITEM_KEY, false);
        yield* until(
          () =>
            logs.records.filter(
              ({ rawMessage }) =>
                rawMessage === "An open of an attachment ended",
            ).length === 2,
        );
        expect({
          opening,
          waits: logs.records.filter(
            ({ rawMessage }) =>
              rawMessage ===
              "The Reader holds the first page of an open and waits for its tab",
          ).length,
          ends: logs.records
            .filter(
              ({ rawMessage }) =>
                rawMessage === "An open of an attachment ended",
            )
            .map(({ properties }) => [
              properties["outcome"],
              properties["drawnMs"] === null,
            ]),
          revealedByTap: t.tabs.revealed - revealed,
          pendings: t.pendings.length,
          locates: t.locates.length,
        }).toEqual({
          opening: "fetching",
          waits: 1,
          ends: [
            ["opened", true],
            ["opened", false],
          ],
          revealedByTap: 1,
          pendings: 1,
          locates: 1,
        });
      }).pipe(Effect.provide(t.layer));
    }),
);

const STALL_MS = 30_000;

const stallArmed = TestClock.testClockWith((clock) =>
  Effect.gen(function* () {
    const at = clock.currentTimeMillisUnsafe() + STALL_MS;
    while (!clock.stateUnsafe().sleeps.some(([deadline]) => deadline === at))
      yield* Effect.yieldNow;
  }),
);

const armedOrEnded = (read: Fiber.Fiber<unknown, unknown>) =>
  Effect.raceFirst(stallArmed, Fiber.await(read));

const until = (done: () => boolean) =>
  Effect.gen(function* () {
    while (!done()) yield* Effect.yieldNow;
  });

const readOf = (source: RangedDocumentSource, offset: number, length: number) =>
  Effect.tryPromise({
    try: (signal) => source.read(offset, length, signal),
    catch: (error) => error as { readonly reason?: unknown },
  });

function streamR2(file: Uint8Array = PDF, md5: string = MD5) {
  const r2 = {
    send: (_bytes: Uint8Array) => {},
    end: () => {},
    fail: () => {},
    signals: [] as AbortSignal[],
    asked: [] as string[],
    etag: `"${md5}"`,
    reachable: true,
  };
  vi.stubGlobal(
    "fetch",
    async (input: Request | string, init?: RequestInit) => {
      const range = new Request(input, init).headers.get("range") ?? "";
      const [start = 0, end = 0] = range.slice(6).split("-").map(Number);
      r2.asked.push(range);
      if (init?.signal) r2.signals.push(init.signal);
      if (!r2.reachable) throw new TypeError("Failed to fetch");
      return new Response(
        new ReadableStream({
          type: "bytes",
          start: (body) => {
            r2.send = (bytes) => body.enqueue(bytes.slice());
            r2.end = () => {
              body.close();
              body.byobRequest?.respond(0);
            };
            r2.fail = () => body.error(new TypeError("network error"));
          },
        }),
        {
          status: 206,
          headers: {
            "content-range": `bytes ${start}-${end}/${file.byteLength}`,
            etag: r2.etag,
          },
        },
      );
    },
  );
  return r2;
}

const openedTab = Effect.fnUntraced(function* (
  t: ReturnType<typeof standOf>,
  gate: Deferred.Deferred<void>,
  reported: unknown[] = [],
) {
  const { opens, openItem } = yield* MobileOpens;
  openItem(ITEM_KEY, false);
  while (!tabOpened(opens)) yield* Effect.yieldNow;
  yield* Deferred.succeed(gate, undefined);
  const source = yield* Effect.promise((signal) =>
    t.resolvers
      .at(-1)!
      .resolve(ATTACHMENT_KEY, signal, (progress) => reported.push(progress)),
  );
  if (source.kind !== "ranged") return expect.fail("No ranged source");
  return source;
});

const endsOf = (
  records: readonly {
    rawMessage: unknown;
    properties: Record<string, unknown>;
  }[],
) =>
  records
    .filter(({ rawMessage }) => rawMessage === "An open of an attachment ended")
    .map(({ properties }) => [properties["outcome"], properties["reason"]]);

it.effect(
  "tells the Reader's tab and the Library View the bytes of a range from ZotLit Cloud while they arrive, before the range ends",
  () =>
    Effect.gen(function* () {
      const r2 = streamR2();
      const gate = yield* Deferred.make<void>();
      const t = standOf(slowCloud(gate, OPEN_PENDING_SINCE_MINOR));
      return yield* Effect.gen(function* () {
        const { opens } = yield* MobileOpens;
        const reported: unknown[] = [];
        const source = yield* openedTab(t, gate, reported);

        const read = yield* Effect.forkChild(readOf(source, 0, 8));
        yield* until(() => r2.signals.length === 1);
        r2.send(PDF.slice(0, 3));
        yield* until(() => reported.length > 1);
        const midway = {
          tab: reported.at(-1),
          row: opens.itemState(ITEM_KEY),
        };
        r2.send(PDF.slice(3, 8));
        r2.end();
        const bytes = yield* Fiber.join(read);
        yield* TestClock.adjust("100 millis");

        expect({ midway, bytes, tab: reported.at(-1) }).toEqual({
          midway: {
            tab: { from: "ZotLit Cloud", received: 3, held: 3 },
            row: {
              kind: "fetching",
              from: "zotlit-cloud",
              received: 3,
              total: null,
            },
          },
          bytes: PDF.slice(0, 8),
          tab: { from: "ZotLit Cloud", received: 8, held: 8 },
        });
      }).pipe(Effect.provide(t.layer));
    }),
);

it.effect(
  "fails a range as stalled when ZotLit Cloud sends no byte of it for 30 seconds, cancels its request, and ends the open as stalled",
  () =>
    Effect.gen(function* () {
      const r2 = streamR2();
      const gate = yield* Deferred.make<void>();
      const t = standOf(slowCloud(gate, OPEN_PENDING_SINCE_MINOR));
      using logs = captureLogRecords("info");
      return yield* Effect.gen(function* () {
        const { opens } = yield* MobileOpens;
        const source = yield* openedTab(t, gate);

        const read = yield* Effect.forkChild(
          readOf(source, 0, 8).pipe(
            Effect.match({
              onFailure: ({ reason }) => reason,
              onSuccess: () => "read",
            }),
          ),
        );
        yield* until(() => r2.signals.length === 1);
        r2.send(PDF.slice(0, 3));
        yield* until(() => opens.itemState(ITEM_KEY)?.kind === "fetching");
        yield* stallArmed;
        yield* TestClock.adjust("30 seconds");

        expect({
          read: yield* Fiber.join(read),
          aborted: r2.signals.map((signal) => signal.aborted),
          row: opens.itemState(ITEM_KEY),
          ends: endsOf(logs.records),
        }).toEqual({
          read: "stalled",
          aborted: [true],
          row: null,
          ends: [["failed", "stalled"]],
        });
      }).pipe(Effect.provide(t.layer));
    }),
);

it.effect(
  "ends the open as failed at the second failure of a range, as the Reader asks for a failed range once more before its tab offers Try again",
  () =>
    Effect.gen(function* () {
      const r2 = streamR2();
      const gate = yield* Deferred.make<void>();
      const t = standOf(slowCloud(gate, OPEN_PENDING_SINCE_MINOR));
      using logs = captureLogRecords("info");
      return yield* Effect.gen(function* () {
        const { opens } = yield* MobileOpens;
        const source = yield* openedTab(t, gate);
        const failedRead = Effect.fnUntraced(function* () {
          const asked = r2.asked.length;
          const read = yield* Effect.forkChild(
            Effect.flip(readOf(source, 0, 8)),
          );
          yield* until(() => r2.asked.length > asked);
          r2.fail();
          yield* Fiber.join(read);
          return opens.itemState(ITEM_KEY)?.kind ?? null;
        });

        expect({
          rows: [yield* failedRead(), yield* failedRead()],
          ends: endsOf(logs.records),
        }).toEqual({ rows: ["fetching", null], ends: [["failed", "failed"]] });
      }).pipe(Effect.provide(t.layer));
    }),
);

const ARRIVAL_GAP_MS = 3_277;

const slowRange = (
  source: RangedDocumentSource,
  r2: ReturnType<typeof streamR2>,
  reported: readonly { readonly held?: number }[],
) => {
  const marks: (readonly [number, number])[] = [];
  const mark = TestClock.testClockWith((clock) =>
    Effect.sync(() => {
      marks.push([clock.currentTimeMillisUnsafe(), reported.at(-1)?.held ?? 0]);
    }),
  );
  const changes = () =>
    marks.filter(([, held], at) => at === 0 || held !== marks[at - 1]![1]);
  const attempt = Effect.fnUntraced(function* (
    to: number,
    end: "fail" | "stall" | "end" | "unreachable",
  ) {
    const asked = r2.asked.length;
    r2.reachable = end !== "unreachable";
    const read = yield* Effect.forkChild(
      readOf(source, 0, 12).pipe(
        Effect.match({
          onFailure: ({ reason }) => reason,
          onSuccess: (bytes) => bytes,
        }),
      ),
    );
    yield* until(() => r2.asked.length > asked);
    const from = Number(r2.asked.at(-1)!.slice(6).split("-")[0]);
    for (let at = from; at < to; at++) {
      r2.send(PDF.slice(at, at + 1));
      yield* armedOrEnded(read);
      yield* TestClock.adjust(ARRIVAL_GAP_MS);
      yield* mark;
    }
    if (end === "fail") r2.fail();
    if (end === "end") r2.end();
    if (end === "stall") {
      if (to === from) yield* stallArmed;
      yield* TestClock.adjust("30 seconds");
    }
    const outcome = yield* Fiber.join(read);
    yield* TestClock.adjust("200 millis");
    yield* mark;
    return outcome;
  });
  return {
    attempt,
    counts: () => ({
      asked: r2.asked.slice(),
      falls: marks.filter(([, held], at) => at > 0 && held < marks[at - 1]![1])
        .length,
      longestStandMs: Math.max(
        ...changes()
          .slice(1)
          .map(([ms], at) => ms - changes()[at]![0]),
      ),
      held: marks.at(-1)?.[1],
    }),
  };
};

type Attempt = Parameters<ReturnType<typeof slowRange>["attempt"]>;

it.effect.each<
  readonly [
    string,
    readonly Attempt[],
    readonly unknown[],
    readonly string[],
    number,
  ]
>([
  [
    "a break at a quarter",
    [
      [3, "fail"],
      [12, "end"],
    ],
    ["failed"],
    ["bytes=0-11", "bytes=3-11"],
    ARRIVAL_GAP_MS + 200,
  ],
  [
    "a break at nine tenths",
    [
      [11, "fail"],
      [12, "end"],
    ],
    ["failed"],
    ["bytes=0-11", "bytes=11-11"],
    ARRIVAL_GAP_MS + 200,
  ],
  [
    "two breaks in one range",
    [
      [4, "fail"],
      [8, "fail"],
      [12, "end"],
    ],
    ["failed", "failed"],
    ["bytes=0-11", "bytes=4-11", "bytes=8-11"],
    ARRIVAL_GAP_MS + 200,
  ],
  [
    "a break that the tab shows as failed, as the silent retry finds no network, then Try again",
    [
      [11, "fail"],
      [11, "unreachable"],
      [12, "end"],
    ],
    ["failed", "offline"],
    ["bytes=0-11", "bytes=11-11", "bytes=11-11"],
    ARRIVAL_GAP_MS + 400,
  ],
  [
    "a stall, then Try again",
    [
      [9, "stall"],
      [12, "end"],
    ],
    ["stalled"],
    ["bytes=0-11", "bytes=9-11"],
    30_000 + 200 + ARRIVAL_GAP_MS,
  ],
])(
  "asks ZotLit Cloud at 50 KB/s only for the rest of a range after %s, gives the Reader the file's bytes, and the count on the tab never falls and moves with each byte",
  ([, attempts, failures, asked, longestStandMs]) =>
    Effect.gen(function* () {
      const r2 = streamR2();
      const gate = yield* Deferred.make<void>();
      const t = standOf(slowCloud(gate, OPEN_PENDING_SINCE_MINOR));
      return yield* Effect.gen(function* () {
        const reported: { readonly held?: number }[] = [];
        const source = yield* openedTab(t, gate, reported);
        const range = slowRange(source, r2, reported);
        const outcomes = yield* Effect.forEach(
          attempts,
          ([to, end]) => range.attempt(to, end),
          { concurrency: 1 },
        );

        expect({ outcomes, ...range.counts() }).toEqual({
          outcomes: [...failures, PDF.slice(0, 12)],
          asked,
          falls: 0,
          longestStandMs,
          held: 12,
        });
      }).pipe(Effect.provide(t.layer));
    }),
);

it.effect(
  "fails the rest of a range as changed when ZotLit Cloud answers it from another file, and the count on the tab falls by the bytes that the open let go",
  () =>
    Effect.gen(function* () {
      const r2 = streamR2();
      const gate = yield* Deferred.make<void>();
      const t = standOf(slowCloud(gate, OPEN_PENDING_SINCE_MINOR));
      return yield* Effect.gen(function* () {
        const reported: { readonly held?: number }[] = [];
        const source = yield* openedTab(t, gate, reported);
        const range = slowRange(source, r2, reported);

        const broke = yield* range.attempt(6, "fail");
        r2.etag = '"another"';
        const changed = yield* range.attempt(6, "fail");

        expect({ outcomes: [broke, changed], ...range.counts() }).toEqual({
          outcomes: ["failed", "changed"],
          asked: ["bytes=0-11", "bytes=6-11"],
          falls: 1,
          longestStandMs: ARRIVAL_GAP_MS,
          held: 0,
        });
      }).pipe(Effect.provide(t.layer));
    }),
);

it.effect(
  "keeps on the tab the bytes of a range that the store went on reading after the Reader stopped its read and that then stalled, and asks only for the rest of that range next",
  () =>
    Effect.gen(function* () {
      const r2 = streamR2();
      const gate = yield* Deferred.make<void>();
      const t = standOf(slowCloud(gate, OPEN_PENDING_SINCE_MINOR));
      return yield* Effect.gen(function* () {
        const reported: { readonly held?: number }[] = [];
        const source = yield* openedTab(t, gate, reported);
        const count = () => reported.at(-1)?.held;
        const first = yield* Effect.forkChild(readOf(source, 0, 12));
        yield* until(() => r2.asked.length === 1);
        r2.send(PDF.slice(0, 12));
        r2.end();
        yield* Fiber.join(first);

        const stopped = yield* Effect.forkChild(readOf(source, 12, 9));
        yield* until(() => r2.asked.length === 2);
        r2.send(PDF.slice(12, 16));
        yield* stallArmed;
        yield* Fiber.interrupt(stopped);
        yield* TestClock.adjust("1 second");
        const afterStop = count();
        yield* TestClock.adjust("29 seconds");
        yield* until(() => r2.signals.at(-1)!.aborted);
        yield* TestClock.adjust("1 second");
        const afterStall = count();
        const again = yield* Effect.forkChild(readOf(source, 12, 9));
        yield* until(() => r2.asked.length === 3);
        r2.send(PDF.slice(16, 21));
        r2.end();

        expect({
          afterStop,
          afterStall,
          again: yield* Fiber.join(again),
          asked: r2.asked,
        }).toEqual({
          afterStop: 16,
          afterStall: 16,
          again: PDF.slice(12, 21),
          asked: ["bytes=0-11", "bytes=12-20", "bytes=16-20"],
        });
      }).pipe(Effect.provide(t.layer));
    }),
);

it.effect(
  "lets go of the bytes of a read that the Reader stopped when no store keeps the file: the count on the tab falls by them, and the next read asks for the whole range",
  () =>
    Effect.gen(function* () {
      const r2 = streamR2();
      const gate = yield* Deferred.make<void>();
      const t = standOf({
        ...slowCloud(gate, OPEN_PENDING_SINCE_MINOR),
        store: failingFind(),
      });
      return yield* Effect.gen(function* () {
        const reported: { readonly held?: number }[] = [];
        const source = yield* openedTab(t, gate, reported);
        const stopped = yield* Effect.forkChild(readOf(source, 0, 12));
        yield* until(() => r2.asked.length === 1);
        r2.send(PDF.slice(0, 5));
        yield* stallArmed;
        yield* TestClock.adjust("1 second");
        const during = reported.at(-1)?.held;
        yield* Fiber.interrupt(stopped);
        yield* TestClock.adjust("1 second");
        const afterStop = reported.at(-1)?.held;
        const again = yield* Effect.forkChild(readOf(source, 0, 12));
        yield* until(() => r2.asked.length === 2);
        r2.send(PDF.slice(0, 12));
        r2.end();

        expect({
          during,
          afterStop,
          again: yield* Fiber.join(again),
          asked: r2.asked,
        }).toEqual({
          during: 5,
          afterStop: 0,
          again: PDF.slice(0, 12),
          asked: ["bytes=0-11", "bytes=0-11"],
        });
      }).pipe(Effect.provide(t.layer));
    }),
);

it.effect(
  "tells the tab the bytes from the network as received and the bytes that the open holds as held, for a file whose store holds part of it",
  () =>
    Effect.gen(function* () {
      const r2 = streamR2();
      const gate = yield* Deferred.make<void>();
      const t = standOf({
        ...slowCloud(gate, OPEN_PENDING_SINCE_MINOR),
        folder: yield* filled(memoryStoreFolder(), FILE, [[0, 8]]),
      });
      return yield* Effect.gen(function* () {
        const reported: unknown[] = [];
        const source = yield* openedTab(t, gate, reported);
        const first = yield* Effect.forkChild(readOf(source, 0, 8));
        yield* until(() => r2.asked.length === 1);
        r2.send(PDF.slice(0, 8));
        r2.end();
        yield* Fiber.join(first);
        const read = yield* Effect.forkChild(readOf(source, 8, 13));
        yield* until(() => r2.asked.length === 2);
        r2.send(PDF.slice(8, 10));
        yield* stallArmed;
        yield* TestClock.adjust("100 millis");
        const midway = reported.at(-1);
        r2.send(PDF.slice(10, 21));
        r2.end();
        yield* Fiber.join(read);
        yield* TestClock.adjust("100 millis");

        expect({ midway, end: reported.at(-1), asked: r2.asked }).toEqual({
          midway: { from: "ZotLit Cloud", received: 10, held: 10 },
          end: { from: "ZotLit Cloud", received: 21, held: 21 },
          asked: ["bytes=0-7", "bytes=8-20"],
        });
      }).pipe(Effect.provide(t.layer));
    }),
);

const MIB = 1024 * 1024;

const arrayBuffersAfterGc = Effect.suspend(() => {
  setFlagsFromString("--expose-gc");
  const gc = runInNewContext("gc") as () => void;
  return Effect.gen(function* () {
    for (let round = 0; round < 3; round++) {
      gc();
      yield* TestClock.withLive(Effect.sleep("1 millis"));
    }
    return process.memoryUsage().arrayBuffers;
  });
});

const brokenAt = Effect.fnUntraced(function* (
  t: ReturnType<typeof standOf>,
  gate: Deferred.Deferred<void>,
  {
    r2,
    file,
    sent,
  }: {
    readonly r2: ReturnType<typeof streamR2>;
    readonly file: Uint8Array;
    readonly sent: number;
  },
) {
  const { opens } = yield* MobileOpens;
  const source = yield* openedTab(t, gate);
  const read = yield* Effect.forkChild(
    readOf(source, 0, file.byteLength).pipe(
      Effect.match({
        onFailure: ({ reason }) => reason,
        onSuccess: () => "read",
      }),
    ),
  );
  yield* until(() => r2.asked.length === 1);
  for (let at = 0; at < sent; at += MIB) r2.send(file.subarray(at, at + MIB));
  yield* until(() => {
    const row = opens.itemState(ITEM_KEY);
    return row?.kind === "fetching" && row.received >= sent;
  });
  r2.fail();
  return yield* Fiber.join(read);
});

it.effect(
  "holds the bytes of a range that broke until its tab closes, and lets them go then",
  () => {
    const big = new Uint8Array(32 * MIB);
    const md5 = Schema.decodeSync(Md5)(
      createHash("md5").update(big).digest("hex"),
    );
    return Effect.gen(function* () {
      const r2 = streamR2(big, md5);
      const gate = yield* Deferred.make<void>();
      const t = standOf({
        ...slowCloud(gate, OPEN_PENDING_SINCE_MINOR),
        locate: () =>
          Deferred.await(gate).pipe(
            Effect.as<FileLocation>({
              kind: "located",
              file: { ...located.file, size: big.byteLength, md5 },
            }),
          ),
        replicaFile: { md5, size: big.byteLength },
      });
      return yield* Effect.gen(function* () {
        const before = yield* arrayBuffersAfterGc;
        const broke = yield* brokenAt(t, gate, {
          r2,
          file: big,
          sent: 30 * MIB,
        });
        yield* TestClock.adjust("100 millis");
        const held = (yield* arrayBuffersAfterGc) - before;
        t.tabs.leaves.at(-1)?.detach();
        r2.signals.splice(0);
        const closed = (yield* arrayBuffersAfterGc) - before;

        expect({
          broke,
          held: held >= 30 * MIB,
          closed: closed < 2 * MIB,
        }).toEqual({ broke: "failed", held: true, closed: true });
      }).pipe(Effect.provide(t.layer));
    });
  },
);

it.effect(
  "tells the tab the count of a range at most once each 100 ms while its bytes arrive, and the count at its end",
  () =>
    Effect.gen(function* () {
      const r2 = streamR2();
      const gate = yield* Deferred.make<void>();
      const t = standOf(slowCloud(gate, OPEN_PENDING_SINCE_MINOR));
      return yield* Effect.gen(function* () {
        const reported: { readonly received: number }[] = [];
        const source = yield* openedTab(t, gate, reported);
        const before = reported.length;

        const read = yield* Effect.forkChild(readOf(source, 0, 20));
        yield* until(() => r2.signals.length === 1);
        for (let at = 0; at < 20; at++) {
          r2.send(PDF.slice(at, at + 1));
          yield* armedOrEnded(read);
          yield* TestClock.adjust("10 millis");
        }
        r2.end();
        yield* Fiber.join(read);
        yield* TestClock.adjust("100 millis");
        const told = reported.slice(before).map(({ received }) => received);

        expect({
          first: told[0],
          last: told.at(-1),
          atMost: told.length <= 4,
        }).toEqual({ first: 1, last: 20, atMost: true });
      }).pipe(Effect.provide(t.layer));
    }),
);

it.effect(
  "records a Stop while a range waits as a Stop: the Reader's read ends and no stall follows",
  () =>
    Effect.gen(function* () {
      const r2 = streamR2();
      const gate = yield* Deferred.make<void>();
      const t = standOf(slowCloud(gate, OPEN_PENDING_SINCE_MINOR));
      using logs = captureLogRecords("info");
      return yield* Effect.gen(function* () {
        const { opens, stop } = yield* MobileOpens;
        const source = yield* openedTab(t, gate);

        const read = yield* Effect.forkChild(readOf(source, 0, 8));
        yield* until(() => r2.signals.length === 1);
        r2.send(PDF.slice(0, 3));
        yield* until(() => opens.itemState(ITEM_KEY)?.kind === "fetching");
        yield* TestClock.adjust("10 seconds");
        stop(ITEM_KEY);
        yield* Fiber.interrupt(read);
        yield* TestClock.adjust("60 seconds");

        expect(endsOf(logs.records)).toEqual([["stopped", undefined]]);
      }).pipe(Effect.provide(t.layer));
    }),
);

it.effect(
  "stops an open from the Library View: its tab closes and the paper shows no open, and a tap after it starts again",
  () =>
    Effect.gen(function* () {
      servePdf();
      const gate = yield* Deferred.make<void>();
      const t = standOf(slowCloud(gate, OPEN_PENDING_SINCE_MINOR));
      return yield* Effect.gen(function* () {
        const { opens, openItem, stop } = yield* MobileOpens;
        openItem(ITEM_KEY, false);
        while (!tabOpened(opens)) yield* Effect.yieldNow;
        stop(ITEM_KEY);
        const stopped = {
          state: opens.itemState(ITEM_KEY),
          detached: t.tabs.detached,
        };
        openItem(ITEM_KEY, false);
        while (t.pendings.length < 2) yield* Effect.yieldNow;
        expect({ stopped, again: opens.itemState(ITEM_KEY) }).toEqual({
          stopped: { state: null, detached: 1 },
          again: { kind: "asked" },
        });
      }).pipe(Effect.provide(t.layer));
    }),
);

it.effect(
  "opens a file the device holds with no progress: the Reader hears of no download and the paper shows no fetching",
  () =>
    Effect.gen(function* () {
      servePdf();
      const folder = yield* filled(memoryStoreFolder(), FILE, [
        [0, PDF.byteLength],
      ]);
      const t = standOf({
        device: cloudChosen(),
        readerMinor: OPEN_PENDING_SINCE_MINOR,
        folder,
        changes: Stream.make("connected"),
      });
      return yield* Effect.gen(function* () {
        const { opens, openItem } = yield* MobileOpens;
        const seen: string[] = [];
        opens.subscribeItem(ITEM_KEY, () =>
          seen.push(opens.itemState(ITEM_KEY)?.kind ?? "none"),
        );
        openItem(ITEM_KEY, false);
        while (!tabOpened(opens)) yield* Effect.yieldNow;
        const reported: unknown[] = [];
        const source = yield* Effect.promise(() =>
          t.resolvers
            .at(-1)!
            .resolve(ATTACHMENT_KEY, new AbortController().signal, (progress) =>
              reported.push(progress),
            ),
        );
        if (source.kind === "ranged")
          yield* Effect.promise(() =>
            source.read(0, PDF.byteLength, new AbortController().signal),
          );
        drawAtOnce(t.extensions, ATTACHMENT_KEY);
        yield* Effect.promise(() => Promise.resolve());
        expect({ reported, seen, locates: t.locates.length }).toEqual({
          reported: [],
          seen: ["asked", "on-device", "none"],
          locates: 0,
        });
      }).pipe(Effect.provide(t.layer));
    }),
);

const resolveOnce = (t: ReturnType<typeof standOf>, reported: unknown[] = []) =>
  Effect.promise(() =>
    t.resolvers
      .at(-1)!
      .resolve(ATTACHMENT_KEY, new AbortController().signal, (progress) =>
        reported.push(progress),
      )
      .then(
        (source) => ({ kind: "source", source }) as const,
        (error: { readonly reason?: string }) =>
          ({ kind: "refused", reason: error.reason }) as const,
      ),
  );

it.effect(
  "never reports a partial file as a device read after asking ZotLit Cloud",
  () =>
    Effect.gen(function* () {
      servePdf();
      const offline = () =>
        Effect.succeed<FileLocation>({
          kind: "unavailable",
          reason: { kind: "offline" },
        });
      const reports: unknown[][] = [];
      for (const stand of [
        { plan: "unknown" },
        { plan: "none", locate: offline },
      ] as const) {
        const t = standOf({
          device: cloudChosen(),
          readerMinor: OPEN_PENDING_SINCE_MINOR,
          folder: yield* filled(memoryStoreFolder(), FILE, [[0, 8]]),
          changes: Stream.make("connected"),
          ...stand,
        });
        const reported: unknown[] = [];
        yield* Effect.gen(function* () {
          const { opens, openItem } = yield* MobileOpens;
          openItem(ITEM_KEY, false);
          while (!tabOpened(opens)) yield* Effect.yieldNow;
          yield* resolveOnce(t, reported);
        }).pipe(Effect.provide(t.layer));
        reports.push(reported);
      }
      expect(reports).toEqual([[], [{ from: "ZotLit Cloud", received: 0 }]]);
    }),
);

const notInCloud = () =>
  Effect.succeed<FileLocation>({
    kind: "unavailable",
    reason: { kind: "not-in-source" },
  });

it.effect(
  "opens the PDF with a Reader 1.8 that the handshake connects: the tab opens once the address answers, and the paper shows the open meanwhile",
  () =>
    Effect.gen(function* () {
      servePdf();
      const gate = yield* Deferred.make<void>();
      const t = standOf({ ...slowCloud(gate), handshake: true });
      return yield* Effect.gen(function* () {
        const { opens, openItem } = yield* MobileOpens;
        openItem(ITEM_KEY, false);
        while (t.locates.length === 0) yield* Effect.yieldNow;
        const meanwhile = {
          state: opens.itemState(ITEM_KEY),
          tabs: t.opened.length,
        };
        yield* Deferred.succeed(gate, undefined);
        while (t.opened.length === 0 && titlesOf(t.notifier).length === 0)
          yield* Effect.yieldNow;
        yield* Effect.promise(() => Promise.resolve());
        expect({
          meanwhile,
          tabs: t.opened.length,
          pendingTabs: t.pendings.length,
          notices: titlesOf(t.notifier),
          after: opens.itemState(ITEM_KEY),
        }).toEqual({
          meanwhile: { state: ASKING_CLOUD, tabs: 0 },
          tabs: 1,
          pendingTabs: 0,
          notices: [],
          after: null,
        });
      }).pipe(Effect.provide(t.layer));
    }),
);

it.effect(
  "stops an open before the Reader has opened its tab: the tab asks for no file, sends no request and closes",
  () =>
    Effect.gen(function* () {
      servePdf();
      const pending = Promise.withResolvers<void>();
      const t = standOf({
        device: cloudChosen(),
        readerMinor: OPEN_PENDING_SINCE_MINOR,
        changes: Stream.make("connected"),
        whilePending: () => pending.promise,
      });
      return yield* Effect.gen(function* () {
        const { opens, openItem, stop } = yield* MobileOpens;
        openItem(ITEM_KEY, false);
        while (t.pendings.length === 0) yield* Effect.yieldNow;
        stop(ITEM_KEY);
        const asked = yield* resolveOnce(t);
        pending.resolve();
        while (t.tabs.leaves.length > 0) yield* Effect.yieldNow;
        expect({
          asked,
          state: opens.itemState(ITEM_KEY),
          detached: t.tabs.detached,
          locates: t.locates.length,
        }).toEqual({
          asked: { kind: "refused", reason: "stopped" },
          state: null,
          detached: 1,
          locates: 0,
        });
      }).pipe(Effect.provide(t.layer));
    }),
);

it.effect(
  "closes the tab of a refused open, and runs a later ask for the PDF, as Try again in a restored tab, as an open of the paper that tells its refusal again",
  () =>
    Effect.gen(function* () {
      servePdf();
      const gate = yield* Deferred.make<void>();
      let asked = 0;
      const t = standOf({
        device: cloudChosen(),
        readerMinor: OPEN_PENDING_SINCE_MINOR,
        changes: Stream.make("connected"),
        locate: () =>
          asked++ === 0
            ? notInCloud()
            : Deferred.await(gate).pipe(Effect.andThen(notInCloud())),
      });
      return yield* Effect.gen(function* () {
        const { opens, openItem } = yield* MobileOpens;
        openItem(ITEM_KEY, false);
        while (t.pendings.length === 0) yield* Effect.yieldNow;
        const first = yield* resolveOnce(t);
        const retry = yield* Effect.forkChild(resolveOnce(t));
        while (t.locates.length < 2) yield* Effect.yieldNow;
        const during = {
          paper: opens.itemState(ITEM_KEY),
          via: opens.ofAttachment(ATTACHMENT_KEY)?.trace.via,
        };
        yield* Deferred.succeed(gate, undefined);
        const second = yield* Fiber.join(retry);
        expect({
          first: first.kind,
          during,
          second: second.kind,
          notices: titlesOf(t.notifier).length,
          tabs: t.tabs.leaves.length,
        }).toEqual({
          first: "refused",
          during: { paper: ASKING_CLOUD, via: "retry" },
          second: "refused",
          notices: 2,
          tabs: 0,
        });
      }).pipe(Effect.provide(t.layer));
    }),
);

it.effect(
  "starts a new open for a tap after a refusal, with its own tab and request, and closes each refused tab",
  () =>
    Effect.gen(function* () {
      servePdf();
      const t = standOf({
        device: cloudChosen(),
        readerMinor: OPEN_PENDING_SINCE_MINOR,
        changes: Stream.make("connected"),
        locate: notInCloud,
      });
      return yield* Effect.gen(function* () {
        const { opens, openItem } = yield* MobileOpens;
        openItem(ITEM_KEY, false);
        while (t.pendings.length === 0) yield* Effect.yieldNow;
        yield* resolveOnce(t);
        const afterRefusal = opens.itemState(ITEM_KEY);
        openItem(ITEM_KEY, false);
        const again = opens.itemState(ITEM_KEY);
        while (t.pendings.length < 2) yield* Effect.yieldNow;
        yield* resolveOnce(t);
        expect({
          afterRefusal,
          again,
          tabs: t.pendings.length,
          open: t.tabs.leaves.length,
          locates: t.locates.length,
          notices: titlesOf(t.notifier).length,
        }).toEqual({
          afterRefusal: null,
          again: { kind: "asked" },
          tabs: 2,
          open: 0,
          locates: 2,
          notices: 2,
        });
      }).pipe(Effect.provide(t.layer));
    }),
);

it.effect(
  "starts its own open for a tap on another paper during an open, and joins neither",
  () =>
    Effect.gen(function* () {
      servePdf();
      const gate = yield* Deferred.make<void>();
      const t = standOf(slowCloud(gate, OPEN_PENDING_SINCE_MINOR));
      return yield* Effect.gen(function* () {
        const { opens, openItem } = yield* MobileOpens;
        openItem(ITEM_KEY, false);
        openItem(OTHER_ITEM_KEY, false);
        while (t.pendings.length < 2) yield* Effect.yieldNow;
        expect({
          one: opens.itemState(ITEM_KEY),
          other: opens.itemState(OTHER_ITEM_KEY),
          keys: t.pendings.map(({ source }) => (source as { key: string }).key),
          revealed: t.tabs.revealed,
        }).toEqual({
          one: { kind: "asked" },
          other: { kind: "asked" },
          keys: [ATTACHMENT_KEY, "EFGH2345"],
          revealed: 0,
        });
        yield* Deferred.succeed(gate, undefined);
      }).pipe(Effect.provide(t.layer));
    }),
);

const restoredTab = (t: ReturnType<typeof standOf>) => {
  const { leaf, signal } = t.addTab(ATTACHMENT_KEY, false);
  const source = t.resolvers
    .at(-1)!
    .resolve(ATTACHMENT_KEY, signal)
    .then(
      (source) => {
        attachAtOnce(t.extensions, ATTACHMENT_KEY, {
          outcome: "loading",
          view: leaf.view,
        });
        return source;
      },
      () => undefined,
    );
  return { leaf, source };
};

it.effect.each([
  ["the first", "before", 0],
  ["the second", "before", 1],
  ["the first", "after", 0],
  ["the second", "after", 1],
] as const)(
  "keeps one of two restored tabs of a PDF loading when the user stops %s %s ZotLit Cloud answers",
  ([, when, at]) =>
    Effect.gen(function* () {
      servePdf();
      const gate = yield* Deferred.make<void>();
      const t = standOf(slowCloud(gate, OPEN_PENDING_SINCE_MINOR));
      return yield* Effect.gen(function* () {
        yield* MobileOpens;
        const tabs = [restoredTab(t), restoredTab(t)] as const;
        const [stopped, kept] = [tabs[at], tabs[1 - at]!];
        const answer = Deferred.succeed(gate, undefined);
        if (when === "after") {
          yield* answer;
          yield* Effect.forEach(
            tabs,
            ({ source }) => Effect.promise(() => source),
            { concurrency: 1 },
          );
        }
        t.pressStop(stopped.leaf);
        yield* answer;
        const source = yield* Effect.promise(() => kept.source);
        expect({
          tabs: t.tabs.leaves,
          reads: yield* readsOf(source, { reads: [[0, 8]] }),
        }).toEqual({ tabs: [kept.leaf], reads: [PDF.slice(0, 8)] });
      }).pipe(Effect.provide(t.layer));
    }),
);

it.effect(
  "shows on the paper the loads of two restored tabs once a tap joined them, stops both and closes both tabs from the Library View, and keeps a restored tab that loads nothing",
  () =>
    Effect.gen(function* () {
      servePdf();
      const gate = yield* Deferred.make<void>();
      const t = standOf(slowCloud(gate, OPEN_PENDING_SINCE_MINOR));
      return yield* Effect.gen(function* () {
        const { opens, openItem, stop } = yield* MobileOpens;
        const hidden = t.addTab(ATTACHMENT_KEY, false).leaf;
        Object.assign(hidden, { isDeferred: true });
        const tabs = [restoredTab(t), restoredTab(t)];
        let told: OpenState | null = null;
        opens.subscribeItem(ITEM_KEY, () => {
          told = opens.itemState(ITEM_KEY);
        });
        yield* until(
          () => opens.ofAttachment(ATTACHMENT_KEY)?.state.kind === "fetching",
        );
        openItem(ITEM_KEY, false);
        yield* until(() => opens.ofItem(ITEM_KEY)?.trace.via === "restore");
        const joined = told;
        stop(ITEM_KEY);
        yield* Deferred.succeed(gate, undefined);
        const sources = yield* Effect.forEach(
          tabs,
          ({ source }) => Effect.promise(() => source),
          { concurrency: 1 },
        );
        expect({ joined, sources, tabs: t.tabs.leaves }).toEqual({
          joined: ASKING_CLOUD,
          sources: [undefined, undefined],
          tabs: [hidden],
        });
      }).pipe(Effect.provide(t.layer));
    }),
);

interface ReplacedPdf {
  named: FileIdentity;
  answer: ReturnType<NonNullable<Stand["locate"]>>;
}

const PLACE = { subpath: "#page=3", place: { pageIndex: 2, top: 412 } };

const locatedAs = ({ md5, size }: FileIdentity): Effect.Effect<FileLocation> =>
  Effect.succeed(
    located.kind === "located"
      ? { ...located, file: { ...located.file, md5, size } }
      : located,
  );

interface OldPdfInTab {
  readonly t: ReturnType<typeof standOf>;
  readonly pdf: ReplacedPdf;
  readonly leaf: WorkspaceLeaf;
  readonly mobile: MobileOpensShape;
  readonly tapAgain: Effect.Effect<void>;
  readonly observed: () => unknown;
}

const withOldPdfInTab = <A, E>(
  then: (scene: OldPdfInTab) => Effect.Effect<A, E, TargetOpener>,
) =>
  Effect.gen(function* () {
    servePdf();
    const pdf: ReplacedPdf = { named: OLD_FILE, answer: locatedAs(OLD_FILE) };
    const t = standOf({
      device: cloudChosen(),
      readerMinor: OPEN_PENDING_SINCE_MINOR,
      changes: Stream.make("connected"),
      readerResolvesPendingTabs: true,
      origin: "library-view",
      locate: () => Effect.suspend(() => pdf.answer),
      get replicaFile() {
        return pdf.named;
      },
    });
    return yield* Effect.gen(function* () {
      const mobile = yield* MobileOpens;
      const tapAgain = Effect.gen(function* () {
        t.inLibraryView();
        mobile.openItem(ITEM_KEY, false);
        yield* until(() => mobile.opens.itemState(ITEM_KEY) === null);
      });
      yield* tapAgain;
      const [leaf] = pdfTabsOf(t);
      if (leaf === undefined) return expect.fail("No tab shows the PDF");
      leaf.setEphemeralState(PLACE);
      return yield* then({
        t,
        pdf,
        leaf,
        mobile,
        tapAgain,
        observed: () => ({
          sameTab: isDeepStrictEqual(pdfTabsOf(t), [leaf]),
          inFront: t.tabs.current === leaf,
          place: leaf.getEphemeralState() as unknown,
          loads: t.given.length,
          notices: titlesOf(t.notifier),
        }),
      });
    }).pipe(Effect.provide(t.layer));
  });

it.effect(
  "loads a PDF that was replaced in Zotero again in its tab at the same place on the next tap, and only once",
  () =>
    withOldPdfInTab(({ t, pdf, tapAgain, observed }) =>
      Effect.gen(function* () {
        yield* tapAgain;
        const before = observed();
        pdf.named = FILE;
        pdf.answer = locatedAs(FILE);
        yield* tapAgain;
        yield* tapAgain;
        const tab = { sameTab: true, inFront: true, place: PLACE, notices: [] };
        expect({
          before,
          after: observed(),
          read: yield* readsOf(t.given.at(-1), {
            reads: [[0, PDF.byteLength]],
          }),
        }).toEqual({
          before: { ...tab, loads: 1 },
          after: { ...tab, loads: 2 },
          read: [PDF],
        });
      }),
    ),
);

it.effect.each([
  [
    "ZotLit Cloud cannot be reached",
    { named: FILE, answer: answering("offline")() },
    [m.notice_open_mobile_offline()],
  ],
  [
    "ZotLit Cloud answers with an error",
    {
      named: FILE,
      answer: Effect.fail(AccountApiFailed.make({ category: "malformed" })),
    },
    [m.notice_attachment_open_failed()],
  ],
  [
    "the tab shows the newer file already and the library has not synced",
    { named: FILE, answer: locatedAs(OLD_FILE) },
    [],
  ],
] as const)(
  "keeps the PDF that a tab shows on the next tap when %s",
  ([, next, notices]) =>
    withOldPdfInTab(({ pdf, tapAgain, observed }) =>
      Effect.gen(function* () {
        Object.assign(pdf, next);
        yield* tapAgain;
        expect(observed()).toEqual({
          sameTab: true,
          inFront: true,
          place: PLACE,
          loads: 1,
          notices,
        });
      }),
    ),
);

const tapPaper = ({ mobile }: OldPdfInTab) =>
  Effect.sync(() => mobile.openItem(ITEM_KEY, false));

const tapLinkThenPaper = (scene: OldPdfInTab) =>
  Effect.gen(function* () {
    const opener = yield* TargetOpener;
    yield* Effect.forkChild(
      opener.open({ kind: "attachment", attachmentKey: ATTACHMENT_KEY }, false),
    );
    yield* until(
      () => scene.mobile.opens.ofAttachment(ATTACHMENT_KEY) !== undefined,
    );
    yield* tapPaper(scene);
  });

it.effect.each([
  ["opens no tab again", "closes the tab", tapPaper, "closed"],
  ["keeps the old PDF", "stops the load", tapPaper, "kept"],
  ["keeps the old PDF", "stops the load of a link", tapLinkThenPaper, "kept"],
] as const)(
  "tells that ZotLit gets the new file of a replaced PDF while it asks for it, and %s when the person %s",
  ([, , start, end]) =>
    withOldPdfInTab((scene) =>
      Effect.gen(function* () {
        const { t, pdf, leaf, mobile } = scene;
        const gate = yield* Deferred.make<void>();
        pdf.named = FILE;
        pdf.answer = Effect.andThen(Deferred.await(gate), locatedAs(FILE));
        const { view } = leaf;
        const asked = t.locates.length;
        yield* start(scene);
        yield* until(
          () =>
            t.locates.length > asked &&
            mobile.opens.itemState(ITEM_KEY) !== null,
        );
        yield* TestClock.adjust("200 millis");
        const asking = {
          paper: mobile.opens.itemState(ITEM_KEY),
          told: t.notifier.notices.some(({ hidden }) => !hidden),
        };
        if (end === "closed") leaf.detach();
        else mobile.stop(ITEM_KEY);
        yield* Deferred.succeed(gate, undefined);
        yield* until(
          () =>
            mobile.opens.itemState(ITEM_KEY) === null &&
            t.notifier.notices.every(({ hidden }) => hidden),
        );
        expect({
          asking,
          tabs: pdfTabsOf(t),
          loadsAgain: leaf.view !== view,
        }).toEqual({
          asking: { paper: ASKING_CLOUD, told: true },
          tabs: end === "closed" ? [] : [leaf],
          loadsAgain: false,
        });
      }),
    ),
);

it.effect(
  "shows on the paper no more bytes than its PDF has when two restored tabs download the whole file and a tap joins them",
  () =>
    Effect.gen(function* () {
      const gate = yield* Deferred.make<void>();
      const file = pdfAs("Storage 2020.pdf");
      const t = standOf({
        device: deviceWith([[FILE_SYNC_SOURCE_KEY, "zotero-storage"]]),
        folder: memoryStoreFolder(),
        sources: [
          storageSource(file, {
            download: () => Deferred.await(gate).pipe(Effect.as(file().bytes)),
          }),
        ],
        readerMinor: OPEN_PENDING_SINCE_MINOR,
        changes: Stream.make("connected"),
      });
      return yield* Effect.gen(function* () {
        const { opens, openItem } = yield* MobileOpens;
        const tabs = [restoredTab(t), restoredTab(t)];
        openItem(ITEM_KEY, false);
        yield* until(() => opens.ofItem(ITEM_KEY)?.trace.via === "restore");
        const seen: number[] = [];
        opens.subscribeItem(ITEM_KEY, () => {
          const state = opens.itemState(ITEM_KEY);
          if (state?.kind === "fetching") seen.push(state.received);
        });
        yield* Deferred.succeed(gate, undefined);
        yield* Effect.forEach(
          tabs,
          ({ source }) => Effect.promise(() => source),
          { concurrency: 1 },
        );
        expect(Math.max(...seen)).toBe(PDF.byteLength);
      }).pipe(Effect.provide(t.layer));
    }),
);

interface OpenScene {
  readonly mobile: MobileOpensShape;
  readonly t: ReturnType<typeof standOf>;
  readonly tabShown: PromiseWithResolvers<void>;
}

const tap =
  (pane: PaneType | boolean = false) =>
  ({ mobile, t }: OpenScene) =>
    Effect.sync(() => {
      t.inPlace();
      mobile.openItem(ITEM_KEY, pane);
    });

const stopInLibraryView = ({ mobile, t }: OpenScene) => {
  t.inLibraryView();
  mobile.stop(ITEM_KEY);
};

const OPENED_KEYS: ReadonlySet<unknown> = new Set([ATTACHMENT_KEY, "EFGH2345"]);

const showsOpenedPdf = (leaf: WorkspaceLeaf) => {
  const { type, state } = leaf.getViewState();
  return (
    type === SOURCE_VIEW &&
    OPENED_KEYS.has((state as { source?: { key?: unknown } }).source?.key)
  );
};

const pdfTabsOf = (t: ReturnType<typeof standOf>) =>
  t.tabs.leaves.filter(showsOpenedPdf);

const tabOpened = (opens: MobileOpensShape["opens"]) =>
  (opens.ofItem(ITEM_KEY)?.trace.tabMs ?? null) !== null;

const tapWhenTabShown =
  (then: (scene: OpenScene) => void) => (scene: OpenScene) =>
    Effect.gen(function* () {
      yield* tap()(scene);
      scene.tabShown.resolve();
      while (!tabOpened(scene.mobile.opens)) yield* Effect.yieldNow;
      then(scene);
    });

const withTab =
  (shows: boolean, pane: PaneType | boolean = false) =>
  (scene: OpenScene) =>
    Effect.suspend(() => {
      scene.t.addTab(ATTACHMENT_KEY, shows);
      return tap(pane)(scene);
    });

type StartTab =
  | "as it was"
  | "moved or with history added"
  | "another note, opened by the person"
  | "the PDF"
  | "closed by the person";

const startTabOf = ({
  tabs,
  place,
}: ReturnType<typeof standOf>): StartTab | null => {
  if (place === null) return null;
  const { start, first } = place;
  if (!tabs.leaves.includes(start.leaf)) return "closed by the person";
  if (showsOpenedPdf(start.leaf)) return "the PDF";
  if (isDeepStrictEqual(start.shown(), OTHER_NOTE))
    return "another note, opened by the person";
  return isDeepStrictEqual(start.shown(), first) &&
    start.history.backHistory.length === 0
    ? "as it was"
    : "moved or with history added";
};

type Screen =
  | "where the open started"
  | "the Library View"
  | "the PDF"
  | "a New tab"
  | "another tab";

const screenOf = ({
  tabs,
  place,
}: ReturnType<typeof standOf>): Screen | null => {
  const shown = tabs.current;
  if (place === null || shown === null) return null;
  if (shown === place.library.leaf) return "the Library View";
  if (showsOpenedPdf(shown)) return "the PDF";
  if (shown === place.start.leaf) return "where the open started";
  if (shown.getViewState().type === NEW_TAB.state.type) return "a New tab";
  return "another tab";
};

interface TabEnd {
  readonly stand?: (answer: Deferred.Deferred<void>) => Stand;
  readonly act?: (scene: OpenScene) => Effect.Effect<void>;
  readonly tabs: number;
  readonly tabsWhenLent?: number;
  readonly asked: number;
  readonly notices: readonly string[];
  readonly lentTab: StartTab;
  readonly screen: Screen;
  readonly fromLibraryView?: {
    readonly startTab: StartTab;
    readonly screen: Screen;
  };
}

const notInCloudOnceAnswered = (answer: Deferred.Deferred<void>): Stand => ({
  locate: () =>
    Deferred.await(answer).pipe(Effect.andThen(answering("not-in-source")())),
});

const TAB_ENDS: readonly (readonly [string, TabEnd])[] = [
  [
    "the first page drawn",
    {
      tabs: 1,
      asked: 1,
      notices: [],
      lentTab: "the PDF",
      screen: "the PDF",
    },
  ],
  [
    "a sign-in that ZotLit Cloud needs",
    {
      stand: () => ({ plan: "signed-out" }),
      tabs: 0,
      asked: 0,
      notices: [m.notice_open_mobile_signed_out()],
      lentTab: "as it was",
      screen: "where the open started",
    },
  ],
  [
    "a key that Zotero storage needs",
    {
      stand: () => ({
        cloud: false,
        apiKey: false,
        device: new MemoryDeviceStorage(),
      }),
      tabs: 0,
      asked: 0,
      notices: [m.notice_open_mobile_no_api_key()],
      lentTab: "as it was",
      screen: "where the open started",
    },
  ],
  [
    "a WebDAV server to set up",
    {
      stand: () => ({ device: deviceWith([[FILE_SYNC_SOURCE_KEY, "webdav"]]) }),
      tabs: 0,
      asked: 0,
      notices: [m.notice_open_mobile_webdav_setup()],
      lentTab: "as it was",
      screen: "where the open started",
    },
  ],
  [
    "a file that ZotLit Cloud does not hold",
    {
      stand: () => ({ locate: answering("not-in-source") }),
      tabs: 0,
      asked: 1,
      notices: [m.notice_open_mobile_not_in_cloud()],
      lentTab: "as it was",
      screen: "where the open started",
    },
  ],
  [
    "a plan that ZotLit Cloud asks for",
    {
      stand: () => ({ locate: answering("plan-required") }),
      tabs: 0,
      asked: 1,
      notices: [m.notice_open_mobile_plan_required()],
      lentTab: "as it was",
      screen: "where the open started",
    },
  ],
  [
    "ZotLit Cloud offline",
    {
      stand: () => ({ locate: answering("offline") }),
      tabs: 0,
      asked: 1,
      notices: [m.notice_open_mobile_offline()],
      lentTab: "as it was",
      screen: "where the open started",
    },
  ],
  [
    "a failure of ZotLit Cloud after the tab shows",
    {
      stand: (answer) => ({
        locate: () =>
          Deferred.await(answer).pipe(
            Effect.andThen(
              Effect.fail(AccountApiFailed.make({ category: "malformed" })),
            ),
          ),
      }),
      act: tapWhenTabShown(() => {}),
      tabs: 0,
      asked: 1,
      notices: [m.notice_attachment_open_failed()],
      lentTab: "as it was",
      screen: "where the open started",
    },
  ],
  [
    "a Reader that fails before page 1",
    {
      stand: () => ({ readerFails: true }),
      tabs: 1,
      asked: 1,
      notices: [],
      lentTab: "the PDF",
      screen: "the PDF",
    },
  ],
  [
    "a Reader that lets go of its reader before page 1 and keeps the tab with Try again, as after a read that stalls",
    {
      stand: () => ({ readerReleases: true }),
      tabs: 1,
      asked: 1,
      notices: [],
      lentTab: "the PDF",
      screen: "the PDF",
    },
  ],
  [
    "a Stop in the Library View before the tab shows",
    {
      act: (scene) =>
        Effect.gen(function* () {
          yield* tap()(scene);
          while (scene.t.pendings.length === 0) yield* Effect.yieldNow;
          stopInLibraryView(scene);
        }),
      tabs: 0,
      asked: 1,
      notices: [],
      lentTab: "as it was",
      screen: "the Library View",
    },
  ],
  [
    "a Stop in the Library View after the tab shows",
    {
      act: tapWhenTabShown(stopInLibraryView),
      tabs: 0,
      asked: 1,
      notices: [],
      lentTab: "as it was",
      screen: "the Library View",
    },
  ],
  [
    "a Stop inside the tab while it loads",
    {
      act: tapWhenTabShown(({ t }) => {
        const [tab] = pdfTabsOf(t);
        if (tab) t.pressStop(tab);
      }),
      tabs: 0,
      asked: 1,
      notices: [],
      lentTab: "as it was",
      screen: "where the open started",
    },
  ],
  [
    "the person opening another note in the tab while it loads, then a Stop in the Library View",
    {
      act: tapWhenTabShown((scene) => {
        const [tab] = pdfTabsOf(scene.t);
        void tab?.setViewState(OTHER_NOTE.state, OTHER_NOTE.eState);
        stopInLibraryView(scene);
      }),
      tabs: 0,
      asked: 1,
      notices: [],
      lentTab: "another note, opened by the person",
      screen: "the Library View",
    },
  ],
  [
    "the person closing the tab while it loads",
    {
      act: tapWhenTabShown(({ t }) => pdfTabsOf(t)[0]?.detach()),
      tabs: 0,
      asked: 1,
      notices: [],
      lentTab: "closed by the person",
      screen: "a New tab",
    },
  ],
  [
    "the person moving to a New tab while it loads, then a refusal",
    {
      stand: notInCloudOnceAnswered,
      act: tapWhenTabShown(({ t }) => t.inNewTab()),
      tabs: 0,
      asked: 1,
      notices: [m.notice_open_mobile_not_in_cloud()],
      lentTab: "as it was",
      screen: "a New tab",
    },
  ],
  [
    "the person moving to a New tab while it loads, then a Stop in a Library View of the side drawer",
    {
      act: tapWhenTabShown(({ mobile, t }) => {
        t.inNewTab();
        mobile.stop(ITEM_KEY);
      }),
      tabs: 0,
      asked: 1,
      notices: [],
      lentTab: "as it was",
      screen: "a New tab",
    },
  ],
  [
    "the person moving to a New tab while it loads, then the first page drawn",
    {
      act: tapWhenTabShown(({ t }) => t.inNewTab()),
      tabs: 1,
      asked: 1,
      notices: [],
      lentTab: "the PDF",
      screen: "a New tab",
    },
  ],
  [
    "the person closing the Library View while it loads, then a Stop inside the tab",
    {
      act: tapWhenTabShown(({ t }) => {
        t.place?.library.leaf.detach();
        const [tab] = pdfTabsOf(t);
        if (tab) t.pressStop(tab);
      }),
      tabs: 0,
      asked: 1,
      notices: [],
      lentTab: "as it was",
      screen: "where the open started",
      fromLibraryView: {
        startTab: "closed by the person",
        screen: "a New tab",
      },
    },
  ],
  [
    "the person closing the Library View while it loads, then a refusal",
    {
      stand: notInCloudOnceAnswered,
      act: tapWhenTabShown(({ t }) => t.place?.library.leaf.detach()),
      tabs: 0,
      asked: 1,
      notices: [m.notice_open_mobile_not_in_cloud()],
      lentTab: "as it was",
      screen: "where the open started",
      fromLibraryView: {
        startTab: "closed by the person",
        screen: "a New tab",
      },
    },
  ],
  [
    "a second tap on the paper that joins the open",
    {
      act: tapWhenTabShown(({ mobile }) => mobile.openItem(ITEM_KEY, false)),
      tabs: 1,
      asked: 1,
      notices: [],
      lentTab: "the PDF",
      screen: "the PDF",
    },
  ],
  [
    "a tap on another paper during the open",
    {
      act: (scene) =>
        Effect.sync(() => {
          scene.t.inPlace();
          scene.mobile.openItem(ITEM_KEY, false);
          scene.t.inPlace();
          scene.mobile.openItem(OTHER_ITEM_KEY, false);
        }),
      tabs: 2,
      tabsWhenLent: 1,
      asked: 2,
      notices: [],
      lentTab: "the PDF",
      screen: "the PDF",
    },
  ],
  [
    "a tap on a paper whose PDF a tab shows",
    {
      act: withTab(true),
      tabs: 1,
      asked: 0,
      notices: [],
      lentTab: "as it was",
      screen: "the PDF",
    },
  ],
  [
    "a tap on a paper whose tab shows no PDF, as a refused restored tab",
    {
      act: withTab(false),
      tabs: 1,
      asked: 1,
      notices: [],
      lentTab: "the PDF",
      screen: "the PDF",
    },
  ],
  [
    "a refusal of a tap on a paper whose tab shows no PDF",
    {
      stand: () => ({ locate: answering("not-in-source") }),
      act: withTab(false),
      tabs: 1,
      asked: 1,
      notices: [m.notice_open_mobile_not_in_cloud()],
      lentTab: "as it was",
      screen: "where the open started",
    },
  ],
  [
    "Open in split of a paper whose PDF a tab shows",
    {
      act: withTab(true, "split"),
      tabs: 2,
      asked: 1,
      notices: [],
      lentTab: "as it was",
      screen: "the PDF",
    },
  ],
  [
    "a refusal of Open in split of a paper whose PDF a tab shows",
    {
      stand: () => ({ locate: answering("not-in-source") }),
      act: withTab(true, "split"),
      tabs: 1,
      asked: 1,
      notices: [m.notice_open_mobile_not_in_cloud()],
      lentTab: "as it was",
      screen: "where the open started",
    },
  ],
];

const OPEN_PLACES = [
  ["the Library View, in a tab of its own", "library-view"],
  ["an open note, in the tab that Obsidian lends from it", "note"],
  ["a tab that shows another PDF, which Obsidian lends", "another-pdf"],
] as const;

const openStand = (
  answer: Deferred.Deferred<void>,
  tabShown: PromiseWithResolvers<void>,
): Stand => ({
  device: cloudChosen(),
  readerMinor: OPEN_PENDING_SINCE_MINOR,
  changes: Stream.make("connected"),
  readerResolvesPendingTabs: true,
  locate: () => Deferred.await(answer).pipe(Effect.as(located)),
  whilePending: () => tabShown.promise,
});

it.effect.each(
  TAB_ENDS.flatMap(([name, end]) =>
    OPEN_PLACES.map(([place, origin]) => [name, place, end, origin] as const),
  ),
)(
  "leaves no tab without a Reader, no second tab of a PDF and every other tab as it was at the end of an open by %s, from %s, and shows where the person tapped",
  ([, , end, origin]) =>
    Effect.gen(function* () {
      servePdf();
      const answer = yield* Deferred.make<void>();
      const tabShown = Promise.withResolvers<void>();
      const t = standOf({
        ...openStand(answer, tabShown),
        origin,
        ...end.stand?.(answer),
      });
      return yield* Effect.gen(function* () {
        const mobile = yield* MobileOpens;
        yield* (end.act ?? tap())({ mobile, t, tabShown });
        tabShown.resolve();
        yield* Deferred.succeed(answer, undefined);
        const ended = () =>
          mobile.opens.itemState(ITEM_KEY) === null &&
          mobile.opens.itemState(OTHER_ITEM_KEY) === null &&
          t.tabs.answered === t.pendings.length;
        for (let turn = 0; turn < 5_000 && !ended(); turn++)
          yield* Effect.yieldNow;
        const observed = () => ({
          running: !ended(),
          tabs: pdfTabsOf(t).length,
          asked: t.pendings.length,
          notices: titlesOf(t.notifier),
          startTab: startTabOf(t),
          screen: screenOf(t),
        });
        const lent = origin !== "library-view";
        const expected = {
          running: false,
          tabs: lent ? (end.tabsWhenLent ?? end.tabs) : end.tabs,
          asked: end.asked,
          notices: end.notices,
          startTab: lent
            ? end.lentTab
            : (end.fromLibraryView?.startTab ?? "as it was"),
          screen: lent
            ? end.screen
            : (end.fromLibraryView?.screen ??
              (end.screen === "where the open started"
                ? "the Library View"
                : end.screen)),
        };
        for (
          let turn = 0;
          turn < 100 && !isDeepStrictEqual(observed(), expected);
          turn++
        )
          yield* Effect.yieldNow;
        expect(observed()).toEqual(expected);
      }).pipe(Effect.provide(t.layer));
    }),
);

it.effect.each([
  ["a note", "note", "start", NOTE, "as it was"],
  ["a New tab", "library-view", "blank", NEW_TAB, "closed"],
] as const)(
  "shows the Library View after a Stop in it when the open took %s that was active but hidden behind the Library View",
  ([, origin, hidden, first, end]) =>
    Effect.gen(function* () {
      servePdf();
      const answer = yield* Deferred.make<void>();
      const tabShown = Promise.withResolvers<void>();
      const t = standOf({ ...openStand(answer, tabShown), origin });
      return yield* Effect.gen(function* () {
        const mobile = yield* MobileOpens;
        const tab = t.hideActiveBehindLibraryView(hidden);
        if (tab === null) return expect.fail("The stand has no place");
        mobile.openItem(ITEM_KEY, false);
        while (t.pendings.length === 0) yield* Effect.yieldNow;
        stopInLibraryView({ mobile, t, tabShown });
        tabShown.resolve();
        yield* Deferred.succeed(answer, undefined);
        const observed = () => ({
          tabs: pdfTabsOf(t).length,
          screen: screenOf(t),
          hidden: !t.tabs.leaves.includes(tab.leaf)
            ? "closed"
            : isDeepStrictEqual(tab.shown(), first) &&
                tab.history.backHistory.length === 0
              ? "as it was"
              : "changed",
        });
        const expected = { tabs: 0, screen: "the Library View", hidden: end };
        for (
          let turn = 0;
          turn < 5_000 && !isDeepStrictEqual(observed(), expected);
          turn++
        )
          yield* Effect.yieldNow;
        expect(observed()).toEqual(expected);
      }).pipe(Effect.provide(t.layer));
    }),
);

it.effect(
  "tells the Reader that the open was stopped, and closes the tab, after Try again in a refused tab and a Stop in the Library View",
  () =>
    Effect.gen(function* () {
      servePdf();
      const answer = yield* Deferred.make<void>();
      const tabShown = Promise.withResolvers<void>();
      let locates = 0;
      const t = standOf({
        ...openStand(answer, tabShown),
        origin: "library-view",
        locate: () =>
          locates++ === 0
            ? answering("not-in-source")()
            : Deferred.await(answer).pipe(Effect.as(located)),
      });
      return yield* Effect.gen(function* () {
        const mobile = yield* MobileOpens;
        const scene = { mobile, t, tabShown };
        const refused = t.addTab(ATTACHMENT_KEY, false);
        tabShown.resolve();
        yield* tap()(scene);
        while (
          mobile.opens.itemState(ITEM_KEY) !== null ||
          t.tabs.answered < t.pendings.length
        )
          yield* Effect.yieldNow;
        t.tryAgainIn(ATTACHMENT_KEY, refused);
        while (mobile.opens.itemState(ITEM_KEY) === null)
          yield* Effect.yieldNow;
        stopInLibraryView(scene);
        yield* Deferred.succeed(answer, undefined);
        const observed = () => ({
          answer: t.answers.at(-1) ?? null,
          tabs: pdfTabsOf(t).length,
          notices: titlesOf(t.notifier),
          screen: screenOf(t),
        });
        const expected = {
          answer: "stopped",
          tabs: 0,
          notices: [m.notice_open_mobile_not_in_cloud()],
          screen: "the Library View",
        };
        for (
          let turn = 0;
          turn < 5_000 && !isDeepStrictEqual(observed(), expected);
          turn++
        )
          yield* Effect.yieldNow;
        expect(observed()).toEqual(expected);
      }).pipe(Effect.provide(t.layer));
    }),
);

it.effect.each([
  ["the Reader asks for the PDF before the Stop", false],
  ["the Stop comes before the Reader asks for the PDF", true],
] as const)(
  "tells the Reader that the open was stopped, closes the tab and shows the Library View when %s",
  ([, readerAsksAfterPending]) =>
    Effect.gen(function* () {
      servePdf();
      const answer = yield* Deferred.make<void>();
      const tabShown = Promise.withResolvers<void>();
      const t = standOf({
        ...openStand(answer, tabShown),
        origin: "library-view",
        readerAsksAfterPending,
      });
      return yield* Effect.gen(function* () {
        const mobile = yield* MobileOpens;
        const scene = { mobile, t, tabShown };
        yield* tap()(scene);
        while (t.pendings.length === 0) yield* Effect.yieldNow;
        stopInLibraryView(scene);
        tabShown.resolve();
        yield* Deferred.succeed(answer, undefined);
        const observed = () => ({
          answers: t.answers,
          tabs: pdfTabsOf(t).length,
          notices: titlesOf(t.notifier),
          screen: screenOf(t),
        });
        const expected = {
          answers: ["stopped"],
          tabs: 0,
          notices: [],
          screen: "the Library View",
        };
        for (
          let turn = 0;
          turn < 5_000 && !isDeepStrictEqual(observed(), expected);
          turn++
        )
          yield* Effect.yieldNow;
        expect(observed()).toEqual(expected);
      }).pipe(Effect.provide(t.layer));
    }),
);

it.effect(
  "leaves a tab that shows after ZotLit unloaded during its open to the Reader, so that the tab asks for its PDF again when ZotLit loads",
  () =>
    Effect.gen(function* () {
      servePdf();
      const gate = yield* Deferred.make<void>();
      const tabShown = Promise.withResolvers<void>();
      const t = standOf({
        ...slowCloud(gate, OPEN_PENDING_SINCE_MINOR),
        readerResolvesPendingTabs: true,
        whilePending: () => tabShown.promise,
      });
      yield* Effect.gen(function* () {
        const { openItem } = yield* MobileOpens;
        openItem(ITEM_KEY, false);
        while (t.pendings.length === 0) yield* Effect.yieldNow;
      }).pipe(Effect.provide(t.layer));
      tabShown.resolve();
      while (t.tabs.answered === 0) yield* Effect.yieldNow;
      for (let turn = 0; turn < 20; turn++) yield* Effect.yieldNow;
      expect({
        tabs: t.tabs.leaves.length,
        detached: t.tabs.detached,
      }).toEqual({ tabs: 1, detached: 0 });
    }),
);

it.effect(
  "counts the time of a whole download in the trace of its open: the time from the address to its last byte, and its slowest read",
  () =>
    Effect.gen(function* () {
      const counts = { locates: 0, downloads: 0 };
      const gate = yield* Deferred.make<void>();
      const file = pdfAs("Storage 2020.pdf");
      const t = standOf({
        device: deviceWith([[FILE_SYNC_SOURCE_KEY, "zotero-storage"]]),
        folder: memoryStoreFolder(),
        sources: [
          storageSource(file, {
            ...counted(counts),
            download: () => Deferred.await(gate).pipe(Effect.as(file().bytes)),
          }),
        ],
        readerMinor: OPEN_PENDING_SINCE_MINOR,
        changes: Stream.make("connected"),
      });
      using logs = captureLogRecords("info");
      return yield* Effect.gen(function* () {
        const { openItem } = yield* MobileOpens;
        openItem(ITEM_KEY, false);
        while (t.pendings.length === 0) yield* Effect.yieldNow;
        yield* TestClock.adjust("500 millis");
        const resolving = yield* Effect.forkChild(resolveOnce(t));
        while (counts.downloads === 0) yield* Effect.yieldNow;
        yield* TestClock.adjust("1200 millis");
        yield* Deferred.succeed(gate, undefined);
        yield* Fiber.join(resolving);
        drawAtOnce(t.extensions, ATTACHMENT_KEY);
        yield* Effect.promise(() => Promise.resolve());
        const end = logs.records
          .filter(({ properties }) => properties["openId"] === 1)
          .at(-1)?.properties;
        expect(
          Object.fromEntries(
            ["outcome", "networkReads", "networkMs", "slowestReadMs"].map(
              (name) => [name, end?.[name]],
            ),
          ),
        ).toEqual({
          outcome: "opened",
          networkReads: 1,
          networkMs: 1200,
          slowestReadMs: 1200,
        });
      }).pipe(Effect.provide(t.layer));
    }),
);

it.effect(
  "logs a whole download from Zotero storage at info: its first bytes, its end with its bytes, and the end of the open with them; the Reader hears its size before its first byte",
  () =>
    Effect.gen(function* () {
      const counts = { locates: 0, downloads: 0 };
      const t = standOf({
        ...fromStorage(counts, { folder: memoryStoreFolder() }),
        readerMinor: OPEN_PENDING_SINCE_MINOR,
        changes: Stream.make("connected"),
      });
      using logs = captureLogRecords("info");
      return yield* Effect.gen(function* () {
        const { openItem } = yield* MobileOpens;
        openItem(ITEM_KEY, false);
        while (t.pendings.length === 0) yield* Effect.yieldNow;
        const reported: unknown[] = [];
        const answer = yield* resolveOnce(t, reported);
        drawAtOnce(t.extensions, ATTACHMENT_KEY);
        yield* Effect.promise(() => Promise.resolve());
        const lines = logs.records.filter(
          ({ properties }) => properties["openId"] === 1,
        );
        const end = lines.at(-1)?.properties;
        expect({
          answer: answer.kind,
          reported: reported.slice(-2),
          lines: lines.map(({ rawMessage }) => rawMessage),
          ended: lines.find(
            ({ rawMessage }) => rawMessage === "The download of an open ended",
          )?.properties["bytes"],
          end: [end?.["outcome"], end?.["networkReads"], end?.["networkBytes"]],
        }).toEqual({
          answer: "source",
          reported: [
            { from: "Zotero storage", received: 0, total: PDF.byteLength },
            {
              from: "Zotero storage",
              received: PDF.byteLength,
              total: PDF.byteLength,
            },
          ],
          lines: [
            "An open of the PDF of a paper was asked",
            "The Reader opened the tab of an open",
            "An open chose its source",
            "The source answered where the file is",
            "The first bytes of an open arrived",
            "The download of an open ended",
            "An open of an attachment ended",
          ],
          ended: PDF.byteLength,
          end: ["opened", 1, PDF.byteLength],
        });
      }).pipe(Effect.provide(t.layer));
    }),
);
