import { Effect, Layer } from "effect";
import {
  FetchHttpClient,
  HttpClient,
  HttpClientError,
  HttpClientResponse,
} from "effect/http";

import { regex } from "@zotlit/config/regex";

import type {
  Collection as WebApiCollection,
  CollectionData as WebApiCollectionData,
  Group as WebApiGroup,
  Item as WebApiItem,
  ItemData as WebApiItemData,
  KeyDescription as WebApiKey,
  Library as WebApiLibrary,
} from "@zotlit/zotero-api";

import type { FixtureApiControls } from "./api-controls.ts";
import {
  checkDelete,
  isWriteRefusal,
  parseItems,
  writeItem,
  writeSetting,
} from "./item-writes.ts";
import type { FakeWriter } from "./item-writes.ts";

export type WebApiFetch = (
  url: URL,
  init: {
    readonly method: string;
    readonly headers: Readonly<Record<string, string>>;
    readonly body?: BodyInit;
    readonly redirect: "error";
    readonly signal: AbortSignal;
  },
) => Promise<Response>;

export function layerWebApiFetch(
  fetch: WebApiFetch,
): Layer.Layer<HttpClient.HttpClient> {
  return FetchHttpClient.layer.pipe(
    Layer.provide(
      Layer.succeed(FetchHttpClient.Fetch, (url, init) =>
        fetch(url as URL, init as Parameters<WebApiFetch>[1]),
      ),
    ),
  );
}

export function fakeHttpClient(api: {
  handle(request: Request): Promise<Response>;
}): HttpClient.HttpClient {
  return HttpClient.make((request, url) =>
    Effect.tryPromise({
      try: async () =>
        HttpClientResponse.fromWeb(
          request,
          await api.handle(
            new Request(url, {
              method: request.method,
              headers: request.headers,
            }),
          ),
        ),
      catch: (cause) =>
        new HttpClientError.HttpClientError({
          reason: new HttpClientError.TransportError({ request, cause }),
        }),
    }),
  );
}

const SAFELISTED_RESPONSE_HEADERS = [
  "cache-control",
  "content-language",
  "content-length",
  "content-type",
  "expires",
  "last-modified",
  "pragma",
];

export function crossOriginFetch(fetch: WebApiFetch): WebApiFetch {
  return async (url, init) => {
    const response = await fetch(url, {
      ...init,
      headers: { ...init.headers, Origin: "app://obsidian.md" },
    });
    const exposed = new Set(
      SAFELISTED_RESPONSE_HEADERS.concat(
        (response.headers.get("Access-Control-Expose-Headers") ?? "")
          .split(",")
          .map((name) => name.trim().toLowerCase()),
      ),
    );
    const headers = new Headers();
    for (const [name, value] of response.headers) {
      if (exposed.has(name)) headers.set(name, value);
    }
    return new Response(response.body, { status: response.status, headers });
  };
}

export const FAKE_SCHEMA_VERSION = 42;
export const DEFAULT_LIMIT = 25;
export const MAX_LIMIT = 100;
const MAX_START = 50000;
const MAX_GROUP_LIST_START = 1000;
const GROUP_FORMATS = ["atom", "json", "etags", "versions"];
const ITEM_FORMATS = [
  "atom",
  "bib",
  "globalKeys",
  "json",
  "keys",
  "versions",
  "bibtex",
  "biblatex",
  "bookmarks",
  "coins",
  "csljson",
  "csv",
  "endnote_xml",
  "evernote",
  "rdf_bibliontology",
  "rdf_dc",
  "rdf_zotero",
  "mods",
  "refer",
  "refworks_tagged",
  "ris",
  "tei",
  "wikipedia",
];
const PHP_NUMERIC_RE = regex(
  "^[ \\t\\n\\r\\v\\f]*[+-]?(?:[0-9]+(?:\\.[0-9]*)?|\\.[0-9]+)(?:[eE][+-]?[0-9]+)?[ \\t\\n\\r\\v\\f]*$",
);

export const CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Expose-Headers":
    "Backoff, ETag, Last-Modified-Version, Link, Retry-After, Total-Results, Zotero-API-Version, Zotero-Full-Text-Reindexing, Zotero-TTS-Standard-Credits-Remaining, Zotero-TTS-Premium-Credits-Remaining, Zotero-TTS-Dev",
  "Access-Control-Allow-Headers":
    "Authorization, Content-Type, If-Match, If-None-Match, If-Modified-Since-Version, If-Unmodified-Since-Version, Zotero-API-Key, Zotero-API-Version, Zotero-Schema-Version, Zotero-Write-Token",
  "Access-Control-Allow-Methods": "HEAD, GET, POST, PUT, PATCH, DELETE",
  "Access-Control-Max-Age": "86400",
};

export interface FakeLibraryRef {
  readonly type: "user" | "group";
  readonly id: number;
}

export interface FakeLibraryRecords {
  readonly library: WebApiLibrary;
  readonly group: WebApiGroup | null;
  readonly collections: readonly WebApiCollection[];
  readonly items: readonly WebApiItem[];
}

export interface FakeRequest {
  readonly host: string;
  readonly method: string;
  readonly path: string;
  readonly query: Readonly<Record<string, string>>;
  readonly ifModifiedSinceVersion: number | null;
  readonly key: "valid" | "invalid" | "absent";
  readonly headers: Readonly<Record<string, string>>;
  status: number | null;
  objects: number;
}

