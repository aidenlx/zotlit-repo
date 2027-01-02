import type { ServerCopy } from "#core/unsent-annotation/model.ts";
import { Clock, Effect, PubSub, Stream } from "effect";
import { TestClock } from "effect/testing";

import {
  fakeZotero,
  inMemoryCredentials,
  keyRejected,
  libraryReadOnly,
  noEndpoint,
  notFound,
  PORT,
  rootOk,
  SERVER_ID,
  staleVersion,
  unreachable,
  writeAccepted,
} from "@zotlit/plugin-services/obsidian/zotero-local-api/__fixtures__/zotero-local-api.ts";
import { newItemKey } from "@zotlit/plugin-services/core/zotero-writes/item-key.ts";
import type { ItemData, Setting } from "@zotlit/zotero-api";
import { normalizeText } from "@zotlit/zotero-compat";

import type { ContractZotero } from "./contract.ts";
import { PDF } from "./contract.ts";
import { localApiOver } from "./local-api.ts";

import { localZotero } from "#obsidian/annotation-repository/online/local-zotero.ts";
import { itemCopy } from "#obsidian/annotation-repository/online/units.ts";

const ARRIVES_LATE_MS = 400;
const API_KEY = "XmplApiKey0000000000000000000001";

interface Stored {
  version: number;
  data: ItemData;
}

/**
 * The rules that a Zotero 10.0.8 showed. `paired-send-target.e2e.ts` runs the
 * same contract against the real one.
 */
