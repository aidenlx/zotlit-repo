import { it } from "@effect/vitest";
import { Effect, Layer } from "effect";
import { TestClock } from "effect/testing";
import { assert, describe, expect } from "vitest";

import { SERVER_ID } from "@zotlit/plugin-services/obsidian/zotero-local-api/__fixtures__/zotero-local-api.ts";
import type { ZoteroConnection } from "@zotlit/plugin-services/obsidian/zotero-writes/connection.ts";
import {
  checkAndConnectOnline,
  connectOnline,
} from "@zotlit/plugin-services/obsidian/zotero-writes/online.ts";
import {
  layerPaperLinks,
  PaperLinks,
} from "@zotlit/plugin-services/obsidian/zotero-writes/paper-links.ts";

import { GROUP_ID } from "#__fixtures__/annotation-repository.ts";
import { onlineRepository, USER_ID } from "#__fixtures__/online-annotations.ts";
import {
  aMark,
  CONTRACT,
  openSender,
  PDF,
  typed,
} from "#__fixtures__/send-target/contract.ts";
import {
  LAST_READ_CONTRACT,
  openLastReads,
  READ_SECOND,
} from "#__fixtures__/send-target/last-read-contract.ts";
import { memoryZotero } from "#__fixtures__/send-target/memory-zotero.ts";
import {
  gives,
  openPapers,
  PAPER_CONTRACT,
} from "#__fixtures__/send-target/paper-contract.ts";
import { webZotero } from "#__fixtures__/send-target/web-zotero.ts";
import { erased } from "#core/unsent-annotation/gestures.ts";

const TARGETS = {
  "zotero.org": webZotero,
  "the Zotero of this computer": memoryZotero,
};

describe.each(Object.entries(TARGETS))("%s", (_name, zotero) => {
  const cases = { ...CONTRACT, ...PAPER_CONTRACT, ...LAST_READ_CONTRACT };
  for (const [title, run] of Object.entries(cases))
    it.effect(title, () => Effect.flatMap(zotero, (at) => run(at)));

  it.effect("makes one new paper when the answer is lost", () =>
    Effect.gen(function* () {
      const at = yield* zotero;
      const { links, file } = yield* openPapers(at);
      yield* at.loseNextAnswer;
      yield* gives(links.attachToNew(file, "A paper"), "error");
      yield* TestClock.adjust("1 second");
      yield* gives(links.attachToNew(file, "A paper"), "has-parent");
    }),
  );

  it.effect("tells that a file got its paper when a later read fails", () =>
    Effect.gen(function* () {
      const at = yield* zotero;
      let isWritten = false;
      const connection = Effect.map(
        at.sendTarget.connection,
        (now): ZoteroConnection | null =>
          now && {
            ...now,
            readItem: (key) =>
              isWritten
                ? Effect.succeed({
                    answer: { kind: "no-answer" },
                    pauseMs: null,
                  })
                : now.readItem(key),
            writeItems: (key, writes) =>
              Effect.tap(now.writeItems(key, writes), () =>
                Effect.sync(() => {
                  isWritten = true;
                }),
              ),
          },
      );
      const { attached } = yield* openPapers({
        ...at,
        sendTarget: { ...at.sendTarget, connection },
      });
      const paper = yield* at.makeItem({ itemType: "book", title: "A book" });
      const { link } = yield* attached(paper);
      expect(link.paper).toEqual({ _tag: "Existing", gained: [] });
    }),
  );

  it.effect("does not undo in another Zotero", () =>
    Effect.gen(function* () {
      const at = yield* zotero;
      const { links, attachedToNew } = yield* openPapers(at);
      const { link } = yield* attachedToNew;
      const elsewhere = { ...link, target: "OtherZotero1" };
      yield* gives(links.undo(elsewhere), "unavailable");
    }),
  );
});