export interface FakeAnswer {
  readonly status: number;
  readonly headers?: Readonly<Record<string, string>>;
  readonly body?: string;
}

export type FakeRule = {
  readonly match: (request: FakeRequest) => boolean;
  readonly times?: number;
  readonly before?: (api: FakeZoteroApi) => void;
  readonly backoff?: number;
  readonly truncate?: number;
} & (
  | { readonly answer?: FakeAnswer; readonly loseAnswer?: never }
  | { readonly answer?: never; readonly loseAnswer: true }
);

export class LostAnswer extends TypeError {
  constructor() {
    super("Failed to fetch");
  }
}

/**
 * The file of an attachment in Zotero storage, as `storageFileItems` holds it
 * (zotero-dataserver@318c442 model/Storage.inc.php:45-58): a single file has
 * its size, a snapshot stored as a ZIP has none. `bytes` is what the file
 * host serves for its signed address (the attachment proxy serves the main
 * file of a ZIP); zero bytes of `size`, or none for a ZIP, without it.
 */
export type FakeStoredFile = (
  | { readonly size: number }
  | { readonly zip: true }
) & { readonly bytes?: Uint8Array };

export const FAKE_FILE_HOST = "https://files.zotero.net";

export type FakeItemMeta = NonNullable<WebApiItem["meta"]>;
export type FakeUser = NonNullable<FakeItemMeta["createdByUser"]>;

interface StoredObject<Data> {
  version: number;
  data: Data;
  meta: FakeItemMeta;
  file?: FakeStoredFile;
}

export interface FakeItemOptions {
  readonly file?: FakeStoredFile | null;
}

const CHILD_TYPES = new Set(["attachment", "note", "annotation"]);

const STORED_FILE_LINK_MODES = new Set([
  "imported_file",
  "imported_url",
  "embedded_image",
]);

export interface FakeItemInput {
  readonly key: string;
  readonly itemType: string;
  readonly [field: string]: unknown;
}

interface Deletion {
  readonly objectType: "collection" | "item" | "search" | "setting";
  readonly key: string;
  readonly version: number;
  readonly createdByUser?: FakeUser;
}

export class FakeLibrary {
  readonly ref: FakeLibraryRef;
  readonly name: string;
  version = 0;
  readonly collections = new Map<string, StoredObject<WebApiCollectionData>>();
  readonly items = new Map<string, StoredObject<WebApiItemData>>();
  readonly settings = new Map<string, { value: unknown; version: number }>();
  readonly deletions: Deletion[] = [];
  group: WebApiGroup | null;
  #childCounts: {
    readonly version: number;
    readonly counts: ReadonlyMap<
      string,
      { readonly files: number; readonly notes: number }
    >;
  } | null = null;

  constructor(ref: FakeLibraryRef, name: string, group: WebApiGroup | null) {
    this.ref = ref;
    this.name = name;
    this.group = group;
  }

  load(records: FakeLibraryRecords): void {
    for (const collection of records.collections) {
      const version = Math.max(collection.version, 1);
      this.collections.set(collection.key, {
        version,
        data: { ...collection.data, version },
        meta: collection.meta ?? {},
      });
      this.version = Math.max(this.version, version);
    }
    for (const item of records.items) {
      const version = Math.max(item.version, 1);
      const enclosure = item.links?.enclosure;
      this.items.set(item.key, {
        version,
        data: { ...item.data, version },
        meta: item.meta ?? {},
        ...(enclosure && {
          file:
            typeof enclosure.length === "number"
              ? { size: enclosure.length }
              : { zip: true },
        }),
      });
      this.version = Math.max(this.version, version);
    }
  }

  childCount(key: string, { notes }: { readonly notes: boolean }): number {
    if (this.#childCounts?.version !== this.version) {
      const counts = new Map<string, { files: number; notes: number }>();
      for (const { data } of this.items.values()) {
        if (typeof data.parentItem !== "string") continue;
        const count = counts.get(data.parentItem) ?? { files: 0, notes: 0 };
        count[data.itemType === "note" ? "notes" : "files"] += 1;
        counts.set(data.parentItem, count);
      }
      this.#childCounts = { version: this.version, counts };
    }
    const count = this.#childCounts.counts.get(key) ?? { files: 0, notes: 0 };
    return count.files + (notes ? count.notes : 0);
  }

  #bump(): number {
    this.version += 1;
    return this.version;
  }

  #forgetDeletion(objectType: Deletion["objectType"], key: string): void {
    for (let index = this.deletions.length - 1; index >= 0; index--) {
      const deletion = this.deletions[index]!;
      if (deletion.objectType === objectType && deletion.key === key) {
        this.deletions.splice(index, 1);
      }
    }
  }

  putItem(
    data: FakeItemInput,
    meta: object = {},
    { file }: FakeItemOptions = {},
  ): number {
    const version = this.#bump();
    this.#forgetDeletion("item", data.key);
    const previous = this.items.get(data.key);
    const stored = file === undefined ? previous?.file : (file ?? undefined);
    this.items.set(data.key, {
      version,
      data: { ...data, version },
      meta: previous?.meta ?? (meta as FakeItemMeta),
      ...(stored && { file: stored }),
    });
    return version;
  }

  updateItem(
    key: string,
    change: Partial<WebApiItemData>,
    options?: FakeItemOptions,
  ): number {
    const stored = this.items.get(key);
    if (!stored) throw new Error(`The fake library has no item ${key}`);
    return this.putItem({ ...stored.data, ...change, key }, {}, options);
  }

  trashItem(key: string): number {
    return this.updateItem(key, { deleted: 1 });
  }

  restoreItem(key: string): number {
    const stored = this.items.get(key);
    if (!stored) throw new Error(`The fake library has no item ${key}`);
    const { deleted: _deleted, ...data } = stored.data;
    return this.putItem(data);
  }

  deleteItem(key: string): number {
    const version = this.#bump();
    const doomed = [key];
    for (let index = 0; index < doomed.length; index++) {
      for (const [childKey, child] of this.items) {
        if (child.data.parentItem === doomed[index]) doomed.push(childKey);
      }
    }
    for (const doomedKey of doomed) {
      const createdByUser = this.items.get(doomedKey)?.meta.createdByUser;
      if (this.items.delete(doomedKey)) {
        this.deletions.push({
          objectType: "item",
          key: doomedKey,
          version,
          ...(createdByUser && { createdByUser }),
        });
      }
    }
    return version;
  }

  putSetting(key: string, value: unknown): number {
    const version = this.#bump();
    this.#forgetDeletion("setting", key);
    this.settings.set(key, { value, version });
    return version;
  }

  deleteSetting(key: string): number {
    const version = this.#bump();
    this.settings.delete(key);
    this.deletions.push({ objectType: "setting", key, version });
    return version;
  }

  putCollection(data: Pick<WebApiCollectionData, "key" | "name" | "parentCollection" | "relations" | "deleted">): number {
    const version = this.#bump();
    this.#forgetDeletion("collection", data.key);
    const previous = this.collections.get(data.key);
    this.collections.set(data.key, {
      version,
      data: { ...data, version },
      meta: previous?.meta ?? {},
    });
    return version;
  }

  deleteCollection(key: string): number {
    const version = this.#bump();
    const doomed = new Set([key]);
    for (let grew = true; grew; ) {
      grew = false;
      for (const [childKey, child] of this.collections) {
        if (
          child.data.parentCollection !== false &&
          doomed.has(child.data.parentCollection) &&
          !doomed.has(childKey)
        ) {
          doomed.add(childKey);
          grew = true;
        }
      }
    }
    for (const doomedKey of doomed) {
      this.collections.delete(doomedKey);
      this.deletions.push({ objectType: "collection", key: doomedKey, version });
    }
    for (const item of this.items.values()) {
      const collections = item.data.collections ?? [];
      if (collections.some((member) => doomed.has(member))) {
        item.version = version;
        item.data = {
          ...item.data,
          version,
          collections: collections.filter((member) => !doomed.has(member)),
        };
      }
    }
    return version;
  }

  libraryJSON(baseUrl: string): WebApiLibrary {
    const path =
      this.ref.type === "user" ? `users/${this.ref.id}` : `groups/${this.ref.id}`;
    return {
      type: this.ref.type,
      id: this.ref.id,
      name: this.name,
      links: {
        alternate: {
          href: `${baseUrl.replace("api.", "www.")}/${path}`,
          type: "text/html",
        },
      },
    };
  }
}

