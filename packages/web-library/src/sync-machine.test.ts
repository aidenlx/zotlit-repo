import { it } from "@effect/vitest";
import { Effect, Exit, Redacted } from "effect";
import { FetchHttpClient } from "effect/http";
import { describe, expect } from "vitest";

import { closeState } from "@zotlit/db/replica";
import { setLibraryLogSink } from "@zotlit/shared/logging";
import { sql } from "@zotlit/sqlite";
import type { ItemData, KeyDescription as WebApiKey } from "@zotlit/zotero-api";

import type { FakeLibrary } from "./__fixtures__/fake-zotero-api.ts";
import type { SyncHarness } from "./__fixtures__/harness.ts";
import {
  applyDownloaded,
  downloadTo,
  isBuilding,
  runClose,
  syncHarness,
} from "./__fixtures__/harness.ts";
import { libraryRows } from "./__fixtures__/replica-rows.ts";
import type { Random } from "./__fixtures__/workload-library.ts";
import { seededRandom } from "./__fixtures__/workload-library.ts";

type WebApiLinkMode = NonNullable<ItemData["linkMode"]>;

const SEEDS = Number(process.env["ZOTLIT_SYNC_SEEDS"] ?? 200);
const FIRST_SEED = Number(process.env["ZOTLIT_SYNC_SEED"] ?? 1);
const STEPS = 14;
const KEY_CHARACTERS = "23456789ABCDEFGHIJKLMNPQRSTUVWXYZ";
const REFUSED_TYPE = "spaceship";

const keyOf = (random: Random) =>
  Array.from(
    { length: 8 },
    () => KEY_CHARACTERS[random.int(KEY_CHARACTERS.length)],
  ).join("");
const pickOf = <T>(random: Random, values: readonly T[]): T | undefined =>
  values.length > 0 ? random.pick(values) : undefined;
const UNKNOWN_LINK_MODE = "imported_hologram" as WebApiLinkMode;

interface World {
  readonly harness: SyncHarness;
  readonly random: Random;
  readonly log: string[];
  groups: boolean;
  notes: boolean;
  locale: string;
  readonly waveSize: number;
}

const GROUP_ID = 4815;

const access = ({ groups, notes }: World): WebApiKey["access"] => ({
  user: { library: true, notes, files: true, write: false },
  groups: groups ? { all: { library: true, write: false } } : {},
});

function librariesOf(world: World): FakeLibrary[] {
  const group = world.harness.api.groups.get(GROUP_ID);
  return [world.harness.api.user, ...(world.groups && group ? [group] : [])];
}

const tops = (library: FakeLibrary) =>
  [...library.items].filter(
    ([, item]) =>
      item.data.parentItem === undefined &&
      !["note", "attachment", "annotation"].includes(item.data.itemType),
  );
const children = (library: FakeLibrary, types: readonly string[]) =>
  [...library.items].filter(([, item]) => {
    const parent = item.data.parentItem;
    return (
      typeof parent === "string" &&
      types.includes(item.data.itemType) &&
      item.data.linkMode !== "embedded_image" &&
      library.items.get(parent)?.data.itemType !== "note"
    );
  });

const SERVER_EVENTS: Record<
  string,
  (world: World, library: FakeLibrary) => string | null