describe("a file without a paper", () => {
  it.effect("tells why the Zotero of this computer took no write", () =>
    Effect.gen(function* () {
      const zotero = yield* memoryZotero;
      const { links, file } = yield* openPapers(zotero);
      const attach = links.attachToNew(file, "A paper");

      zotero.readOnly.add("users/0");
      yield* gives(attach, "read-only");
      yield* gives(attach, "read-only");
      zotero.readOnly.clear();
      yield* zotero.api.probe;

      zotero.app.isOpen = false;
      yield* gives(attach, "unavailable");
      zotero.app.isOpen = true;

      zotero.app.knowsKey = false;
      yield* gives(attach, "unauthorized");
    }),
  );

  it.effect("keeps a new paper when the key does not show its notes", () =>
    Effect.gen(function* () {
      const { zotero, onlineLibrary } = yield* onlineRepository({
        knownAccess: {
          userID: USER_ID,
          library: { access: "edit", notes: false },
          groups: {},
        },
      });
      const services = yield* Layer.build(
        layerPaperLinks(connectOnline(onlineLibrary)).pipe(
          Layer.provide(zotero.layer),
        ),
      );
      const links = yield* PaperLinks.pipe(Effect.provideContext(services));
      const made = yield* links.attachToNew(PDF, "A paper");
      assert(made._tag === "Done");
      const { link, paperKey } = made;
      zotero.library.putItem({
        key: "NTEA2345",
        itemType: "note",
        parentItem: paperKey,
      });
      yield* gives(links.undo(link), "unauthorized");
      const pdf = zotero.library.items.get(PDF);
      expect(pdf?.data).toMatchObject({ parentItem: paperKey });
    }),
  );

  it.effect("tells why zotero.org took no write", () =>
    Effect.gen(function* () {
      const { zotero, onlineLibrary } = yield* onlineRepository({
        group: { createdBy: {}, userID: USER_ID },
      });
      const services = yield* Layer.build(
        layerPaperLinks(connectOnline(onlineLibrary)).pipe(
          Layer.provide(zotero.layer),
        ),
      );
      const links = yield* PaperLinks.pipe(Effect.provideContext(services));
      const attach = links.attachToNew(`${PDF}g${GROUP_ID}`, "A paper");
      const group = (write: boolean) => ({
        groups: { [GROUP_ID]: { library: true, write } },
      });

      const { data, ...held } = zotero.library.group!;
      const editedBy = (libraryEditing: "members" | "admins") => {
        zotero.library.group = { ...held, data: { ...data, libraryEditing } };
      };

      editedBy("members");
      zotero.give(group(false));
      yield* gives(attach, "unauthorized");
      editedBy("admins");
      zotero.give(group(true));
      yield* gives(attach, "read-only");
      zotero.give({ groups: { all: { library: true, write: true } } });
      yield* gives(attach, "read-only");

      zotero.network.connected = false;
      yield* gives(attach, "unavailable");
      zotero.current.apiKey = null;
      yield* gives(attach, "unavailable");
    }),
  );
});

describe("the read of a PDF on a computer", () => {
  const openBoth = Effect.fnUntraced(function* (userID: number = USER_ID) {
    const local = yield* memoryZotero;
    const online = yield* webZotero;
    const read = yield* openLastReads(
      [local.sendTarget.connection, online.sendTarget.connection],
      { database: { userID, serverID: SERVER_ID }, http: online.http },
    );
    const file = yield* local.makeGroupFile;
    return { local, online, read, file };
  });

  it.effect("goes to the Zotero of this computer alone when it takes it", () =>
    Effect.gen(function* () {
      const { local, online, read, file } = yield* openBoth();
      yield* read(file);
      const here = yield* local.lastRead(file);
      const there = yield* online.lastRead(file);
      expect([here, there]).toEqual([READ_SECOND, null]);
    }),
  );

  it.effect.each([
    { name: "has no settings", app: { hasSettings: false } },
    { name: "is closed", app: { isOpen: false } },
    { name: "took the permission back", app: { knowsKey: false } },
  ])("goes to zotero.org when that Zotero $name", ({ app }) =>
    Effect.gen(function* () {
      const { local, online, read, file } = yield* openBoth();
      Object.assign(local.app, app);
      yield* read(file);
      const here = yield* local.lastRead(file);
      const there = yield* online.lastRead(file);
      expect([here, there]).toEqual([null, READ_SECOND]);
    }),
  );

  it.effect("goes to no zotero.org account but the one of its database", () =>
    Effect.gen(function* () {
      const { local, online, read, file } = yield* openBoth(USER_ID + 1);
      local.app.isOpen = false;
      yield* read(file);
      const there = yield* online.lastRead(file);
      expect(there).toBeNull();
    }),
  );
});

it.effect(
  "gives the first read to zotero.org when no sync told the access of the key, and names a schema that shows the read to an Android",
  () =>
    Effect.gen(function* () {
      const { zotero, onlineLibrary } = yield* onlineRepository({
        knownAccess: null,
      });
      const read = yield* openLastReads(
        [checkAndConnectOnline(onlineLibrary)],
        {
          database: { userID: USER_ID, serverID: null },
          http: zotero.layer,
        },
      );
      yield* read(PDF);
      expect(zotero.library.items.get(PDF)?.data.lastRead).toBe(READ_SECOND);
      const schemas = zotero.api.requests.map(({ headers }) =>
        Number(headers["zotero-schema-version"]),
      );
      expect(Math.min(...schemas)).toBeGreaterThanOrEqual(44);
    }),
);