export const READ_ALL_ACCESS: WebApiKey["access"] = {
  user: { library: true, notes: true, files: true, write: false },
  groups: { all: { library: true, write: false } },
};

export interface FakeKeyGrant {
  readonly access: WebApiKey["access"];
  readonly userID: number;
  readonly username: string;
}

const USER_GROUPS_RE = regex("^/users/(?<userID>[0-9]+)/groups$");
const GROUP_RE = regex("^/groups/(?<groupID>[0-9]+)$");
const SCOPED_RE = regex("^/(?<kind>users|groups)/(?<id>[0-9]+)/(?<target>.+)$");
const WRITE_RE = regex(
  "^/(?<kind>users|groups)/(?<id>[0-9]+)/(?<objects>items|settings)(?:/(?<key>[^/]+))?$",
);
const SETTING_RE = regex("^settings/(?<name>[^/]+)$");
const FILE_VIEW_URL_RE = regex("^items/(?<key>[^/]+)/file/view/url$");

export interface FakeZoteroApiOptions {
  readonly userID: number;
  readonly username: string;
  readonly baseUrl?: string;
}

interface Waiter {
  readonly predicate: (api: FakeZoteroApi) => boolean;
  readonly resolve: () => void;
}

function headerRecord(headers: Headers): Record<string, string> {
  const record: Record<string, string> = {};
  for (const [name, value] of headers) {
    if (name === "zotero-api-key" || name === "authorization") continue;
    record[name] = value;
  }
  return record;
}

export function presentedApiKey(headers: Headers): string | null {
  return (
    headers.get("Zotero-API-Key") ??
    headers.get("Authorization")?.replace(/^Bearer /, "") ??
    null
  );
}

export class FakeZoteroApi {
  readonly userID: number;
  readonly username: string;
  baseUrl: string;
  readonly keys = new Map<string, FakeKeyGrant>();
  readonly user: FakeLibrary;
  readonly groups = new Map<number, FakeLibrary>();
  readonly neighbours = new Set<FakeZoteroApi>();
  readonly requests: FakeRequest[] = [];
  readonly #bytesBySignedPath = new Map<string, Uint8Array>();
  #signedCount = 0;
  readonly #rules: { rule: FakeRule; left: number }[] = [];
  readonly #holds: { match: (request: FakeRequest) => boolean; gate: Promise<void> }[] = [];
  readonly #waiters: Waiter[] = [];
  readonly #writeFrameReceivers = new Set<(frame: string) => void>();
  inFlight = 0;
  maxInFlight = 0;
  schemaVersion = FAKE_SCHEMA_VERSION;