> = {
  "create an item": ({ random }, library) => {
    const key = keyOf(random);
    library.putItem({ key, itemType: "book", title: `Book ${key}` });
    return key;
  },
  "create an item of an unknown type": ({ random }, library) => {
    const key = keyOf(random);
    library.putItem({ key, itemType: REFUSED_TYPE, title: `Odd ${key}` });
    return key;
  },
  "create a child note": ({ random }, library) => {
    const parent = pickOf(random, tops(library))?.[0];
    if (!parent) return null;
    const key = keyOf(random);
    library.putItem({
      key,
      itemType: "note",
      note: `<p>${key}</p>`,
      parentItem: parent,
    });
    return key;
  },
  "create a child attachment": ({ random }, library) => {
    const parent = pickOf(random, tops(library))?.[0];
    if (!parent) return null;
    const key = keyOf(random);
    library.putItem({
      key,
      itemType: "attachment",
      linkMode: "imported_url",
      title: key,
      url: `https://example.org/${key}.pdf`,
      contentType: "application/pdf",
      filename: `${key}.pdf`,
      parentItem: parent,
    });
    return key;
  },
  "create an annotation": ({ random }, library) => {
    const parent = pickOf(random, children(library, ["attachment"]))?.[0];
    if (!parent) return null;
    const key = keyOf(random);
    library.putItem({
      key,
      itemType: "annotation",
      parentItem: parent,
      annotationType: "highlight",
      annotationText: key,
      annotationComment: "",
      annotationColor: "#ffd400",
      annotationPageLabel: "1",
      annotationSortIndex: "00000|000000|00000",
      annotationPosition: JSON.stringify({
        pageIndex: 0,
        rects: [[1, 2, 3, 4]],
      }),
    });
    return key;
  },
  "edit an item": ({ random }, library) => {
    const [key, item] = pickOf(random, [...library.items]) ?? [];
    if (!key || !item) return null;
    library.updateItem(
      key,
      item.data.itemType === "note"
        ? { note: `<p>edited ${keyOf(random)}</p>` }
        : { title: `Edited ${keyOf(random)}` },
    );
    return key;
  },
  "move a child to another parent": ({ random }, library) => {
    const child = pickOf(
      random,
      children(library, ["note", "attachment"]),
    )?.[0];
    const parent = pickOf(random, tops(library))?.[0];
    if (!child || !parent) return null;
    library.updateItem(child, { parentItem: parent });
    return `${child} under ${parent}`;
  },
  "move a child under a new item of an unknown type": ({ random }, library) => {
    const child = pickOf(
      random,
      children(library, ["note", "attachment"]),
    )?.[0];
    if (!child) return null;
    const parent = keyOf(random);
    library.putItem({ key: parent, itemType: REFUSED_TYPE, title: parent });
    library.updateItem(child, { parentItem: parent });
    return `${child} under ${parent}`;
  },
  "give an item an unknown type": ({ random }, library) => {
    const key = pickOf(random, tops(library))?.[0];
    if (!key) return null;
    library.updateItem(key, { itemType: REFUSED_TYPE });
    return key;
  },
  "give an item of an unknown type a known type": ({ random }, library) => {
    const key = pickOf(
      random,
      [...library.items].filter(
        ([, item]) => item.data.itemType === REFUSED_TYPE,
      ),
    )?.[0];
    if (!key) return null;
    library.updateItem(key, { itemType: "book" });
    return key;
  },
  "file an item in a collection": ({ random }, library) => {
    const [key, item] = pickOf(random, tops(library)) ?? [];
    const collection = pickOf(random, [...library.collections.keys()]);
    if (!key || !item || !collection) return null;
    library.updateItem(key, {
      collections: [...new Set([...(item.data.collections ?? []), collection])],
    });
    return `${key} in ${collection}`;
  },
  "take an item out of a collection": ({ random }, library) => {
    const [key, item] =
      pickOf(
        random,
        [...library.items].filter(
          ([, item]) => (item.data.collections ?? []).length > 0,
        ),
      ) ?? [];
    if (!key || !item) return null;
    library.updateItem(key, {
      collections: (item.data.collections ?? []).slice(1),
    });
    return key;
  },
  "tag an item": ({ random }, library) => {
    const [key, item] = pickOf(random, [...library.items]) ?? [];
    if (!key || !item) return null;
    const tag = `tag-${random.int(5)}`;
    library.updateItem(key, {
      tags: [
        ...(item.data.tags ?? []).filter((old) => old.tag !== tag),
        { tag },
      ],
    });
    return `${key} with ${tag}`;
  },
  "untag an item": ({ random }, library) => {
    const [key, item] =
      pickOf(
        random,
        [...library.items].filter(
          ([, item]) => (item.data.tags ?? []).length > 0,
        ),
      ) ?? [];
    if (!key || !item) return null;
    library.updateItem(key, { tags: (item.data.tags ?? []).slice(1) });
    return key;
  },
  "give an attachment an unknown link mode": ({ random }, library) => {
    const key = pickOf(
      random,
      children(library, ["attachment"]).filter(
        ([, item]) => item.data.linkMode === "imported_url",
      ),
    )?.[0];
    if (!key) return null;
    library.updateItem(key, { linkMode: UNKNOWN_LINK_MODE });
    return key;
  },
  "give an attachment of an unknown link mode a known one": (
    { random },
    library,
  ) => {
    const key = pickOf(
      random,
      [...library.items].filter(
        ([, item]) => item.data.linkMode === UNKNOWN_LINK_MODE,
      ),
    )?.[0];
    if (!key) return null;
    library.updateItem(key, { linkMode: "imported_url" });
    return key;
  },
  "delete an item": ({ random }, library) => {
    const key = pickOf(random, [...library.items])?.[0];
    if (!key) return null;
    library.deleteItem(key);
    return key;
  },
  "move an item to the trash or back": ({ random }, library) => {
    const [key, item] = pickOf(random, [...library.items]) ?? [];
    if (!key || !item) return null;
    if (item.data.deleted === true || item.data.deleted === 1)
      library.restoreItem(key);
    else library.trashItem(key);
    return key;
  },
  "create a collection": ({ random }, library) => {
    const key = keyOf(random);
    const parent = random.chance(0.5)
      ? pickOf(random, [...library.collections.keys()])
      : undefined;
    library.putCollection({
      key,
      name: key,
      parentCollection: parent ?? false,
      relations: {},
    });
    return key;
  },
  "give a collection the key of an item": ({ random }, library) => {
    const key = pickOf(random, [...library.items.keys()]);
    if (!key || library.collections.has(key)) return null;
    library.putCollection({
      key,
      name: `Same key ${key}`,
      parentCollection: false,
      relations: {},
    });
    return key;
  },
  "move a collection": ({ random }, library) => {
    const [key, collection] = pickOf(random, [...library.collections]) ?? [];
    if (!key || !collection) return null;
    const parent = pickOf(random, [...library.collections.keys()]);
    library.putCollection({
      ...collection.data,
      parentCollection: parent ?? false,
    });
    return `${key} under ${parent}`;
  },
  "swap a collection with its parent, with other collection edits between": (
    { random },
    library,
  ) => {
    const [key, collection] =
      pickOf(
        random,
        [...library.collections].filter(
          ([, collection]) =>
            typeof collection.data.parentCollection === "string" &&
            library.collections.has(collection.data.parentCollection),
        ),
      ) ?? [];
    if (!key || !collection) return null;
    const parent = library.collections.get(
      collection.data.parentCollection as string,
    )!;
    library.putCollection({ ...parent.data, parentCollection: key });
    for (const [other, edited] of library.collections)
      if (other !== key && other !== parent.data.key)
        library.putCollection({ ...edited.data, name: keyOf(random) });
    library.putCollection({
      ...collection.data,
      parentCollection: parent.data.parentCollection,
    });
    return `${parent.data.key} under ${key}`;
  },
  "move a collection to the trash or back": ({ random }, library) => {
    const [key, collection] = pickOf(random, [...library.collections]) ?? [];
    if (!key || !collection) return null;
    library.putCollection({
      ...collection.data,
      deleted:
        collection.data.deleted !== true && collection.data.deleted !== 1,
    });
    return key;
  },
  "delete a collection": ({ random }, library) => {
    const key = pickOf(random, [...library.collections.keys()]);
    if (!key) return null;
    library.deleteCollection(key);
    return key;
  },
  "expire the deletion log": ({ harness }, library) => {
    const path =
      library.ref.type === "user"
        ? `/users/${library.ref.id}/deleted`
        : `/groups/${library.ref.id}/deleted`;
    harness.api.inject({
      match: (request) => request.path === path,
      answer: { status: 409 },
    });
    return path;
  },
};