describe("the Zotero of this computer", () => {
  it.effect(
    "tells only on the card that the user took the permission back",
    () =>
      Effect.gen(function* () {
        const zotero = yield* memoryZotero;
        zotero.app.knowsKey = false;
        const { create, refused } = yield* openSender(zotero);
        yield* create(aMark());
        const status = yield* refused;
        expect(status).toMatchObject({ refusal: { kind: "no-write-access" } });
        const asked = zotero.requests.map(({ url }) => url.pathname);
        expect(asked).not.toContain("/api/local/authorize");
      }),
  );

  it.effect("gets a new annotation one time when its write comes late", () =>
    Effect.gen(function* () {
      const zotero = yield* memoryZotero;
      const { create, unanswered, settled } = yield* openSender(zotero);
      yield* zotero.loseNextAnswer;
      yield* create(aMark());
      yield* unanswered;
      yield* settled;
      const writes = zotero.requests.filter(({ method }) => method === "POST");
      expect(writes).toHaveLength(1);
    }),
  );

  it.effect("takes the words again when a group is no longer read-only", () =>
    Effect.gen(function* () {
      const zotero = yield* memoryZotero;
      const { create, refused, tryAgain, settled } = yield* openSender(zotero);
      zotero.readOnly.add("groups/7");
      yield* create(aMark(), "RGRPDF24g7");
      const status = yield* refused;
      expect(status).toMatchObject({ refusal: { kind: "library-read-only" } });

      zotero.readOnly.clear();
      yield* tryAgain;
      yield* settled;
    }),
  );

  it.effect("gets what waited when the user opens it", () =>
    Effect.gen(function* () {
      const zotero = yield* memoryZotero;
      zotero.app.isOpen = false;
      const { create, settled } = yield* openSender(zotero);
      const { key } = yield* create(aMark());
      yield* TestClock.adjust("1 minute");
      zotero.app.isOpen = true;
      yield* settled;
      const item = yield* zotero.item(key);
      expect(item).not.toBeNull();
    }),
  );

  describe("with other data open", () => {
    const openOtherData = Effect.gen(function* () {
      const zotero = yield* memoryZotero;
      zotero.app.isOpen = false;
      const sender = yield* openSender(zotero);
      const { key } = yield* sender.create(aMark());
      yield* TestClock.adjust("1 minute");
      Object.assign(zotero.app, { isOpen: true, serverID: "OtherZotero1" });
      yield* TestClock.adjust("1 minute");
      const now = yield* zotero.api.state;
      expect(now).toMatchObject({ source: { serverID: "OtherZotero1" } });
      yield* zotero.tick;
      return { zotero, sender, key };
    });

    it.effect("gives no reason to refuse what waits for the first data", () =>
      Effect.gen(function* () {
        const { sender } = yield* openOtherData;
        const status = yield* sender.status;
        expect(status).toMatchObject({ kind: "waiting" });
      }),
    );

    it.effect("gets what waited when the user opens the first data again", () =>
      Effect.gen(function* () {
        const { zotero, sender, key } = yield* openOtherData;
        zotero.app.serverID = SERVER_ID;
        yield* zotero.wake;
        yield* sender.settled;
        const item = yield* zotero.item(key);
        expect(item).not.toBeNull();
      }),
    );
  });

  it.effect("tells that a group library is not in it", () =>
    Effect.gen(function* () {
      const zotero = yield* memoryZotero;
      const { create, refused } = yield* openSender(zotero);
      yield* create(aMark(), "RGRPDF24g999");
      const status = yield* refused;
      expect(status).toMatchObject({ refusal: { kind: "pdf-not-in-zotero" } });
    }),
  );

  it.effect("tells that an annotation went away with its group", () =>
    Effect.gen(function* () {
      const zotero = yield* memoryZotero;
      const { create, gesture, settled, record } = yield* openSender(zotero);
      yield* create(aMark(), "RGRPDF24g7");
      yield* settled;
      zotero.missing.add("groups/7");
      yield* gesture(typed("Second words"));
      yield* settled;
      const held = yield* record;
      expect(held).toMatchObject({ wish: { kind: "deleted-there" } });
    }),
  );

  it.effect("hides the deleted one until the library shows the delete", () =>
    Effect.gen(function* () {
      const zotero = yield* memoryZotero;
      const { unsent, create, gesture, undelete, settled } =
        yield* openSender(zotero);
      const { key, identity } = yield* create(aMark());
      yield* settled;
      yield* gesture((record) => erased(record, null));
      yield* settled;
      yield* undelete(identity, aMark());
      yield* settled;

      const before = yield* unsent.find(zotero.target, key);
      expect(before).toMatchObject({ wish: { kind: "absent" } });
      yield* unsent.retire(zotero.target, PDF, before!.libraryVersion);
      const after = yield* unsent.find(zotero.target, key);
      expect(after).toBeNull();
    }),
  );
});