  constructor({
    userID,
    username,
    baseUrl = "https://api.zotero.org",
  }: FakeZoteroApiOptions) {
    this.userID = userID;
    this.username = username;
    this.baseUrl = baseUrl;
    this.user = new FakeLibrary({ type: "user", id: userID }, username, null);
  }

  addKey(
    key: string,
    access: WebApiKey["access"],
    account: { readonly userID: number; readonly username: string } = this,
  ): void {
    this.keys.set(key, {
      access,
      userID: account.userID,
      username: account.username,
    });
  }

  revokeKey(key: string): void {
    this.keys.delete(key);
  }

  loadLibraries(records: readonly FakeLibraryRecords[]): void {
    for (const record of records) {
      if (record.group) {
        this.addGroup(record.group).load(record);
      } else {
        this.user.load(record);
      }
    }
  }

  addGroup(group: WebApiGroup): FakeLibrary {
    const library = new FakeLibrary(
      { type: "group", id: group.id },
      group.data.name,
      group,
    );
    this.groups.set(group.id, library);
    return library;
  }

  leaveGroup(groupID: number): void {
    this.groups.delete(groupID);
  }

  library(ref: FakeLibraryRef): FakeLibrary {
    const library = ref.type === "user" ? this.user : this.groups.get(ref.id);
    if (!library) throw new Error(`The fake API has no library ${ref.type} ${ref.id}`);
    return library;
  }

  inject(rule: FakeRule): void {
    this.#rules.push({ rule, left: rule.times ?? 1 });
  }

  hold(match: (request: FakeRequest) => boolean): () => void {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const hold = { match, gate };
    this.#holds.push(hold);
    return () => {
      this.#holds.splice(this.#holds.indexOf(hold), 1);
      release();
    };
  }