const KEY_EVENTS: Record<string, (world: World) => void> = {
  "the key gains or loses the group": (world) => {
    world.groups = !world.groups;
  },
  "the key gains or loses note access": (world) => {
    world.notes = !world.notes;
  },
};

const stopDownload = (world: World, events: number) => {
  let left = events;
  return Effect.exit(
    downloadTo(world.harness.replica.db, {
      waveSize: world.waveSize,
      apiKey: Redacted.make(world.harness.key),
      baseUrl: world.harness.server.url,
      onProgress: () => {
        if (--left === 0) throw new Error("the app stops");
      },
    }).pipe(Effect.provide(FetchHttpClient.layer)),
  );
};

const sync = (world: World) =>
  Effect.gen(function* () {
    const { harness } = world;
    if (closeState(harness.replica.db) === "started")
      runClose(harness.replica.db, { listed: null });
    yield* harness.download();
    harness.apply();
  });

const CLIENT_EVENTS: Record<
  string,
  (
    world: World,
  ) => Effect.Effect<boolean, Effect.Error<ReturnType<typeof downloadTo>>>
> = {
  sync: (world) => Effect.as(sync(world), true),
  "stop the download": (world) =>
    Effect.gen(function* () {
      if (closeState(world.harness.replica.db) === "started") return false;
      const stopped = yield* stopDownload(world, 1 + world.random.int(12));
      if (Exit.isSuccess(stopped)) world.harness.apply();
      return Exit.isSuccess(stopped);
    }),
  "rebuild in another language": (world) =>
    Effect.gen(function* () {
      const { harness } = world;
      if (
        isBuilding(harness.replica.db) ||
        closeState(harness.replica.db) !== "none"
      )
        return false;
      const locale = world.locale === "en-US" ? "en-GB" : "en-US";
      const beside = harness.openReplica();
      const built = yield* Effect.exit(
        downloadTo(beside.db, {
          waveSize: world.waveSize,
          apiKey: Redacted.make(harness.key),
          baseUrl: harness.server.url,
          writer: { locale },
        }).pipe(Effect.provide(FetchHttpClient.layer)),
      );
      if (Exit.isFailure(built)) {
        beside.close();
        return yield* Effect.failCause(built.cause);
      }
      applyDownloaded(beside.db, { locale });
      harness.replaceReplica(beside);
      world.locale = locale;
      return true;
    }),
  "stop the close": (world) =>
    Effect.gen(function* () {
      const { harness } = world;
      if (
        !isBuilding(harness.replica.db) ||
        closeState(harness.replica.db) === "started"
      )
        return false;
      const report = yield* harness.download();
      return (
        runClose(harness.replica.db, {
          built: report.built,
          listed: report.listed,
          commits: 1 + world.random.int(3),
        }) !== null
      );
    }),
};

