import { Effect, Layer, PubSub, Stream } from "effect";
import { request } from "node:http";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import type { ContractZotero } from "@zotlit/annotations/__fixtures__/send-target/contract.ts";
import {
  CONTRACT,
  PDF,
} from "@zotlit/annotations/__fixtures__/send-target/contract.ts";
import { LAST_READ_CONTRACT } from "@zotlit/annotations/__fixtures__/send-target/last-read-contract.ts";
import { localApiOver } from "@zotlit/annotations/__fixtures__/send-target/local-api.ts";
import { PAPER_CONTRACT } from "@zotlit/annotations/__fixtures__/send-target/paper-contract.ts";
import { sharedRepositoryOver } from "@zotlit/annotations/__fixtures__/send-target/shared-repository.ts";
import type { AnnotationRecord } from "@zotlit/annotations/obsidian/annotation-repository/core/model.ts";
import { localZotero } from "@zotlit/annotations/obsidian/annotation-repository/online/local-zotero.ts";
import { itemCopy } from "@zotlit/annotations/obsidian/annotation-repository/online/units.ts";
import { layerFakeFetch } from "@zotlit/plugin-kernel/__fixtures__/fake-fetch.ts";
import { forkEach } from "@zotlit/plugin-kernel/effect-stream.ts";
import { layerZoteroHttp } from "@zotlit/plugin-kernel/zotero-http.ts";
import { inMemoryCredentials } from "@zotlit/plugin-services/obsidian/zotero-local-api/__fixtures__/zotero-local-api.ts";

import {
  api,
  baseUrl,
  debuggerPort,
  environment,
  registerPairedRun,
  serverID,
  setLocalApi,
} from "./paired-run-fixture.ts";
import {
  eraseAnnotations,
  grantRememberedKey,
  openZoteroRdp,
  zoteroFetch,
} from "./paired-zotero.ts";

function loseAnswer(input: RequestInfo | URL, init?: RequestInit) {
  const { method, headers, body } = new Request(input, init);
  const { promise, reject } = Promise.withResolvers<Response>();
  void new Response(body).text().then((text) => {
    const sent = request(new URL(input as string | URL), {
      method,
      headers: Object.fromEntries(headers),
    });
    sent.on("error", reject);
    sent.on("finish", () => sent.destroy(new Error("The connection broke")));
    sent.end(text);
  });
  return promise;
}

const rdpOfZotero = Effect.acquireDisposable(
  Effect.promise(() => openZoteroRdp(debuggerPort!)),
);

const itemOf = async (itemKey: string) => {
  const reply = await zoteroFetch(api, `users/0/items/${itemKey}`, {
    headers: { "Zotero-Server-ID": serverID },
  });
  if (reply.status === 404) return null;
  return itemCopy((await reply.json()) as Parameters<typeof itemCopy>[0]);
};

