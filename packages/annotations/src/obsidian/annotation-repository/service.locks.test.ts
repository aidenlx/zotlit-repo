import type { GroupLibrary } from "#__fixtures__/annotation-repository.ts";
import { it } from "@effect/vitest";
import { Effect } from "effect";
import { assert, expect } from "vitest";

import {
  annotationPage,
  ROUGIER_ANNOTATIONS,
  SERVER_ID,
} from "@zotlit/plugin-services/obsidian/zotero-local-api/__fixtures__/zotero-local-api.ts";
import { parseIndexedKey } from "@zotlit/zotero-types/keys";

import type {
  AnnotationList,
  AnnotationRecord,
  AnnotationRepository,
  LockReason,
} from "./service.ts";

import {
  DATABASE_SOURCE,
  DRAFT,
  GROUP_ATTACHMENT,
  GROUP_ID,
  NOW,
  READING_ORDER,
  REMEMBERED_KEY,
  afterWrite,
  colorOf,
  listUntil,
  markExternal,
  nextChangeOf,
  scopedStack,
  setup,
  switchServiceToLocalApi,
  writable,
  zoteroHolding,
  zoteroLibrary,
} from "#__fixtures__/annotation-repository.ts";
import {
  annotationBlocks,
  conflictBlock,
} from "#obsidian/annot-view/card-controls.ts";

// #region annotation locks

const LOCKED = {
  kind: "failed",
  failure: { kind: "locked", reason: "external" },
} as const;

const LOCKED_STEP = { kind: "locked", reason: "external" } as const;

function locksOf(list: AnnotationList | null) {
  return Object.fromEntries(
    list?.annotations.map(({ key, lock }) => [key, lock]) ?? [],
  );
}

function expectedLocks(locked: Readonly<Record<string, LockReason>> = {}) {
  return Object.fromEntries(
    READING_ORDER.map(([key]) => {
      const reason = locked[key!];
      return [key!, reason ? { reason } : null];
    }),
  );
}

function recordIn(
  service: AnnotationRepository["Service"],
  key: string,
): Effect.Effect<AnnotationRecord> {
  return service.peek("RGRPDF24").pipe(
    Effect.map((held) => {
      const record = held?.value.annotations.find(
        (annotation) => annotation.key === key,
      );
      assert(record, `No record ${key}`);
      return record;
    }),
  );
}

const importFromPdf = Effect.fnUntraced(function* (
  harness: Awaited<ReturnType<typeof writable>>,
  key: string,
) {
  markExternal(harness.client, key);
  harness.dbEvents.emit("changed");
  const list = yield* listUntil(
    harness.service,
    "RGRPDF24",
    (shown) => locksOf(shown)[key] !== null,
  );
  expect(list.source.kind).toBe("zotero-local-api");
  expect(locksOf(list)[key]).toEqual({ reason: "external" });
});

it.effect("locks an External Annotation under the Zotero DB source", () =>
  Effect.gen(function* () {
    const stack = yield* scopedStack;
    const { service } = yield* Effect.promise(() =>
      setup(stack, undefined, {
        external: ["PUPR5FG5"],
      }),
    );

    const list = yield* service.read("RGRPDF24");

    expect(list?.source).toEqual(DATABASE_SOURCE);
    expect(locksOf(list)).toEqual(expectedLocks({ PUPR5FG5: "external" }));
  }),
);

it.effect(
  "locks an External Annotation under the Local API source, from the Zotero database",
  () =>
    Effect.gen(function* () {
      const stack = yield* scopedStack;
      const { service } = yield* Effect.promise(() =>
        writable(stack, {}, { external: ["PUPR5FG5"] }),
      );

      const list = yield* service.read("RGRPDF24");

      expect(list?.source).toEqual({
        kind: "zotero-local-api",
        serverID: SERVER_ID,
      });
      expect(locksOf(list)).toEqual(expectedLocks({ PUPR5FG5: "external" }));
    }),
);

it.effect(
  "locks nothing the Zotero database holds no fact for, and keeps a lock it cannot read again",
  () =>
    Effect.gen(function* () {
      const stack = yield* scopedStack;
      const unread = {
        ...afterWrite("PUPR5FG5", {}),
        key: "UNREAD23",
        sortIndex: "00000|002050|00170",
      };
      const { service, acquireRead } = yield* Effect.promise(() =>
        writable(
          stack,
          {
            children: () => annotationPage([...ROUGIER_ANNOTATIONS, unread]),
          },
          { external: ["PUPR5FG5"] },
        ),
      );

      const readResult = yield* service.read("RGRPDF24");
      const read = locksOf(readResult);
      expect(read.UNREAD23).toBeNull();
      expect(read.PUPR5FG5).toEqual({ reason: "external" });

      acquireRead.mockRejectedValue(new Error("database is locked"));
      const refreshed = yield* service.refresh("RGRPDF24");
      expect(refreshed?.source.kind).toBe("zotero-local-api");
      expect(locksOf(refreshed)).toEqual({
        ...expectedLocks({ PUPR5FG5: "external" }),
        UNREAD23: null,
      });
    }),
);