interface StoredItem {
  readonly key: string;
  readonly version: number;
  readonly type: string;
  readonly parent: string | null;
  readonly trashed: number;
  readonly collections: string;
  readonly tags: string;
}

interface StoredCollection {
  readonly key: string;
  readonly version: number;
  readonly parent: string | null;
  readonly trashed: number;
  readonly members: string;
}

const unreadable = (data: { itemType: string; linkMode?: string }) =>
  data.itemType === REFUSED_TYPE || data.linkMode === UNKNOWN_LINK_MODE;

const keysOf = (joined: string | null) =>
  joined ? joined.split(",").toSorted() : [];

function clearedByCycle(library: FakeLibrary, key: string): boolean {
  const chain = [key];
  for (;;) {
    const parent = library.collections.get(chain.at(-1)!)?.data
      .parentCollection;
    if (typeof parent !== "string" || !library.collections.has(parent))
      return false;
    if (parent === key) break;
    if (chain.includes(parent)) return false;
    chain.push(parent);
  }
  const newest = chain
    .map(
      (member) => [member, library.collections.get(member)!.version] as const,
    )
    .reduce((best, next) =>
      next[1] > best[1] || (next[1] === best[1] && next[0] > best[0])
        ? next
        : best,
    );
  return newest[0] === key;
}