  onWriteFrame(receive: (frame: string) => void): Disposable {
    this.#writeFrameReceivers.add(receive);
    return { [Symbol.dispose]: () => void this.#writeFrameReceivers.delete(receive) };
  }

  until(predicate: (api: FakeZoteroApi) => boolean): Promise<void> {
    if (predicate(this)) return Promise.resolve();
    return new Promise((resolve) => this.#waiters.push({ predicate, resolve }));
  }

  #notify(): void {
    for (const waiter of this.#waiters.slice()) {
      if (waiter.predicate(this)) {
        this.#waiters.splice(this.#waiters.indexOf(waiter), 1);
        waiter.resolve();
      }
    }
  }

  clearRequests(): void {
    this.requests.length = 0;
  }

  clearRules(): void {
    this.#rules.length = 0;
  }

  async handle(
    request: Request,
    controls?: FixtureApiControls,
  ): Promise<Response> {
    const url = new URL(request.url);
    const presented = presentedApiKey(request.headers);
    const since = request.headers.get("If-Modified-Since-Version");
    const entry: FakeRequest = {
      host: url.origin,
      method: request.method,
      path: url.pathname,
      query: Object.fromEntries(url.searchParams),
      ifModifiedSinceVersion: since === null ? null : Number(since),
      key:
        presented === null
          ? "absent"
          : this.keys.has(presented)
            ? "valid"
            : "invalid",
      headers: headerRecord(request.headers),
      status: null,
      objects: 0,
    };
    this.requests.push(entry);
    this.inFlight += 1;
    this.maxInFlight = Math.max(this.maxInFlight, this.inFlight);
    this.#notify();
    try {
      for (const hold of this.#holds.slice()) {
        if (hold.match(entry)) await hold.gate;
      }
      if (controls?.gate && entry.method !== "OPTIONS") await controls.gate;
      const response =
        entry.host === FAKE_FILE_HOST
          ? this.#fileHost(entry)
          : this.#answer(entry, presented, {
              controls,
              body: ["POST", "PUT"].includes(entry.method) ? await request.text() : "",
            });
      entry.status = response.status;
      return response;
    } finally {
      this.inFlight -= 1;
      this.#notify();
    }
  }

  #account(userID: number): FakeZoteroApi | undefined {
    if (userID === this.userID) return this;
    return [...this.neighbours].find((neighbour) => neighbour.userID === userID);
  }

  #groupHolder(
    groupID: number,
  ): { account: FakeZoteroApi; library: FakeLibrary } | undefined {
    for (const account of [this, ...this.neighbours]) {
      const library = account.groups.get(groupID);
      if (library) return { account, library };
    }
    return undefined;
  }

  #takeRule(entry: FakeRequest): FakeRule | undefined {
    const found = this.#rules.find(({ rule, left }) => left > 0 && rule.match(entry));
    if (!found) return undefined;
    found.left -= 1;
    return found.rule;
  }

  #answer(
    entry: FakeRequest,
    presented: string | null,
    {
      controls,
      body,
    }: { controls: FixtureApiControls | undefined; body: string },
  ): Response {
    const cors = entry.headers.origin === undefined ? {} : CORS_HEADERS;
    if (entry.method === "OPTIONS") {
      return new Response(null, { status: 200, headers: cors });
    }
    const controlled = controls?.take(presented);
    const rule = controlled?.answer ? undefined : this.#takeRule(entry);
    rule?.before?.(this);
    const head = entry.method === "HEAD";
    const answer =
      controlled?.answer ??
      rule?.answer ??
      this.#route(head ? { ...entry, method: "GET" } : entry, presented, {
        truncate: rule?.truncate,
        head,
        body,
      });
    if (rule?.loseAnswer) throw new LostAnswer();
    const headers = new Headers({
      ...this.#baseHeaders(),
      ...cors,
      ...answer.headers,
    });
    const backoff = controlled?.backoff ?? rule?.backoff;
    if (backoff !== undefined) headers.set("Backoff", String(backoff));
    return new Response(
      head || answer.status === 304 ? null : (answer.body ?? null),
      { status: answer.status, headers },
    );
  }

  #fileHost(entry: FakeRequest): Response {
    const rule = this.#takeRule(entry);
    rule?.before?.(this);
    if (rule?.loseAnswer) throw new LostAnswer();
    if (rule?.answer)
      return new Response(rule.answer.body ?? null, {
        status: rule.answer.status,
        headers: rule.answer.headers,
      });
    const bytes = this.#bytesBySignedPath.get(entry.path);
    if (bytes === undefined || (entry.method !== "GET" && entry.method !== "HEAD"))
      return new Response(null, { status: 404 });
    return new Response(entry.method === "HEAD" ? null : bytes.slice(), {
      status: 200,
      headers: {
        "Content-Type": "application/pdf",
        "Content-Length": String(bytes.byteLength),
      },
    });
  }

  #baseHeaders(): Record<string, string> {
    return {
      "Zotero-API-Version": "3",
      "Zotero-Schema-Version": String(this.schemaVersion),
    };
  }

  #route(
    entry: FakeRequest,
    presented: string | null,
    {
      truncate,
      head,
      body,
    }: { truncate: number | undefined; head: boolean; body: string },
  ): FakeAnswer {
    if (entry.path === "/itemTypes" && presented === null) {
      return json(200, []);
    }
    if (entry.headers["zotero-api-version"] !== "3") {
      return text(400, "The fake Zotero API speaks version 3 only");
    }
    const grant = presented === null ? undefined : this.keys.get(presented);
    if (presented !== null && grant === undefined) {
      return text(403, "Invalid key");
    }
    if (entry.method !== "GET") return this.#write(entry, grant, body);
    if (entry.path === "/keys/current") {
      if (grant === undefined) return text(403, "Forbidden");
      return json(200, {
        key: presented,
        userID: grant.userID,
        username: grant.username,
        displayName: "",
        access: grant.access,
      });
    }
    const userGroups = USER_GROUPS_RE.exec(entry.path);
    if (userGroups) {
      const owner = this.#account(Number(userGroups.groups.userID));
      if (!owner) return text(404, "Not found");
      const invalid = parameterRefusal(entry.query, "groups");
      if (invalid) return invalid;
      const refusal = startOffsetRefusal(entry, head);
      if (refusal) return refusal;
      if (Number(entry.query.start) > MAX_GROUP_LIST_START) {
        return text(503, "Service unavailable");
      }
      const groups = [...owner.groups.values()].filter((group) =>
        canViewGroup(grant, group, owner.userID),
      );
      const { start, limit } = pageBounds(entry.query);
      const page = groups.slice(start, limit !== 0 ? start + limit : undefined);
      return json(
        200,
        entry.query.format === "versions"
          ? Object.fromEntries(page.map((group) => [group.ref.id, group.group?.version ?? 0]))
          : page.map((group) => group.group),
        {
          "Total-Results": String(groups.length),
          Link: this.#link(entry, { start, limit, total: groups.length }),
        },
      );
    }
    const groupOnly = GROUP_RE.exec(entry.path);
    if (groupOnly) {
      const holder = this.#groupHolder(Number(groupOnly.groups.groupID));
      const group = holder?.library;
      if (!holder || !group?.group) return text(404, "Not found");
      const invalid = parameterRefusal(entry.query, "groups");
      if (invalid) return invalid;
      if (!canRead(grant, group, holder.account.userID)) return text(404, "Not found");
      return json(200, group.group, {
        "Last-Modified-Version": String(group.group.version),
      });
    }
    const scoped = SCOPED_RE.exec(entry.path);
    if (!scoped) return text(404, "Not found");
    const ref: FakeLibraryRef = {
      type: scoped.groups.kind === "users" ? "user" : "group",
      id: Number(scoped.groups.id),
    };
    const library =
      ref.type === "user"
        ? ref.id === this.userID
          ? this.user
          : undefined
        : this.#groupHolder(ref.id)?.library;
    if (!library && !(ref.type === "user" && this.#account(ref.id))) {
      return text(404, "Not found");
    }
    const memberUserID =
      ref.type === "group" ? (this.#groupHolder(ref.id)?.account.userID ?? this.userID) : this.userID;
    const readable = library !== undefined && canRead(grant, library, memberUserID);
    const target = scoped.groups.target;
    const fileView = FILE_VIEW_URL_RE.exec(target);
    if (fileView) {
      if (!library || !readable) return text(presented === null ? 404 : 403, "Forbidden");
      return this.#fileViewUrl(library, fileView.groups.key, canReadFiles(grant, library, memberUserID));
    }
    if (
      library &&
      readable &&
      ["items", "items/top", "items/trash", "collections", "searches", "settings"].includes(target) &&
      entry.ifModifiedSinceVersion !== null &&
      library.version <= entry.ifModifiedSinceVersion
    ) {
      return { status: 304 };
    }
    const invalid = parameterRefusal(
      entry.query,
      target.startsWith("items") ? "items" : "other",
    );
    if (invalid) return invalid;
    const refusal = startOffsetRefusal(entry, head);
    if (refusal) return refusal;
    if (!library || !readable) return text(403, "Forbidden");
    return this.#libraryRoute(library, {
      target,
      entry,
      truncate,
      notes: canReadNotes(grant, library, memberUserID),
      files: canReadFiles(grant, library, memberUserID),
    });
  }

  #write(
    entry: FakeRequest,
    grant: FakeKeyGrant | undefined,
    body: string,
  ): FakeAnswer {
    if (!grant) return text(403, "An API key is required for write requests.");
    const target = WRITE_RE.exec(entry.path);
    const key = target?.groups.key;
    const method =
      target?.groups.objects === "settings"
        ? "PUT"
        : key === undefined
          ? "POST"
          : "DELETE";
    if (!target || entry.method !== method || (method === "PUT" && !key))
      return text(405, "The fake Zotero API has no such write");
    const type = target.groups.kind === "users" ? "user" : "group";
    const id = Number(target.groups.id);
    const holder =
      type === "group"
        ? this.#groupHolder(id)
        : { account: this, library: id === this.userID ? this.user : null };
    if (!holder) return text(404, "Not found");
    const { library, account } = holder;
    if (!library || !canWrite(grant, library, account.userID))
      return text(403, "Write access denied");
    const before = library.version;
    try {
      if (key !== undefined) {
        if (method === "PUT") writeSetting(library, key, body);
        else {
          checkDelete(
            library,
            key,
            entry.headers["if-unmodified-since-version"],
          );
          library.deleteItem(key);
        }
        return {
          status: 204,
          headers: { "Last-Modified-Version": String(library.version) },
        };
      }
      const report = this.#writeItems(library, parseItems(body), {
        user: { id: grant.userID, username: grant.username, name: "" },
        canEdit: hasEditRole(grant.userID, library),
        seesNotes: canReadNotes(grant, library, account.userID),
      });
      return json(200, report, {
        "Last-Modified-Version": String(library.version),
      });
    } catch (error) {
      if (isWriteRefusal(error)) return text(error.code, error.message);
      throw error;
    } finally {
      if (library.version > before) {
        const frame = JSON.stringify({
          event: "topicUpdated",
          topic: `/${target.groups.kind}/${id}`,
          version: library.version,
        });
        for (const receive of this.#writeFrameReceivers) receive(frame);
      }
    }
  }

  #writeItems(
    library: FakeLibrary,
    items: readonly unknown[],
    writer: FakeWriter,
  ) {
    const successful: Record<string, unknown> = {};
    const success: Record<string, string> = {};
    const unchanged: Record<string, string> = {};
    const failed: Record<string, unknown> = {};
    for (const [index, input] of items.entries()) {
      try {
        const { key, changed } = writeItem(library, input, writer);
        if (!changed) {
          unchanged[index] = key;
          continue;
        }
        success[index] = key;
        successful[index] = this.#object(library, {
          objectType: "item",
          key,
          stored: library.items.get(key)!,
          notes: writer.seesNotes,
          files: false,
        });
      } catch (error) {
        if (!isWriteRefusal(error)) throw error;
        const { code, message, data } = error;
        failed[index] = { code, message, ...(data && { data }) };
      }
    }
    return { successful, success, unchanged, failed };
  }

  #libraryRoute(
    library: FakeLibrary,
    {
      target,
      entry,
      truncate,
      notes,
      files,
    }: {
      target: string;
      entry: FakeRequest;
      truncate: number | undefined;
      notes: boolean;
      files: boolean;
    },
  ): FakeAnswer {
    const versionHeader = { "Last-Modified-Version": String(library.version) };
    const since = Number(entry.query.since ?? 0);
    const name = SETTING_RE.exec(target)?.groups.name;
    if (name !== undefined) {
      const setting = library.settings.get(name);
      return setting
        ? json(200, setting, {
            "Last-Modified-Version": String(setting.version),
          })
        : text(404, "Setting not found");
    }
    switch (target) {
      case "settings":
        return json(
          200,
          Object.fromEntries(
            [...library.settings].filter(([, setting]) => setting.version > since),
          ),
          versionHeader,
        );
      case "deleted": {
        if (queryValue(entry.query, "since") === undefined) {
          return text(400, "'since' parameter must be provided");
        }
        const keys = (objectType: Deletion["objectType"]) => [
          ...new Set(
            library.deletions
              .filter(
                (deletion) =>
                  deletion.objectType === objectType && deletion.version > since,
              )
              .map((deletion) => deletion.key),
          ),
        ];
        return json(
          200,
          {
            collections: keys("collection"),
            searches: keys("search"),
            items: keys("item"),
            tags: [],
            settings: keys("setting"),
          },
          versionHeader,
        );
      }
      case "searches":
        return json(200, entry.query.format === "versions" ? {} : [], {
          ...versionHeader,
          "Total-Results": "0",
          Link: this.#link(entry, { ...pageBounds(entry.query), total: 0 }),
        });
      case "collections":
        return this.#list(library, { objectType: "collection", entry, truncate, target, notes, files });
      case "items":
      case "items/top":
      case "items/trash":
        return this.#list(library, { objectType: "item", entry, truncate, target, notes, files });
      default:
        return text(404, "Not found");
    }
  }

  #list(
    library: FakeLibrary,
    {
      objectType,
      entry,
      truncate,
      target,
      notes,
      files,
    }: {
      objectType: "collection" | "item";
      entry: FakeRequest;
      truncate: number | undefined;
      target: string;
      notes: boolean;
      files: boolean;
    },
  ): FakeAnswer {
    const { query } = entry;
    const since = Number(query.since ?? 0);
    const keyParam = queryValue(query, `${objectType}Key`);
    const keyList = keyParam?.split(",").filter(Boolean);
    const keys = (keyList?.length ?? 0) > 0 ? keyList : undefined;
    const source: ReadonlyMap<string, StoredObject<WebApiItemData | WebApiCollectionData>> =
      objectType === "item" ? library.items : library.collections;
    const candidates = keys
      ? [...new Set(keys)].flatMap((key) => {
          const stored = source.get(key);
          return stored ? [[key, stored] as const] : [];
        })
      : [...source.entries()];
    const includeTrashed = !!query.includeTrashed && query.includeTrashed !== "0";
    const typeFilter = itemTypeFilter(queryValue(query, "itemType"));
    const resolvesParents = target === "items/top" && keys !== undefined;
    let matched = candidates.filter(([, stored]) => {
      if (!resolvesParents && stored.version <= since) return false;
      if (objectType === "item") {
        const data = stored.data as WebApiItemData;
        if (!notes && data.itemType === "note") return false;
        if (typeFilter && !typeFilter(data.itemType)) return false;
        const trashed = data.deleted === true || data.deleted === 1;
        if (target === "items/trash") return trashed;
        if (trashed && !includeTrashed) return false;
        if (target === "items/top" && !keys && typeof data.parentItem === "string" && data.parentItem !== "") return false;
      }
      return true;
    });
    if (target === "items/top" && keys) {
      matched = [...new Map(matched.flatMap(([key]) => {
        let item = library.items.get(key);
        while (typeof item?.data.parentItem === "string" && item.data.parentItem !== "") item = library.items.get(item.data.parentItem);
        return item && item.version > since && (includeTrashed || (item.data.deleted !== true && item.data.deleted !== 1))
          ? [[item.data.key, item] as const]
          : [];
      }))];
    }
    matched.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    const versionHeader = { "Last-Modified-Version": String(library.version) };
    const total = matched.length;
    const { start, limit } = pageBounds(query, keyParam !== undefined);
    const pageSize = limit !== 0 ? limit : total;
    matched = matched.slice(start, start + Math.min(pageSize, truncate ?? pageSize));
    const headers: Record<string, string> = {
      ...versionHeader,
      "Total-Results": String(total),
      Link: this.#link(entry, { start, limit, total }),
    };
    if (query.format === "versions") {
      return json(
        200,
        Object.fromEntries(matched.map(([key, stored]) => [key, stored.version])),
        headers,
      );
    }
    entry.objects = matched.length;
    return json(
      200,
      matched.map(([key, stored]) =>
        this.#object(library, { objectType, key, stored, notes, files }),
      ),
      headers,
    );
  }

  #fileViewUrl(library: FakeLibrary, key: string, files: boolean): FakeAnswer {
    const stored = library.items.get(key);
    if (!stored) return text(404, "Not found");
    if (!files) return text(403, "Forbidden");
    const data = stored.data;
    if (data.itemType !== "attachment") return text(400, "Item is not an attachment");
    const file = stored.file;
    if (!file || !STORED_FILE_LINK_MODES.has(data.linkMode ?? "")) {
      return text(404, "Not found");
    }
    this.#signedCount += 1;
    const path = `/signed-${this.#signedCount}/${encodeURIComponent(data.filename ?? key)}`;
    this.#bytesBySignedPath.set(path, file.bytes ?? new Uint8Array("size" in file ? file.size : 0));
    return {
      status: 200,
      headers: { "Content-Type": "application/json" },
      body: `${FAKE_FILE_HOST}${path}\n`,
    };
  }

  #link(
    entry: FakeRequest,
    { start, limit, total }: { start: number; limit: number; total: number },
  ): string {
    const page = (offset: number) => {
      const params = new URLSearchParams(entry.query);
      if (offset === 0) params.delete("start");
      else params.set("start", String(offset));
      const search = params.toString();
      return `${this.baseUrl}${entry.path}${search ? `?${search}` : ""}`;
    };
    const rels: string[] = [];
    if (start > 0) {
      rels.push(`<${page(0)}>; rel="first"`);
      rels.push(`<${page(Math.max(start - limit, 0))}>; rel="prev"`);
    }
    if (limit > 0) {
      if (start + limit < total) rels.push(`<${page(start + limit)}>; rel="next"`);
      const last = Math.max(0, start >= total ? total - limit : Math.floor((total - 1) / limit) * limit);
      if (last !== start) rels.push(`<${page(last)}>; rel="last"`);
    }
    rels.push(`<${this.baseUrl.replace("api.", "www.")}${entry.path}>; rel="alternate"`);
    return rels.join(", ");
  }

  #object(
    library: FakeLibrary,
    {
      objectType,
      key,
      stored,
      notes,
      files,
    }: {
      objectType: "collection" | "item";
      key: string;
      stored: StoredObject<WebApiItemData | WebApiCollectionData>;
      notes: boolean;
      files: boolean;
    },
  ): WebApiItem | WebApiCollection {
    const prefix =
      library.ref.type === "user"
        ? `users/${library.ref.id}`
        : `groups/${library.ref.id}`;
    const plural = objectType === "item" ? "items" : "collections";
    const self = `${this.baseUrl}/${prefix}/${plural}/${key}`;
    const data = stored.data as WebApiItemData;
    const enclosure =
      files &&
      stored.file !== undefined &&
      data.itemType === "attachment" &&
      STORED_FILE_LINK_MODES.has(data.linkMode ?? "")
        ? {
            ...(data.contentType ? { type: data.contentType } : {}),
            href: `${self}/file/view`,
            ...("size" in stored.file
              ? {
                  ...(data.filename ? { title: data.filename } : {}),
                  length: stored.file.size,
                }
              : {}),
          }
        : undefined;
    return {
      key,
      version: stored.version,
      library: library.libraryJSON(this.baseUrl),
      links: {
        self: { href: self, type: "application/json" },
        ...(enclosure && { enclosure }),
      },
      meta:
        objectType === "item" && !CHILD_TYPES.has(data.itemType)
          ? { ...stored.meta, numChildren: library.childCount(key, { notes }) }
          : stored.meta,
      data: stored.data,
    } as WebApiItem | WebApiCollection;
  }
}