it.effect(
  "locks an Annotation Zotero imports from the PDF file while the Local API is the source",
  () =>
    Effect.gen(function* () {
      const stack = yield* scopedStack;
      const harness = yield* Effect.promise(() => writable(stack));
      const readResult = yield* harness.service.read("RGRPDF24");
      expect(locksOf(readResult)).toEqual(expectedLocks());

      yield* importFromPdf(harness, "PUPR5FG5");

      expect(
        locksOf((yield* harness.service.peek("RGRPDF24"))?.value ?? null),
      ).toEqual(expectedLocks({ PUPR5FG5: "external" }));
    }),
);

it.effect(
  "draws a lock the database moved while the list it gave is not published",
  () =>
    Effect.gen(function* () {
      const stack = yield* scopedStack;
      const zotero = zoteroLibrary();
      const { arrived, repository, service, client, prefEvents, dbEvents } =
        yield* Effect.promise(() => writable(stack, zotero.answers));
      yield* service.patchColor("PUPR5FG5", "#ff6666");
      yield* arrived;
      zotero.quit();
      const lost = yield* nextChangeOf(service);
      prefEvents.emit("resolved-changed");
      yield* lost;

      const drawn = yield* nextChangeOf(service);
      markExternal(client, "K3JRFLFQ");
      dbEvents.emit("changed");

      yield* drawn;
      const held = yield* Effect.promise(() => repository.read("RGRPDF24"));
      expect(held?.source.kind).toBe("zotero-db");
      expect(colorOf(held, "PUPR5FG5")).toBe("#ff6666");
      expect(locksOf(held)).toEqual(expectedLocks({ K3JRFLFQ: "external" }));
    }),
);

it.effect(
  "keeps the History Steps of an Annotation the lock refuses where they stand",
  () =>
    Effect.gen(function* () {
      const stack = yield* scopedStack;
      const zotero = zoteroLibrary();
      const harness = yield* Effect.promise(() =>
        writable(stack, zotero.answers),
      );
      const { arrived, service, requests } = harness;
      yield* service.openHistory("RGRPDF24");
      yield* service.patchColor("K3JRFLFQ", "#5fb236");
      yield* service.patchColor("K3JRFLFQ", "#2ea8e5");
      const undoResult = yield* service.undo("RGRPDF24");
      expect(undoResult).toMatchObject({
        kind: "stepped",
      });

      yield* arrived;
      yield* importFromPdf(harness, "K3JRFLFQ");
      const sent = requests.length;

      const lockedUndo = yield* service.undo("RGRPDF24");
      expect(lockedUndo).toEqual(LOCKED_STEP);
      const redoResult = yield* service.redo("RGRPDF24");
      expect(redoResult).toEqual(LOCKED_STEP);
      const canUndo = yield* service.canUndo("RGRPDF24");
      expect(canUndo).toBe(true);
      const canRedo = yield* service.canRedo("RGRPDF24");
      expect(canRedo).toBe(true);
      expect(zotero.at("K3JRFLFQ")?.color).toBe("#5fb236");
      expect(
        requests.slice(sent).filter(({ method }) => method !== "GET"),
      ).toEqual([]);
    }),
);