function check(world: World): string[] {
  const { db } = world.harness.replica;
  const problems: string[] = [];
  const visible = librariesOf(world);
  const stored = db.all<{ libraryID: number; groupID: number | null }>(
    sql`select l.libraryID, g.groupID from libraries l left join groups g using (libraryID)`,
  );
  for (const { groupID } of stored)
    if (groupID !== null && !(world.groups && Number(groupID) === GROUP_ID))
      problems.push(`group ${groupID} is readable without access`);
  for (const library of visible) {
    const libraryID =
      library.ref.type === "user"
        ? 1
        : stored.find((row) => Number(row.groupID) === library.ref.id)
            ?.libraryID;
    if (libraryID === undefined) {
      problems.push(`${library.ref.type} ${library.ref.id} is not stored`);
      continue;
    }
    const items = new Map(
      db
        .all<StoredItem>(
          sql`select i.key, i.version, t.typeName as type, p.key as parent,
              exists (select 1 from deletedItems d where d.itemID = i.itemID) as trashed,
              (select group_concat(c.key) from collectionItems m join collections c using (collectionID) where m.itemID = i.itemID) as collections,
              (select group_concat(t.name) from itemTags l join tags t using (tagID) where l.itemID = i.itemID) as tags
            from items i join itemTypesCombined t using (itemTypeID)
            left join (select itemID, parentItemID from itemNotes union all select itemID, parentItemID from itemAttachments
              union all select itemID, parentItemID from itemAnnotations) c using (itemID)
            left join items p on p.itemID = c.parentItemID
            where i.libraryID = ${libraryID}`,
        )
        .map((row) => [row.key, row]),
    );
    const pending = new Set(
      db
        .all<{ key: string }>(
          sql`select key from replicaPending where libraryID = ${libraryID} and objectType = 'item'`,
        )
        .map((row) => row.key),
    );
    const name = `${library.ref.type} ${library.ref.id}`;
    const checked = new Set<string>();
    for (const [key, item] of library.items) {
      const { itemType, parentItem, deleted } = item.data;
      const mine = items.get(key);
      const notes =
        itemType !== "note" || library.ref.type === "group" || world.notes;
      if (unreadable(item.data)) {
        if (mine && Number(mine.version) >= item.version)
          problems.push(
            `${name}: refused ${key} is stored at the server version`,
          );
        continue;
      }
      if (!notes) continue;
      const parentHeld =
        typeof parentItem !== "string" || items.has(parentItem);
      if (!parentHeld) {
        if (mine && !pending.has(key))
          problems.push(
            `${name}: stored ${key} waits for ${parentItem} with no pending row`,
          );
        continue;
      }
      if (!mine) {
        problems.push(`${name}: ${key} (version ${item.version}) is missing`);
        continue;
      }
      checked.add(key);
      if (Number(mine.version) !== item.version)
        problems.push(
          `${name}: ${key} is at version ${mine.version}, the server has ${item.version}`,
        );
      if ((mine.parent ?? undefined) !== parentItem)
        problems.push(
          `${name}: ${key} is under ${mine.parent}, the server has ${parentItem}`,
        );
      if (Number(mine.trashed) !== (deleted === true || deleted === 1 ? 1 : 0))
        problems.push(`${name}: ${key} trash differs`);
      const filed = [...new Set(item.data.collections ?? [])]
        .filter((collection) => library.collections.has(collection))
        .toSorted();
      if (keysOf(mine.collections).join() !== filed.join())
        problems.push(
          `${name}: ${key} is in [${keysOf(mine.collections).join()}], the server has [${filed.join()}]`,
        );
      const tags = [
        ...new Set((item.data.tags ?? []).map((tag) => tag.tag)),
      ].toSorted();
      if (keysOf(mine.tags).join() !== tags.join())
        problems.push(
          `${name}: ${key} has tags [${keysOf(mine.tags).join()}], the server has [${tags.join()}]`,
        );
    }
    for (const [key, mine] of items) {
      const item = library.items.get(key);
      if (!item)
        problems.push(
          `${name}: ${key} is stored but the server has no such item`,
        );
      else if (
        mine.type === "note" &&
        library.ref.type === "user" &&
        !world.notes
      )
        problems.push(`${name}: note ${key} is stored without note access`);
    }
    const collections = new Map(
      db
        .all<StoredCollection>(
          sql`select c.key, c.version, p.key as parent,
              exists (select 1 from deletedCollections d where d.collectionID = c.collectionID) as trashed,
              (select group_concat(i.key) from collectionItems m join items i using (itemID) where m.collectionID = c.collectionID) as members
            from collections c left join collections p on p.collectionID = c.parentCollectionID
            where c.libraryID = ${libraryID}`,
        )
        .map((row) => [row.key, row]),
    );
    for (const [key, collection] of library.collections) {
      const mine = collections.get(key);
      if (Number(mine?.version) !== collection.version) {
        problems.push(
          `${name}: collection ${key} is at ${mine?.version}, the server has ${collection.version}`,
        );
        continue;
      }
      const { parentCollection, deleted } = collection.data;
      const parent =
        typeof parentCollection === "string" && !clearedByCycle(library, key)
          ? parentCollection
          : null;
      if ((mine!.parent ?? null) !== parent)
        problems.push(
          `${name}: collection ${key} is under ${mine!.parent}, the server has ${parentCollection}`,
        );
      if (Number(mine!.trashed) !== (deleted === true || deleted === 1 ? 1 : 0))
        problems.push(`${name}: collection ${key} trash differs`);
      const members = keysOf(mine!.members).filter(
        (member) => checked.has(member) || !library.items.has(member),
      );
      const filed = [...library.items]
        .filter(
          ([member, item]) =>
            checked.has(member) && (item.data.collections ?? []).includes(key),
        )
        .map(([member]) => member)
        .toSorted();
      if (members.join() !== filed.join())
        problems.push(
          `${name}: collection ${key} holds [${members.join()}], the server has [${filed.join()}]`,
        );
    }
    for (const key of collections.keys())
      if (!library.collections.has(key))
        problems.push(
          `${name}: collection ${key} is stored but the server has no such collection`,
        );
  }
  return problems;
}