const pairedZotero = Effect.gen(function* () {
  const rdp = yield* rdpOfZotero;
  const run = (body: string) =>
    Effect.promise(() => rdp.json<unknown>(`(async () => { ${body} })()`));
  const made = (body: string) =>
    Effect.map(run(body), (itemKey) => itemKey as string);
  const writes = serverID !== "";
  const key = writes
    ? yield* Effect.promise(() =>
        grantRememberedKey(api, rdp, {
          serverID,
          appName: "ZotLit for Obsidian",
        }),
      )
    : null;
  let loses = false;
  const fetching: typeof fetch = async (input, init) => {
    if (!loses || (init?.method ?? "GET") === "GET") return fetch(input, init);
    loses = false;
    return loseAnswer(input, init);
  };
  const local = yield* localApiOver({
    http: layerZoteroHttp.pipe(Layer.provide(layerFakeFetch(fetching))),
    port: Number(new URL(api).port),
    credentials: inMemoryCredentials(key === null ? null : { serverID, key }),
  });
  const wakes = yield* PubSub.unbounded<void>();
  const contract: ContractZotero = {
    target: serverID,
    sendTarget: yield* localZotero(local, Stream.fromPubSub(wakes)),
    wake: PubSub.publish(wakes, undefined),
    tick: Effect.sleep("100 millis"),
    item: (itemKey) => Effect.promise(() => itemOf(itemKey)),
    trash: (itemKey) =>
      run(`const { userLibraryID } = Zotero.Libraries;
        const item = Zotero.Items.getByLibraryAndKey(userLibraryID, "${itemKey}");
        await Zotero.Items.trashTx([item.id]);
        return true;`),
    renameTag: (from, to) =>
      run(`const { userLibraryID } = Zotero.Libraries;
        await Zotero.Tags.rename(userLibraryID, "${from}", "${to}");
        return true;`),
    loseNextAnswer: Effect.sync(() => {
      loses = true;
    }),
    staysAfterSync: (itemKey) =>
      Effect.map(
        run(`return await Zotero.DB.valueQueryAsync(
          "SELECT COUNT(*) FROM syncDeleteLog WHERE key = ?", "${itemKey}");`),
        (count) => count === 0,
      ),
    makeCollection: made(`const collection = new Zotero.Collection();
      collection.libraryID = Zotero.Libraries.userLibraryID;
      collection.name = "contract";
      await collection.saveTx();
      return collection.key;`),
    makeItem: (data) =>
      made(`const item = new Zotero.Item(${JSON.stringify(data.itemType)});
        item.libraryID = Zotero.Libraries.userLibraryID;
        item.fromJSON(${JSON.stringify(data)});
        await item.saveTx();
        return item.key;`),
    addTag: (itemKey, tag) =>
      run(`const { userLibraryID } = Zotero.Libraries;
        const item = Zotero.Items.getByLibraryAndKey(userLibraryID, "${itemKey}");
        item.addTag(${JSON.stringify(tag)});
        await item.saveTx();
        return true;`),
    addToCollection: (itemKey, collection) =>
      run(`const { userLibraryID } = Zotero.Libraries;
        const item = Zotero.Items.getByLibraryAndKey(userLibraryID, "${itemKey}");
        item.addToCollection("${collection}");
        await item.saveTx();
        return true;`),
    makeGroupFile: made(`const groupID = 7;
      if (!Zotero.Groups.get(groupID)) {
        const group = new Zotero.Group();
        Object.assign(group, {
          id: groupID, name: "contract", description: "",
          editable: true, filesEditable: true, version: 1,
        });
        await group.saveTx();
      }
      const item = new Zotero.Item("attachment");
      item.libraryID = Zotero.Groups.getLibraryIDFromGroupID(groupID);
      item.fromJSON({
        itemType: "attachment", linkMode: "imported_file",
        contentType: "application/pdf", title: "scan", filename: "scan.pdf",
      });
      await item.saveTx();
      return item.key + "g" + groupID;`),
    lastRead: (attachmentKey) => {
      const [itemKey, groupID] = attachmentKey.split("g");
      return Effect.map(
        run(`const { userLibraryID } = Zotero.Libraries;
          const libraryID = ${groupID} === undefined
            ? userLibraryID
            : Zotero.Groups.getLibraryIDFromGroupID(${groupID});
          const item = Zotero.Items.getByLibraryAndKey(libraryID, "${itemKey}");
          return item.attachmentLastRead;`),
        (lastRead) => lastRead as number | null,
      );
    },
    hasSettings: (yield* run(
      `return !!Zotero.Server.Endpoints["/api/users/:userID/settings/:settingKey"];`,
    )) as boolean,
    hasWrites: writes,
  };
  return contract;
});

const markOf = ({
  key,
  version,
  type,
  text,
  comment,
  color,
  pageLabel,
  sortIndex,
  position,
  tags,
}: AnnotationRecord) => ({
  key,
  version,
  type,
  text,
  comment,
  color,
  pageLabel,
  sortIndex,
  position,
  tags,
});
const HIGHLIGHT = "PUPR5FG5";
const SEEDED_IMAGE = "FDRFQ7C2";

const imageCopyIn = (rdp: Effect.Success<typeof rdpOfZotero>) =>
  Effect.acquireRelease(
    Effect.promise(() =>
      rdp.json<string>(`(async () => {
        const { userLibraryID } = Zotero.Libraries;
        const seeded = Zotero.Items.getByLibraryAndKey(userLibraryID, "${SEEDED_IMAGE}");
        const json = await Zotero.Annotations.toJSON(seeded);
        json.key = Zotero.DataObjectUtilities.generateKey();
        const copy = await Zotero.Annotations.saveFromJSON(seeded.parentItem, json);
        const busy = await Zotero.DB.valueQueryAsync("PRAGMA wal_checkpoint(TRUNCATE)");
        if (busy !== 0) throw new Error("The copy of the image stayed in the Zotero WAL file");
        return copy.key;
      })()`),
    ),
    (key) => Effect.promise(() => eraseAnnotations(rdp, [key])),
  );

const pairedRepository = Effect.fnUntraced(function* (key: string | null) {
  let isClosed = false;
  const fetching: typeof fetch = async (input, init) => {
    if (isClosed) throw new TypeError("fetch failed");
    return fetch(input, init);
  };
  const local = yield* localApiOver({
    http: layerZoteroHttp.pipe(Layer.provide(layerFakeFetch(fetching))),
    port: Number(new URL(api).port),
    credentials: inMemoryCredentials(key === null ? null : { serverID, key }),
  });
  const service = yield* sharedRepositoryOver({
    databasePath: join(environment!.layout.dataDir, "zotero.sqlite"),
    api: local,
  });
  yield* service.hold([PDF]);
  const listed = Effect.map(service.refresh(PDF), (list) => list!);
  return {
    service,
    listed,
    close: Effect.sync(() => {
      isClosed = true;
    }),
    open: Effect.sync(() => {
      isClosed = false;
    }),
  };
});