it.effect(
  "refuses the Text Edit step of an External Annotation with the Lock Reason, and the step stays",
  () =>
    Effect.gen(function* () {
      const stack = yield* scopedStack;
      const zotero = zoteroHolding("PUPR5FG5");
      const harness = yield* Effect.promise(() =>
        writable(stack, zotero.answers),
      );
      const { arrived, service, requests } = harness;
      yield* service.openHistory("RGRPDF24");
      yield* service.editTextField("comment", "PUPR5FG5", "Worth citing");
      yield* service.submitTextField("comment", "PUPR5FG5");
      const original = zotero.held?.text;
      yield* service.editTextField("text", "PUPR5FG5", "Identify your message");
      yield* service.submitTextField("text", "PUPR5FG5");
      const undoResult = yield* service.undo("RGRPDF24");
      expect(undoResult).toMatchObject({
        kind: "stepped",
      });
      yield* arrived;
      expect(zotero.held?.text).toBe(original);
      yield* service.editTextField(
        "comment",
        "PUPR5FG5",
        "typed before the import",
      );

      yield* importFromPdf(harness, "PUPR5FG5");
      const sent = requests.length;

      const canUndo = yield* service.canUndo("RGRPDF24");
      expect(canUndo).toBe(false);
      const undoWhileDrafting = yield* service.undo("RGRPDF24");
      expect(undoWhileDrafting).toEqual({ kind: "idle" });
      yield* service.discardTextDraft("comment", "PUPR5FG5");
      const canUndoAfterDiscard = yield* service.canUndo("RGRPDF24");
      expect(canUndoAfterDiscard).toBe(true);
      const lockedUndo = yield* service.undo("RGRPDF24");
      expect(lockedUndo).toEqual(LOCKED_STEP);
      const redoResult = yield* service.redo("RGRPDF24");
      expect(redoResult).toEqual(LOCKED_STEP);
      const canUndoWhileLocked = yield* service.canUndo("RGRPDF24");
      expect(canUndoWhileLocked).toBe(true);
      const canRedo = yield* service.canRedo("RGRPDF24");
      expect(canRedo).toBe(true);
      expect(zotero.held?.comment).toBe("Worth citing");
      expect(zotero.held?.text).toBe(original);
      expect(
        requests.slice(sent).filter(({ method }) => method !== "GET"),
      ).toEqual([]);
    }),
);

it.effect(
  "keeps the words that a lock finds, and opens no editor on it after them",
  () =>
    Effect.gen(function* () {
      const stack = yield* scopedStack;
      const zotero = zoteroLibrary();
      const harness = yield* Effect.promise(() =>
        writable(stack, zotero.answers),
      );
      const { service } = harness;
      yield* service.editTextField("comment", "PUPR5FG5", "typed before");

      zotero.quit();
      markExternal(harness.client, "PUPR5FG5");
      harness.dbEvents.emit("changed");
      yield* listUntil(
        service,
        "RGRPDF24",
        (shown) => locksOf(shown).PUPR5FG5 !== null,
      );
      yield* service.editTextField(
        "comment",
        "PUPR5FG5",
        "typed before and after",
      );
      const submitted = yield* service.submitTextField("comment", "PUPR5FG5");
      expect(submitted).toEqual({ kind: "idle" });
      expect((yield* recordIn(service, "PUPR5FG5")).comment).toBe(
        "typed before and after",
      );
      const opened = yield* service.editTextField("comment", "PUPR5FG5");
      expect(opened).toBeNull();
      const recolored = yield* service.patchColor("PUPR5FG5", "#ff6666");
      expect(recolored).toEqual(LOCKED);
    }),
);

it.effect(
  "keeps the question that stands when a lock appears, and gives no way to use the user's value",
  () =>
    Effect.gen(function* () {
      const stack = yield* scopedStack;
      const zotero = zoteroLibrary();
      const harness = yield* Effect.promise(() =>
        writable(stack, zotero.answers),
      );
      const { arrived, service } = harness;
      zotero.changeInZotero("PUPR5FG5", { color: "#5fb236" });
      yield* service.patchColor("PUPR5FG5", "#ff6666");
      yield* arrived;
      const conflict = yield* service.mutationFor("PUPR5FG5");
      expect(conflict).toMatchObject({
        kind: "conflict",
        conflict: { write: "color" },
      });

      yield* importFromPdf(harness, "PUPR5FG5");
      const mutation = yield* service.mutationFor("PUPR5FG5");
      expect(mutation).toEqual(conflict);
      const blocks = annotationBlocks({
        annotation: yield* recordIn(service, "PUPR5FG5"),
        capability: yield* service.capabilityFor("RGRPDF24"),
        now: NOW,
      });
      expect(conflictBlock(blocks, "color")).toMatchObject({
        source: "lock",
      });
    }),
);

// #endregion

// #region another user's annotations

const ME = 7;

const COLLEAGUE = 9;

const CREATED_BY = {
  PUPR5FG5: COLLEAGUE,
  C94NJNYG: COLLEAGUE,
  K3JRFLFQ: ME,
  FDRFQ7C2: ME,
  HRK7BG32: null,
  TYY6Z6ZF: 0,
} as const;

const BY_COLLEAGUE = {
  PUPR5FG5: "another-user",
  C94NJNYG: "another-user",
} as const;