function rowsThatDiffer(
  whole: Record<string, string[]>,
  small: Record<string, string[]>,
) {
  return Object.fromEntries(
    [...new Set([...Object.keys(whole), ...Object.keys(small)])].flatMap(
      (table) => {
        const a = whole[table] ?? [];
        const b = small[table] ?? [];
        const onlyWhole = a.filter((row) => !b.includes(row));
        const onlySmall = b.filter((row) => !a.includes(row));
        return onlyWhole.length > 0 || onlySmall.length > 0
          ? [[table, { onlyWhole, onlySmall }]]
          : [];
      },
    ),
  );
}

const stable = (rows: Record<string, string[]>) =>
  Object.fromEntries(
    Object.entries(rows).map(([table, lines]) => [
      table,
      lines.map((line) =>
        line
          .replaceAll(/\d{4}-\d\d-\d\d[ T]\d\d:\d\d:\d\dZ?/gu, "time")
          .replaceAll(/"lastSync":\d+/gu, '"lastSync":"time"')
          .replaceAll(/127\.0\.0\.1:\d+/gu, "server"),
      ),
    ]),
  );

const everyRecordReadable = (world: World) => {
  for (const library of librariesOf(world))
    for (const [key, item] of library.items) {
      if (item.data.itemType === REFUSED_TYPE)
        library.updateItem(key, { itemType: "book" });
      if (item.data.linkMode === UNKNOWN_LINK_MODE)
        library.updateItem(key, { linkMode: "imported_url" });
    }
};