export const memoryZotero = Effect.gen(function* () {
  const clock = yield* Clock.Clock;
  const items = new Map<string, Stored>();
  const deleteLog = new Set<string>();
  const readOnly = new Set<string>();
  const missing = new Set(["groups/999"]);
  const settings = new Map<string, Setting>();
  const app = {
    isOpen: true,
    knowsKey: true,
    hasSettings: true,
    serverID: SERVER_ID,
  };
  let version = 1;
  let loses = false;
  let late: { readonly at: number; arrive(): void } | null = null;
  for (const path of [`users/0/${PDF}`, `groups/7/${PDF}`])
    items.set(path, {
      version,
      data: { key: PDF, version, itemType: "attachment" },
    });

  const pathOf = ({ url }: { readonly url: URL }) => {
    const [, , type, id, , key = ""] = url.pathname.split("/");
    return { library: `${type}/${id}`, path: `${type}/${id}/${key}` };
  };
  const put = (path: string, data: ItemData) => {
    version += 1;
    const item = { version, data: { ...data, version } };
    items.set(path, item);
    return item;
  };
  const erase = (path: string) => {
    version += 1;
    items.delete(path);
    deleteLog.add(path);
  };
  const json = (body: unknown, status = 200) => {
    const headers = new Headers(rootOk().headers);
    headers.set("Content-Type", "application/json");
    headers.set("Last-Modified-Version", String(version));
    return new Response(JSON.stringify(body), { status, headers });
  };
  const objectOf = (library: string, { version: at, data }: Stored) => {
    const [type, id] = library.split("/");
    const name = type === "users" ? "My Library" : "Group";
    return {
      key: data.key,
      version: at,
      library: { type: type === "users" ? "user" : "group", id: Number(id), name },
      meta: { numChildren: childrenOf(library, data.key) },
      data,
    };
  };

  const childrenOf = (library: string, key: string) =>
    [...items].filter(
      ([path, { data }]) =>
        path.startsWith(`${library}/`) &&
        data.parentItem === key &&
        data.deleted !== true,
    ).length;
  type Saved =
    | { readonly saved: Stored }
    | {
        readonly refused: {
          readonly key: string;
          readonly code: number;
          readonly message: string;
        };
      };
  const save = (library: string, sent: ItemData): Saved => {
    const path = `${library}/${sent.key}`;
    const before = items.get(path);
    const refuse = (code: number, message: string) => ({
      refused: { key: sent.key, code, message },
    });
    if (before && before.version !== sent.version)
      return refuse(412, "item version mismatch");
    if (!before && sent.version !== 0) return refuse(404, "item doesn't exist");
    const {
      deleted,
      parentItem: parentKey,
      collections = [],
      lastRead,
      ...next
    } = { ...before?.data, ...sent };
    const parentPath = `${library}/${parentKey}`;
    const isChild = typeof parentKey === "string";
    const parent = isChild ? items.get(parentPath) : undefined;
    if (isChild && !parent)
      return refuse(400, `Parent item 1/${parentKey} not found`);
    const texts = ["annotationText", "annotationComment"] as const;
    for (const name of texts)
      if (next[name] !== undefined) next[name] = normalizeText(next[name]);
    next.tags = (next.tags ?? []).map(({ tag, type }) => ({
      tag: normalizeText(tag),
      ...(type === 1 && { type }),
    }));
    // The paper comes into the collections that its new file leaves.
    const held = parent?.data.collections ?? [];
    const all = new Set([...held, ...(before?.data.collections ?? [])]);
    if (parent && all.size > held.length)
      put(parentPath, { ...parent.data, collections: [...all] });
    return {
      saved: put(path, {
        ...next,
        ...(parent ? { parentItem: parentKey } : { collections }),
        ...((deleted === true || deleted === 1) && { deleted: true }),
        // Zotero drops it for a file of a group, and tells no failure.
        ...(library === "users/0" && lastRead != null && { lastRead }),
      }),
    };
  };
  const post = (library: string, sent: readonly ItemData[]) => {
    const successful: Record<string, unknown> = {};
    const success: Record<string, string> = {};
    const failed: Record<string, unknown> = {};
    for (const [index, item] of sent.entries()) {
      const answer = save(library, item);
      if ("refused" in answer) failed[index] = answer.refused;
      else {
        successful[index] = objectOf(library, answer.saved);
        success[index] = item.key;
      }
    }
    return { successful, success, unchanged: {}, failed };
  };
  const arrived = () => {
    if (!late || late.at > clock.currentTimeMillisUnsafe()) return;
    late.arrive();
    late = null;
  };

  const { http, requests } = fakeZotero({
    root: () =>
      app.isOpen
        ? rootOk({ "Zotero-Server-ID": app.serverID })
        : unreachable(),
    item: (request) => {
      if (!app.isOpen) return unreachable();
      arrived();
      const { library, path } = pathOf(request);
      const item = missing.has(library) ? null : items.get(path);
      return item ? json(objectOf(library, item)) : notFound();
    },
    items: (request) => {
      if (!app.isOpen) return unreachable();
      const { library } = pathOf(request);
      if (missing.has(library)) return notFound();
      const item = items.get(
        `${library}/${request.url.searchParams.get("itemKey")}`,
      );
      return json(item ? [objectOf(library, item)] : []);
    },
    setting: (request) => {
      if (!app.isOpen) return unreachable();
      if (!app.hasSettings) return noEndpoint();
      if (request.method === "POST") {
        if (!app.knowsKey) return keyRejected();
        const sent = JSON.parse(request.body!) as Record<string, Setting>;
        const entries = Object.entries(sent);
        if (entries.length !== 1)
          return new Response("Invalid settings", { status: 400 });
        const [name, setting] = entries[0]!;
        const held = settings.get(name);
        if (!held && setting.version > 0) return notFound();
        if (held && held.version !== setting.version) return staleVersion();
        version += 1;
        settings.set(name, { value: setting.value, version });
        return writeAccepted(version);
      }
      const name = request.url.pathname.split("/").at(-1)!;
      const held = settings.get(name);
      return held ? json(held) : notFound();
    },
    write: (request) => {
      if (!app.isOpen) return unreachable();
      arrived();
      const { library, path } = pathOf(request);
      if (missing.has(library)) return notFound();
      if (!app.knowsKey) return keyRejected();
      if (readOnly.has(library)) return libraryReadOnly();
      const write = () => {
        if (request.method === "POST") {
          const sent = JSON.parse(request.body!) as ItemData[];
          return json(post(library, sent));
        }
        const expected = request.headers.get("if-unmodified-since-version");
        const item = items.get(path);
        if (!item) return notFound();
        if (item.version > Number(expected)) return staleVersion();
        erase(path);
        return writeAccepted(version);
      };
      if (!loses) return write();
      loses = false;
      const at = clock.currentTimeMillisUnsafe() + ARRIVES_LATE_MS;
      late = { at, arrive: () => void write() };
      throw Object.assign(new Error("socket hang up"), { code: "ECONNRESET" });
    },
  });
  const credentials = inMemoryCredentials({ serverID: SERVER_ID, key: API_KEY });
  const api = yield* localApiOver({ http, port: PORT, credentials });
  const wakes = yield* PubSub.unbounded<void>();
  const copyAt = (path: string): ServerCopy | null => {
    arrived();
    const item = items.get(path);
    return item ? itemCopy(item) : null;
  };
  const contract: ContractZotero = {
    target: SERVER_ID,
    sendTarget: yield* localZotero(api, Stream.fromPubSub(wakes)),
    wake: PubSub.publish(wakes, undefined),
    tick: TestClock.adjust("100 millis"),
    item: (key) => Effect.sync(() => copyAt(`users/0/${key}`)),
    // The list of Zotero moves a mark to the trash, and its version stays.
    trash: (key) =>
      Effect.sync(() => {
        const item = items.get(`users/0/${key}`)!;
        item.data = { ...item.data, deleted: true };
      }),
    // So does the tag list.
    renameTag: (from, to) =>
      Effect.sync(() => {
        for (const item of items.values())
          item.data = {
            ...item.data,
            tags: item.data.tags?.map((tag) =>
              tag.tag === from ? { ...tag, tag: to } : tag,
            ),
          };
      }),
    loseNextAnswer: Effect.sync(() => {
      loses = true;
    }),
    staysAfterSync: (key) =>
      Effect.sync(() => !deleteLog.has(`users/0/${key}`)),
    makeCollection: Effect.sync(() => newItemKey()),
    makeItem: (data) =>
      Effect.sync(() => {
        const key = newItemKey();
        put(`users/0/${key}`, { ...data, key, version: 0 });
        return key;
      }),
    addTag: (key, tag) =>
      Effect.sync(() => {
        const { data } = items.get(`users/0/${key}`)!;
        put(`users/0/${key}`, { ...data, tags: [{ tag }] });
      }),
    addToCollection: (key, collection) =>
      Effect.sync(() => {
        const { data } = items.get(`users/0/${key}`)!;
        const collections = [
          ...new Set([...(data.collections ?? []), collection]),
        ];
        put(`users/0/${key}`, { ...data, collections });
      }),
    makeGroupFile: Effect.sync(() => {
      const key = newItemKey();
      put(`groups/7/${key}`, { key, version: 0, itemType: "attachment" });
      return `${key}g7`;
    }),
    lastRead: (attachmentKey) =>
      Effect.sync(() => {
        const [key, groupID] = attachmentKey.split("g");
        const held =
          groupID === undefined
            ? items.get(`users/0/${key}`)?.data.lastRead
            : settings.get(`lastRead_g${groupID}_${key}`)?.value;
        return (held as number | undefined) ?? null;
      }),
    hasSettings: true,
    hasWrites: true,
  };
  return { ...contract, api, app, readOnly, missing, requests };
});