const SYNCED: GroupLibrary = { createdBy: CREATED_BY, userID: ME };

it.effect(
  "blocks the first highlight in a read-only group until Zotero grants access",
  () =>
    Effect.gen(function* () {
      const stack = yield* scopedStack;
      const { client, service, disk } = yield* Effect.promise(() =>
        setup(
          stack,
          { children: () => annotationPage([]) },
          {
            key: REMEMBERED_KEY,
            group: SYNCED,
          },
        ),
      );
      client.sqlite.exec(
        "update libraries set editable = 0 where type = 'group'",
      );
      const held = yield* service.hold([GROUP_ATTACHMENT]);
      stack.use(held);
      yield* service.probe;
      yield* service.read(GROUP_ATTACHMENT);

      const access = yield* service.capabilityFor(GROUP_ATTACHMENT);
      expect(access).toEqual({
        kind: "read-only",
        reason: "library-read-only",
      });
      const highlight = yield* service.createAnnotation(
        GROUP_ATTACHMENT,
        DRAFT,
      );
      expect(highlight).toEqual({
        kind: "failed",
        failure: { kind: "library-read-only" },
      });
      expect(disk.records()).toEqual([]);

      client.sqlite.exec(
        "update libraries set editable = 1 where type = 'group'",
      );
      yield* service.refresh(GROUP_ATTACHMENT);
      const granted = yield* service.capabilityFor(GROUP_ATTACHMENT);
      expect(granted).toEqual({
        kind: "writable",
      });
    }),
);

const ANOTHER_USER_LOCKED = {
  kind: "failed",
  failure: { kind: "locked", reason: "another-user" },
} as const;

function inGroup(key: string): string {
  return `${key}g${GROUP_ID}`;
}

function groupLocks(list: AnnotationList | null) {
  return Object.fromEntries(
    list?.annotations.map(({ key, lock }) => [
      key.replace(`g${GROUP_ID}`, ""),
      lock,
    ]) ?? [],
  );
}

const groupWritable = Effect.fnUntraced(function* (
  stack: AsyncDisposableStack,
  group: GroupLibrary = SYNCED,
) {
  const harness = yield* Effect.promise(() =>
    setup(
      stack,
      {
        children: () =>
          annotationPage(
            ROUGIER_ANNOTATIONS.map((annotation) => ({
              ...annotation,
              groupID: GROUP_ID,
            })),
          ),
      },
      { key: REMEMBERED_KEY, group },
    ),
  );
  const holdResult = yield* harness.service.hold([GROUP_ATTACHMENT]);
  stack.use(holdResult);
  yield* switchServiceToLocalApi(harness.service, GROUP_ATTACHMENT);
  expect((yield* harness.service.read(GROUP_ATTACHMENT))?.source.kind).toBe(
    "zotero-local-api",
  );
  return harness;
});

it.effect(
  "locks another user's Annotation in a group library under the Zotero DB source",
  () =>
    Effect.gen(function* () {
      const stack = yield* scopedStack;
      const { service } = yield* Effect.promise(() =>
        setup(stack, undefined, { group: SYNCED }),
      );

      const list = yield* service.read(GROUP_ATTACHMENT);

      expect(list?.source.kind).toBe("zotero-db");
      expect(groupLocks(list)).toEqual(expectedLocks(BY_COLLEAGUE));
    }),
);

it.effect(
  "locks another user's Annotation under the Local API source, from the Zotero database",
  () =>
    Effect.gen(function* () {
      const stack = yield* scopedStack;
      const { service } = yield* groupWritable(stack);

      const list = yield* service.read(GROUP_ATTACHMENT);

      expect(groupLocks(list)).toEqual(expectedLocks(BY_COLLEAGUE));
    }),
);

it.effect(
  "locks nothing where the group item names no creator: no row, null, or 0",
  () =>
    Effect.gen(function* () {
      const stack = yield* scopedStack;
      const { service } = yield* Effect.promise(() =>
        setup(stack, undefined, { group: SYNCED }),
      );

      const readResult = yield* service.read(GROUP_ATTACHMENT);
      const locks = groupLocks(readResult);

      expect([locks["4PE492KU"], locks.HRK7BG32, locks.TYY6Z6ZF]).toEqual([
        null,
        null,
        null,
      ]);
      expect(locks.PUPR5FG5).toEqual({ reason: "another-user" });
    }),
);