const run = (seed: number, waveSize: number) =>
  Effect.scoped(
    Effect.gen(function* () {
      const harness = yield* syncHarness({ waveSize });
      const world: World = {
        harness,
        random: seededRandom(seed),
        log: [],
        groups: true,
        notes: true,
        locale: "en-US",
        waveSize,
      };
      const servers = Object.entries(SERVER_EVENTS);
      const keys = Object.entries(KEY_EVENTS);
      const clients = Object.entries(CLIENT_EVENTS);
      const fail = (problems: string[]) =>
        `seed ${seed} at wave size ${waveSize} (ZOTLIT_SYNC_SEED=${seed} ZOTLIT_SYNC_SEEDS=1):\n${world.log.join("\n")}\n${problems.join("\n")}`;
      if (world.random.chance(0.5)) {
        const stopped = yield* stopDownload(world, 1 + world.random.int(12));
        world.log.push("client: stop the first download");
        if (Exit.isSuccess(stopped)) harness.apply();
      }
      for (let step = 0; step < STEPS; step++) {
        if (world.random.chance(0.15)) {
          const [name, event] = world.random.pick(keys);
          event(world);
          harness.api.addKey(harness.key, access(world));
          world.log.push(name);
        } else {
          const library = world.random.pick(librariesOf(world));
          const [name, event] = world.random.pick(servers);
          const what = event(world, library);
          if (what !== null)
            world.log.push(`${name} in ${library.ref.type}: ${what}`);
        }
        if (world.random.chance(0.5)) {
          const [name, event] = world.random.pick(clients);
          const exit = yield* Effect.exit(event(world));
          world.log.push(`client: ${name}`);
          if (Exit.isFailure(exit))
            return expect.unreachable(fail([String(exit.cause)]));
          if (name === "sync" || (name !== "stop the close" && exit.value)) {
            const problems = check(world);
            if (problems.length > 0) return expect.unreachable(fail(problems));
          }
        }
      }
      for (
        let round = 0;
        round < 3 &&
        (isBuilding(harness.replica.db) ||
          closeState(harness.replica.db) !== "none" ||
          round === 0);
        round++
      ) {
        const exit = yield* Effect.exit(sync(world));
        world.log.push("client: final sync");
        if (Exit.isFailure(exit))
          return expect.unreachable(fail([String(exit.cause)]));
      }
      const problems = check(world);
      if (problems.length > 0) return expect.unreachable(fail(problems));

      everyRecordReadable(world);
      for (let round = 0; round < 2; round++) {
        const exit = yield* Effect.exit(sync(world));
        world.log.push("client: sync after each record is readable");
        if (Exit.isFailure(exit))
          return expect.unreachable(fail([String(exit.cause)]));
      }
      const refused = harness.replica.db.all<{ key: string }>(
        sql`select key from replicaSkipped`,
      );
      const converged = [
        ...check(world),
        ...refused.map(({ key }) => `${key} is still refused`),
      ];
      if (converged.length > 0) return expect.unreachable(fail(converged));
      for (const library of librariesOf(world)) {
        const gone = [...library.items.keys()][0];
        if (gone) library.deleteItem(gone);
        SERVER_EVENTS["expire the deletion log"]!(world, library);
      }
      const before = harness.api.requests.length;
      yield* sync(world);
      const downloaded = harness.api.requests
        .slice(before)
        .filter(
          (request) =>
            request.query["itemKey"] !== undefined ||
            request.query["collectionKey"] !== undefined,
        )
        .reduce((sum, request) => sum + request.objects, 0);
      const after = [
        ...check(world),
        ...(downloaded > 0
          ? [`a third sync downloaded ${downloaded} records again`]
          : []),
      ];
      if (after.length > 0) return expect.unreachable(fail(after));
      return stable(libraryRows(harness.replica.db));
    }),
  );

describe("the sync against the fake API as oracle, in seeded sequences of server, key and client events", () => {
  it.effect(
    `holds each key that the server shows and the replica can hold, at the server's version, for seeds ${FIRST_SEED} to ${FIRST_SEED + SEEDS - 1}`,
    () =>
      Effect.gen(function* () {
        setLibraryLogSink(() => {});
        try {
          for (let seed = FIRST_SEED; seed < FIRST_SEED + SEEDS; seed++) {
            const whole = yield* run(seed, 200);
            const small = yield* run(seed, 3);
            expect(
              rowsThatDiffer(whole, small),
              `seed ${seed}: the rows at wave size 3 that differ from those at 200`,
            ).toEqual({});
          }
        } finally {
          setLibraryLogSink(undefined);
        }
      }),
    600_000,
  );
});
