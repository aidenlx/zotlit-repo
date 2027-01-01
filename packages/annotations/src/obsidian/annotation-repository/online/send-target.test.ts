import { it } from "@effect/vitest";
import { Effect } from "effect";
import { TestClock } from "effect/testing";
import { describe, expect } from "vitest";

import { SERVER_ID } from "@zotlit/plugin-services/obsidian/zotero-local-api/__fixtures__/zotero-local-api.ts";

import {
  aMark,
  CONTRACT,
  openSender,
  PDF,
  typed,
} from "#__fixtures__/send-target/contract.ts";
import { memoryZotero } from "#__fixtures__/send-target/memory-zotero.ts";
import { webZotero } from "#__fixtures__/send-target/web-zotero.ts";
import { erased } from "#core/unsent-annotation/gestures.ts";

const TARGETS = {
  "zotero.org": webZotero,
  "the Zotero of this computer": memoryZotero,
};

describe.each(Object.entries(TARGETS))("%s", (_name, zotero) => {
  for (const [title, run] of Object.entries(CONTRACT))
    it.effect(title, () => Effect.flatMap(zotero, (at) => run(at)));
});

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