function pageBounds(query: FakeRequest["query"], keyed = false) {
  const versions = query.format === "versions";
  const requested = Math.trunc(Number(query.limit));
  const limit = keyed
    ? MAX_LIMIT
    : requested > 0
      ? versions ? requested : Math.min(requested, MAX_LIMIT)
      : versions ? 0 : DEFAULT_LIMIT;
  const parsedStart = Math.trunc(Number(query.start));
  const start =
    limit !== 0 && !Number.isNaN(parsedStart) ? Math.max(0, parsedStart) : 0;
  return { start, limit };
}

function canViewGroup(
  grant: FakeKeyGrant | undefined,
  library: FakeLibrary,
  memberUserID: number,
): boolean {
  return library.group?.data.type !== "Private" || canRead(grant, library, memberUserID);
}

function canRead(
  grant: FakeKeyGrant | undefined,
  library: FakeLibrary,
  memberUserID: number,
): boolean {
  const { ref, group } = library;
  if (ref.type === "user") return grant?.userID === ref.id && !!grant.access.user?.library;
  if (group?.data.type !== "Private" && group?.data.libraryReading === "all") return true;
  const groups = grant?.access.groups ?? {};
  const member = grant?.userID === memberUserID;
  return !!((member && groups.all?.library) || groups[String(ref.id)]?.library);
}

