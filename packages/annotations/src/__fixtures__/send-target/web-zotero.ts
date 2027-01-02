import { Effect, PubSub, Stream } from "effect";
import { TestClock } from "effect/testing";

import { newItemKey } from "@zotlit/plugin-services/core/zotero-writes/item-key.ts";

import type { ContractZotero } from "./contract.ts";

import { GROUP_ID } from "#__fixtures__/annotation-repository.ts";
import { onlineRepository, USER_ID, WRITE_ALL } from "#__fixtures__/online-annotations.ts";
import { itemCopy } from "#obsidian/annotation-repository/online/units.ts";
import { zoteroOrg } from "#obsidian/annotation-repository/online/zotero-org.ts";

export const webZotero = Effect.gen(function* () {
  const { zotero, onlineLibrary } = yield* onlineRepository({
    key: {
      ...WRITE_ALL,
      user: { library: true, write: true, notes: true },
    },
  });
  const { api, library } = zotero;
  const wakes = yield* PubSub.unbounded<void>();
  const put = (key: string, data: object) =>
    library.putItem({ ...library.items.get(key)!.data, ...data, key });
  const contract: ContractZotero = {
    target: USER_ID,
    sendTarget: zoteroOrg(onlineLibrary, Stream.fromPubSub(wakes)),
    http: zotero.layer,
    wake: PubSub.publish(wakes, undefined),
    tick: TestClock.adjust("100 millis"),
    item: (key) =>
      Effect.sync(() => {
        const item = library.items.get(key);
        return item ? itemCopy(item) : null;
      }),
    trash: (key) => Effect.sync(() => put(key, { deleted: 1 })),
    renameTag: (from, to) =>
      Effect.sync(() => {
        for (const [key, { data }] of library.items)
          if (data.tags?.some(({ tag }) => tag === from))
            put(key, {
              tags: data.tags.map((tag) =>
                tag.tag === from ? { ...tag, tag: to } : tag,
              ),
            });
      }),
    loseNextAnswer: Effect.sync(() => {
      api.inject({ match: ({ method }) => method !== "GET", loseAnswer: true });
    }),
    // A create under the key of a deleted item takes the key from the delete log.
    staysAfterSync: (key) => Effect.sync(() => library.items.has(key)),
    makeCollection: Effect.sync(() => {
      const key = newItemKey();
      library.putCollection({ key, name: key, parentCollection: false });
      return key;
    }),
    makeItem: (data) =>
      Effect.sync(() => {
        const key = newItemKey();
        library.putItem({ ...data, key });
        return key;
      }),
    addTag: (key, tag) => Effect.sync(() => put(key, { tags: [{ tag }] })),
    addToCollection: (key, collection) =>
      Effect.sync(() => {
        const held = library.items.get(key)!.data.collections ?? [];
        put(key, { collections: [...new Set([...held, collection])] });
      }),
    makeGroupFile: Effect.sync(() => `${newItemKey()}g${GROUP_ID}`),
    lastRead: (attachmentKey) =>
      Effect.sync(() => {
        const [key, groupID] = attachmentKey.split("g");
        const held =
          groupID === undefined
            ? library.items.get(key!)?.data.lastRead
            : library.settings.get(`lastRead_g${groupID}_${key}`)?.value;
        return (held as number | undefined) ?? null;
      }),
    hasSettings: true,
    hasWrites: true,
  };
  return contract;
});