it.effect(
  "locks nothing by creator for an Annotation the Zotero database does not hold yet",
  () =>
    Effect.gen(function* () {
      const stack = yield* scopedStack;
      const unread = {
        ...afterWrite("PUPR5FG5", {}),
        key: "UNREAD23",
        sortIndex: "00000|002050|00170",
      };
      const { service } = yield* Effect.promise(() =>
        setup(
          stack,
          {
            children: () =>
              annotationPage(
                [...ROUGIER_ANNOTATIONS, unread].map((annotation) => ({
                  ...annotation,
                  groupID: GROUP_ID,
                })),
              ),
          },
          { key: REMEMBERED_KEY, group: SYNCED },
        ),
      );
      const holdResult = yield* service.hold([GROUP_ATTACHMENT]);
      stack.use(holdResult);
      yield* switchServiceToLocalApi(service, GROUP_ATTACHMENT);

      const list = yield* service.read(GROUP_ATTACHMENT);

      expect(list?.source.kind).toBe("zotero-local-api");
      expect(groupLocks(list)).toEqual({
        ...expectedLocks(BY_COLLEAGUE),
        UNREAD23: null,
      });
    }),
);

it.effect("locks nothing where the database names no account user ID", () =>
  Effect.gen(function* () {
    const stack = yield* scopedStack;
    const { service } = yield* Effect.promise(() =>
      setup(stack, undefined, {
        group: { createdBy: CREATED_BY },
      }),
    );

    const readResult = yield* service.read(GROUP_ATTACHMENT);
    expect(groupLocks(readResult)).toEqual(expectedLocks());
  }),
);

it.effect(
  "keeps the known creator locks where the database cannot be read again",
  () =>
    Effect.gen(function* () {
      const stack = yield* scopedStack;
      const { service, requests, acquireRead } = yield* groupWritable(stack);

      acquireRead.mockRejectedValue(new Error("database is locked"));
      const refreshed = yield* service.refresh(GROUP_ATTACHMENT);

      expect(refreshed?.source.kind).toBe("zotero-local-api");
      expect(groupLocks(refreshed)).toEqual(expectedLocks(BY_COLLEAGUE));
      const sent = requests.length;
      const patchColorResult = yield* service.patchColor(
        inGroup("PUPR5FG5"),
        "#ff6666",
      );
      expect(patchColorResult).toEqual(ANOTHER_USER_LOCKED);
      expect(requests.slice(sent)).toEqual([]);
    }),
);

it.effect(
  "refuses an undo that deletes an Annotation, and keeps its step, once Zotero names another creator",
  () =>
    Effect.gen(function* () {
      const stack = yield* scopedStack;
      const zotero = zoteroLibrary(
        ROUGIER_ANNOTATIONS.map((annotation) => ({
          ...annotation,
          groupID: GROUP_ID,
        })),
      );
      const { arrived, service, client, dbEvents } = yield* Effect.promise(() =>
        setup(stack, zotero.answers, {
          key: REMEMBERED_KEY,
          group: SYNCED,
        }),
      );
      const holdResult = yield* service.hold([GROUP_ATTACHMENT]);
      stack.use(holdResult);
      yield* switchServiceToLocalApi(service, GROUP_ATTACHMENT);
      yield* service.read(GROUP_ATTACHMENT);
      yield* service.openHistory(GROUP_ATTACHMENT);
      const made = yield* service.createAnnotation(GROUP_ATTACHMENT, DRAFT);
      assert(made.kind === "created", "No annotation was made");
      const key = parseIndexedKey(made.annotationKey)!.key;
      yield* arrived;

      client.sqlite.exec(
        `insert into items (itemID, itemTypeID, dateAdded, dateModified, libraryID, key)
       values (80, 4, '2026-09-26 12:00:00', '2026-09-26 12:00:00', 2, '${key}');
     insert into itemAnnotations
       (itemID, parentItemID, type, text, comment, color, pageLabel, sortIndex, position, isExternal)
       select 80, parentItemID, type, text, comment, color, pageLabel, sortIndex, position, 0
         from itemAnnotations where itemID = 48;
     insert into groupItems (itemID, createdByUserID) values (80, ${COLLEAGUE});`,
      );
      dbEvents.emit("changed");
      const refreshed = yield* service.refresh(GROUP_ATTACHMENT);
      expect(groupLocks(refreshed)[key]).toEqual({
        reason: "another-user",
      });

      const undoResult = yield* service.undo(GROUP_ATTACHMENT);
      expect(undoResult).toEqual({ kind: "locked", reason: "another-user" });
      const canUndo = yield* service.canUndo(GROUP_ATTACHMENT);
      expect(canUndo).toBe(true);
      expect(zotero.at(key)).toBeDefined();
    }),
);

// #endregion