function canReadFiles(
  grant: FakeKeyGrant | undefined,
  library: FakeLibrary,
  memberUserID: number,
): boolean {
  const { ref } = library;
  if (ref.type === "user") return canRead(grant, library, memberUserID);
  const groups = grant?.access.groups ?? {};
  const member = grant?.userID === memberUserID;
  return !!((member && groups.all?.library) || groups[String(ref.id)]?.library);
}

function canReadNotes(
  grant: FakeKeyGrant | undefined,
  library: FakeLibrary,
  memberUserID: number,
): boolean {
  if (!canRead(grant, library, memberUserID)) return false;
  return library.ref.type === "group" || !!grant?.access.user?.notes;
}

function hasEditRole(userID: number, { group }: FakeLibrary): boolean {
  if (!group) return true;
  const { owner, admins, libraryEditing } = group.data;
  return (
    owner === userID ||
    (Array.isArray(admins) && admins.includes(userID)) ||
    libraryEditing === "members"
  );
}

function canWrite(
  grant: FakeKeyGrant,
  library: FakeLibrary,
  memberUserID: number,
): boolean {
  if (!canRead(grant, library, memberUserID)) return false;
  const { user, groups } = grant.access;
  if (library.ref.type === "user") return !!user?.write;
  if (groups?.[String(library.ref.id)]?.write) return true;
  return !!groups?.all?.write && hasEditRole(grant.userID, library);
}