describe.skipIf(!baseUrl)("the unsent annotations go to a real Zotero", () => {
  registerPairedRun();

  const cases = { ...CONTRACT, ...PAPER_CONTRACT, ...LAST_READ_CONTRACT };
  it.each(Object.entries(cases))("%s", (_title, run) =>
    Effect.runPromise(
      Effect.scoped(Effect.flatMap(pairedZotero, (zotero) => run(zotero))),
    ),
  );

  it("reads the same rows from its database, and takes an edit of them later", () =>
    Effect.runPromise(
      Effect.gen(function* () {
        const rdp = yield* rdpOfZotero;
        const key = yield* Effect.promise(() =>
          grantRememberedKey(api, rdp, {
            serverID,
            appName: "ZotLit for Obsidian",
          }),
        );
        const zotero = yield* pairedRepository(key);
        const { service } = zotero;
        const open = yield* zotero.listed;
        expect(open.source.kind).toBe("zotero-local-api");
        const access = yield* service.capabilityFor(PDF);
        expect(access).toEqual({ kind: "writable" });

        yield* zotero.close;
        const closed = yield* zotero.listed;
        expect(closed.source.kind).toBe("zotero-db");
        expect(closed.annotations.map(markOf)).toEqual(
          open.annotations.map(markOf),
        );
        const waiting = yield* service.capabilityFor(PDF);
        expect(waiting).toEqual({ kind: "writable" });
        yield* service.patchColor(HIGHLIGHT, "#ff6666");
        yield* service.patchComment(HIGHLIGHT, "Typed while Zotero is closed");
        const { unsent } = yield* service.annotationState(HIGHLIGHT);
        expect(unsent?.kind).toBe("waiting");

        yield* zotero.open;
        yield* zotero.listed;
        yield* Effect.promise(() =>
          expect
            .poll(() => itemOf(HIGHLIGHT), {
              timeout: 20_000,
            })
            .toMatchObject({
              fields: {
                color: "#ff6666",
                comment: "Typed while Zotero is closed",
              },
            }),
        );
      }).pipe(Effect.scoped),
    ));

  it("tells what the user may change without a permission or the local API", () =>
    Effect.runPromise(
      Effect.gen(function* () {
        const rdp = yield* rdpOfZotero;
        const { service, listed } = yield* pairedRepository(null);
        yield* listed;
        const asked = yield* service.capabilityFor(PDF);
        expect(asked).toEqual({
          kind: "writable",
          missing: "no-write-access",
        });

        yield* Effect.acquireRelease(
          Effect.promise(() => setLocalApi(rdp, false)),
          () => Effect.promise(() => setLocalApi(rdp, true)),
        );
        yield* listed;
        const refused = yield* service.capabilityFor(PDF);
        expect(refused).toMatchObject({ kind: "read-only" });
      }).pipe(Effect.scoped),
    ));

  it("tells each picture that changed in Zotero one time, closed and open", () =>
    Effect.runPromise(
      Effect.gen(function* () {
        const rdp = yield* rdpOfZotero;
        const image = yield* imageCopyIn(rdp);
        const moveInZotero = (rect: readonly number[]) =>
          Effect.promise(() =>
            rdp.json(`(async () => {
              const { userLibraryID } = Zotero.Libraries;
              const item = Zotero.Items.getByLibraryAndKey(userLibraryID, "${image}");
              item.annotationPosition = JSON.stringify({ pageIndex: 1, rects: [${JSON.stringify(rect)}] });
              await item.saveTx();
              return true;
            })()`),
          );
        const zotero = yield* pairedRepository(null);
        const pictures: unknown[] = [];
        yield* forkEach(zotero.service.excerptPixelsChanged, (picture) => {
          pictures.push(picture);
        });
        yield* zotero.listed;
        yield* zotero.close;
        yield* zotero.listed;

        yield* moveInZotero([10, 20, 30, 40]);
        yield* zotero.listed.pipe(
          Effect.delay("100 millis"),
          Effect.repeat({
            until: ({ annotations }) =>
              annotations.some(
                ({ key, position }) =>
                  key === image &&
                  position.kind === "pdf-rects" &&
                  position.rects[0]?.[0] === 10,
              ),
          }),
        );
        yield* zotero.open;
        yield* zotero.listed;
        yield* moveInZotero([50, 60, 70, 80]);
        yield* zotero.listed;

        yield* Effect.promise(() =>
          expect
            .poll(() => pictures)
            .toMatchObject([
              {
                record: { key: image, position: { rects: [[10, 20, 30, 40]] } },
                source: { kind: "zotero-db" },
              },
              {
                record: { key: image, position: { rects: [[50, 60, 70, 80]] } },
                source: { kind: "zotero-local-api" },
              },
            ]),
        );
      }).pipe(Effect.scoped),
    ));
});