function itemTypeFilter(value: string | undefined): ((itemType: string) => boolean) | undefined {
  const trimmed = value?.trim();
  if (!trimmed) return undefined;
  const negation = trimmed.startsWith("-");
  const types = new Set((negation ? trimmed.slice(1) : trimmed).split(/\s+\|\|\s+/));
  return (itemType) =>
    negation ? !types.has(itemType) && itemType !== "annotation" : types.has(itemType);
}

function queryValue(query: FakeRequest["query"], name: string): string | undefined {
  const value = query[name];
  return value === "" ? undefined : value;
}

function parameterRefusal(
  query: FakeRequest["query"],
  action: "groups" | "items" | "other",
): FakeAnswer | undefined {
  const formats = action === "groups" ? GROUP_FORMATS : action === "items" ? ITEM_FORMATS : undefined;
  const format = queryValue(query, "format");
  if (formats && format !== undefined && !formats.includes(format)) {
    return text(400, `Invalid 'format' value '${format}'`);
  }
  const since = queryValue(query, "since");
  if (since !== undefined && !PHP_NUMERIC_RE.test(since)) {
    return text(400, "Invalid since parameter");
  }
  return undefined;
}

function startOffsetRefusal(entry: FakeRequest, head: boolean): FakeAnswer | undefined {
  if (head || !(Number(entry.query.start) > MAX_START)) return undefined;
  if (entry.headers.origin === "https://www.zotero.org") return undefined;
  return text(400, `The start offset exceeds ${MAX_START}`);
}

function text(status: number, body: string): FakeAnswer {
  return { status, headers: { "Content-Type": "text/plain" }, body };
}

function json(
  status: number,
  body: unknown,
  headers: Readonly<Record<string, string>> = {},
): FakeAnswer {
  return {
    status,
    headers: { "Content-Type": "application/json", ...headers },
    body: JSON.stringify(body),
  };
}
