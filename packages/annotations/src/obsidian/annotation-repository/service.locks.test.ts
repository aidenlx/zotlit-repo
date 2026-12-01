import type { GroupLibrary } from "#__fixtures__/annotation-repository.ts";
import { it } from "@effect/vitest";
import { Effect } from "effect";
import { assert, expect } from "vitest";

import * as m from "@zotlit/plugin-messages/messages.ts";
import {
  annotationItem,
  annotationPage,
  freshnessSignal,
  rootOk,
  ROUGIER_ANNOTATIONS,
  SERVER_ID,
  staleVersion,
  unreachable,
  writeAccepted,
} from "@zotlit/plugin-services/obsidian/zotero-local-api/__fixtures__.ts";

import type {
  AnnotationList,
  AnnotationRecord,
  AnnotationRepository,
  LockReason,
} from "./service.ts";

import {
  collect,
  afterWrite,
  GROUP_ATTACHMENT,
  GROUP_ID,
  markExternal,
  NOW,
  nextChangeOf,
  switchServiceToLocalApi,
  REMEMBERED_KEY,
  scopedStack,
  setup,
  writable,
  zoteroLibrary,
  READING_ORDER,
  DATABASE_SOURCE,
  colorOf,
  zoteroHolding,
  moved,
} from "#__fixtures__/annotation-repository.ts";
import {
  annotationBlocks,
  capabilityBlock,
  cardControls,
  fieldEditorControls,
  heldTagDraft,
  heldTextDraft,
} from "#obsidian/annot-view/card-controls.ts";

// #region annotation locks

const LOCKED = {
  kind: "failed",
  failure: { kind: "locked", reason: "external" },
} as const;

const LOCKED_STEP = { kind: "locked", reason: "external" } as const;

const EXTERNAL_BLOCK = {
  reason: m.annot_view_lock_external(),
  action: null,
  source: "lock",
} as const;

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
  const changed = yield* nextChangeOf(harness.service);
  markExternal(harness.client, key);
  harness.dbEvents.emit("changed");
  yield* changed;
  const list = yield* harness.service.read("RGRPDF24");
  expect(list?.source.kind).toBe("zotero-local-api");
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
          { children: () => annotationPage([...ROUGIER_ANNOTATIONS, unread]) },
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
  "refuses every verb on an External Annotation before any request",
  () =>
    Effect.gen(function* () {
      const stack = yield* scopedStack;
      const { service, requests } = yield* Effect.promise(() =>
        writable(stack, {}, { external: ["PUPR5FG5"] }),
      );
      const sent = requests.length;
      const drawn: string[] = [];
      yield* collect(service.annotationsChanged, (key) =>
        Effect.sync(() => drawn.push(key)),
      );

      const outcomes = [
        yield* service.patchColor("PUPR5FG5", "#ff6666"),
        yield* service.patchComment("PUPR5FG5", "Worth citing"),
        yield* service.patchGeometry("PUPR5FG5", moved("PUPR5FG5"), "pointer"),
        yield* service.deleteAnnotation("PUPR5FG5"),
      ];

      expect(outcomes).toEqual([LOCKED, LOCKED, LOCKED, LOCKED]);
      const editTextFieldResult = yield* service.editTextField(
        "comment",
        "PUPR5FG5",
        "typed",
      );
      expect(editTextFieldResult).toBeNull();
      const editTextFieldResult2 = yield* service.editTextField(
        "text",
        "PUPR5FG5",
      );
      expect(editTextFieldResult2).toBeNull();
      const editTagsResult = yield* service.editTags("PUPR5FG5", ["review"]);
      expect(editTagsResult).toBeNull();
      expect(requests.slice(sent)).toEqual([]);
      expect(drawn).toEqual([]);
      const mutation = yield* service.mutationFor("PUPR5FG5");
      expect(mutation).toEqual({ kind: "idle" });
    }),
);

it.effect(
  "holds the drafts open when the lock appears, and sends none of them",
  () =>
    Effect.gen(function* () {
      const stack = yield* scopedStack;
      const harness = yield* Effect.promise(() => writable(stack));
      const { service, requests, adjustLayerClock } = harness;
      yield* service.editTextField(
        "comment",
        "PUPR5FG5",
        "typed before the import",
      );
      yield* service.editTextField("text", "PUPR5FG5", "Identify your message");
      yield* service.editTags("PUPR5FG5", ["review"]);
      const sent = requests.length;

      yield* importFromPdf(harness, "PUPR5FG5");
      yield* adjustLayerClock("30 seconds");

      const submitTextFieldResult = yield* service.submitTextField(
        "comment",
        "PUPR5FG5",
      );
      expect(submitTextFieldResult).toEqual(LOCKED);
      const submitTextFieldResult2 = yield* service.submitTextField(
        "text",
        "PUPR5FG5",
      );
      expect(submitTextFieldResult2).toEqual(LOCKED);
      const retryTextDraftResult = yield* service.retryTextDraft(
        "comment",
        "PUPR5FG5",
      );
      expect(retryTextDraftResult).toEqual(LOCKED);
      const submitTagsResult = yield* service.submitTags("PUPR5FG5");
      expect(submitTagsResult).toEqual(LOCKED);
      yield* service.editTextField(
        "comment",
        "PUPR5FG5",
        "typed after the import",
      );
      expect(
        requests.slice(sent).filter(({ method }) => method !== "GET"),
      ).toEqual([]);

      const blocks = annotationBlocks({
        annotation: yield* recordIn(service, "PUPR5FG5"),
        capability: yield* service.capabilityFor("RGRPDF24"),
        now: NOW,
      });
      const comment = yield* service.textDraftFor("comment", "PUPR5FG5");
      expect(comment?.text).toBe("typed before the import");
      expect(fieldEditorControls(blocks.comment, comment, NOW)).toMatchObject({
        readOnly: true,
        hint: m.annot_view_lock_external(),
      });
      const textDraft = yield* service.textDraftFor("text", "PUPR5FG5");
      const held = heldTextDraft("text", textDraft, {
        block: blocks.text,
        now: NOW,
      });
      expect(held).toMatchObject({
        text: "Identify your message",
        reason: m.annot_view_lock_external(),
      });
      expect(held?.actions.map(({ kind }) => kind)).toEqual(["discard"]);
      const tagDraft = yield* service.tagDraftFor("PUPR5FG5");
      const tags = heldTagDraft(blocks.tags, tagDraft, NOW);
      expect(tags).toMatchObject({
        names: ["review"],
        reason: m.annot_view_lock_external(),
      });
      expect(tags?.actions.map(({ kind }) => kind)).toEqual(["discard"]);
    }),
);

it.effect(
  "keeps a Write Conflict that stands when the lock appears, and sends no Apply again",
  () =>
    Effect.gen(function* () {
      const stack = yield* scopedStack;
      const harness = yield* Effect.promise(() =>
        writable(stack, {
          write: () => staleVersion(),
          item: () =>
            annotationItem(afterWrite("PUPR5FG5", { color: "#5fb236" })),
        }),
      );
      const { service, requests } = harness;
      const conflict = yield* service.patchColor("PUPR5FG5", "#ff6666");
      expect(conflict.kind).toBe("conflict");

      yield* importFromPdf(harness, "PUPR5FG5");
      const sent = requests.length;

      const retryWriteResult = yield* service.retryWrite("PUPR5FG5");
      expect(retryWriteResult).toEqual(LOCKED);
      const mutation = yield* service.mutationFor("PUPR5FG5");
      expect(mutation).toEqual(conflict);
      expect(
        requests.slice(sent).filter(({ method }) => method !== "GET"),
      ).toEqual([]);
    }),
);

it.effect(
  "draws a lock the database moved while the list it gave is not published",
  () =>
    Effect.gen(function* () {
      const stack = yield* scopedStack;
      let answering = true;
      const { repository, service, client, serverEvents, dbEvents } =
        yield* Effect.promise(() =>
          writable(stack, {
            root: () => (answering ? rootOk() : unreachable()),
            write: () => writeAccepted(38),
            item: () =>
              annotationItem(afterWrite("PUPR5FG5", { color: "#ff6666" })),
          }),
        );
      yield* service.patchColor("PUPR5FG5", "#ff6666");
      answering = false;
      const lost = yield* nextChangeOf(service);
      freshnessSignal(serverEvents);
      yield* lost;

      const drawn = yield* nextChangeOf(service);
      markExternal(client, "K3JRFLFQ");
      dbEvents.emit("changed");

      yield* drawn;
      const held = yield* Effect.promise(() => repository.read("RGRPDF24"));
      expect(held?.source.kind).toBe("zotero-local-api");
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
      const { service, requests } = harness;
      yield* service.openHistory("RGRPDF24");
      yield* service.patchColor("K3JRFLFQ", "#5fb236");
      yield* service.patchColor("K3JRFLFQ", "#2ea8e5");
      const undoResult = yield* service.undo("RGRPDF24");
      expect(undoResult).toMatchObject({
        kind: "stepped",
      });

      yield* importFromPdf(harness, "K3JRFLFQ");
      const sent = requests.length;

      const undoResult2 = yield* service.undo("RGRPDF24");
      expect(undoResult2).toEqual(LOCKED_STEP);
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
      const { service, requests } = harness;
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
      const undoResult2 = yield* service.undo("RGRPDF24");
      expect(undoResult2).toEqual({ kind: "idle" });
      yield* service.discardTextDraft("comment", "PUPR5FG5");
      const canUndo2 = yield* service.canUndo("RGRPDF24");
      expect(canUndo2).toBe(true);
      const undoResult3 = yield* service.undo("RGRPDF24");
      expect(undoResult3).toEqual(LOCKED_STEP);
      const redoResult = yield* service.redo("RGRPDF24");
      expect(redoResult).toEqual(LOCKED_STEP);
      const canUndo3 = yield* service.canUndo("RGRPDF24");
      expect(canUndo3).toBe(true);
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
  "refuses a group recolour with one External Annotation whole, and sends nothing",
  () =>
    Effect.gen(function* () {
      const stack = yield* scopedStack;
      const zotero = zoteroLibrary();
      const { service, requests } = yield* Effect.promise(() =>
        writable(stack, zotero.answers, {
          external: ["K3JRFLFQ"],
        }),
      );
      yield* service.openHistory("RGRPDF24");
      const keys = ["PUPR5FG5", "K3JRFLFQ", "C94NJNYG"];
      const before = keys.map((key) => zotero.at(key)?.color);
      const sent = requests.length;

      const patchColorsResult = yield* service.patchColors(keys, "#5fb236");
      expect(patchColorsResult).toEqual([
        { kind: "idle" },
        LOCKED,
        { kind: "idle" },
      ]);
      expect(requests.slice(sent)).toEqual([]);
      expect(keys.map((key) => zotero.at(key)?.color)).toEqual(before);
      const canUndo = yield* service.canUndo("RGRPDF24");
      expect(canUndo).toBe(false);
    }),
);

it.effect(
  "refuses a group delete with one External Annotation whole, and keeps the drafts of the others",
  () =>
    Effect.gen(function* () {
      const stack = yield* scopedStack;
      const zotero = zoteroLibrary();
      const { service, requests } = yield* Effect.promise(() =>
        writable(stack, zotero.answers, {
          external: ["K3JRFLFQ"],
        }),
      );
      yield* service.openHistory("RGRPDF24");
      yield* service.editTextField("comment", "HRK7BG32", "Worth citing");
      const sent = requests.length;

      const deleteAnnotationsResult = yield* service.deleteAnnotations([
        "HRK7BG32",
        "K3JRFLFQ",
      ]);
      expect(deleteAnnotationsResult).toEqual([{ kind: "idle" }, LOCKED]);
      expect(requests.slice(sent)).toEqual([]);
      expect(zotero.at("HRK7BG32")).not.toBeNull();
      expect(zotero.at("K3JRFLFQ")).not.toBeNull();
      expect((yield* service.textDraftFor("comment", "HRK7BG32"))?.text).toBe(
        "Worth citing",
      );
    }),
);

it.effect(
  "dims every verb of an External Annotation with the Lock Reason, and none of its neighbour's",
  () =>
    Effect.gen(function* () {
      const stack = yield* scopedStack;
      const { service } = yield* Effect.promise(() =>
        writable(stack, {}, { external: ["PUPR5FG5"] }),
      );
      const controls = (key: string) =>
        Effect.gen(function* () {
          const annotation = yield* recordIn(service, key);
          return cardControls({
            blocks: annotationBlocks({
              annotation,
              capability: yield* service.capabilityFor("RGRPDF24"),
              now: NOW,
            }),
            mutation: yield* service.mutationFor(key),
            hasTags: annotation.tags.length > 0,
            type: annotation.type,
          });
        });

      const locked = { disabled: false, blocked: EXTERNAL_BLOCK };
      const controlsResult = yield* controls("PUPR5FG5");
      expect(controlsResult).toMatchObject({
        color: locked,
        comment: locked,
        tags: locked,
        text: locked,
        delete: locked,
      });
      const free = { disabled: false, blocked: null };
      const controlsResult2 = yield* controls("K3JRFLFQ");
      expect(controlsResult2).toMatchObject({
        color: free,
        comment: free,
        tags: free,
        text: free,
        delete: free,
      });
    }),
);

it.effect(
  "gives the Editing Capability's reason where it refuses an External Annotation too",
  () =>
    Effect.gen(function* () {
      const stack = yield* scopedStack;
      const { service, requests } = yield* Effect.promise(() =>
        writable(stack, {}, { key: undefined, external: ["PUPR5FG5"] }),
      );
      const sent = requests.length;
      const capability = yield* service.capabilityFor("RGRPDF24");

      const blocks = annotationBlocks({
        annotation: yield* recordIn(service, "PUPR5FG5"),
        capability,
        now: NOW,
      });

      const allow = capabilityBlock(capability, NOW);
      expect(allow?.action).toBe("allow-editing");
      expect(blocks).toEqual({
        color: allow,
        comment: allow,
        tags: allow,
        text: allow,
        delete: allow,
      });
      const patchColorResult = yield* service.patchColor("PUPR5FG5", "#ff6666");
      expect(patchColorResult).toEqual({
        kind: "failed",
        failure: { kind: "unauthorized" },
      });
      expect(requests.slice(sent)).toEqual([]);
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

const ANOTHER_USER_LOCKED = {
  kind: "failed",
  failure: { kind: "locked", reason: "another-user" },
} as const;

const ANOTHER_USER_BLOCK = {
  reason: m.annot_view_lock_another_user(),
  action: null,
  source: "lock",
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
      const announced = yield* nextChangeOf(service);
      yield* service.read(GROUP_ATTACHMENT);
      yield* announced;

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
  "refuses every edit of another user's Annotation before any request, and sends its delete",
  () =>
    Effect.gen(function* () {
      const stack = yield* scopedStack;
      const { service, requests } = yield* groupWritable(stack);
      const key = inGroup("PUPR5FG5");
      const sent = requests.length;

      const outcomes = [
        yield* service.patchColor(key, "#ff6666"),
        yield* service.patchComment(key, "Worth citing"),
        yield* service.patchGeometry(key, moved("PUPR5FG5"), "pointer"),
      ];

      expect(outcomes).toEqual([
        ANOTHER_USER_LOCKED,
        ANOTHER_USER_LOCKED,
        ANOTHER_USER_LOCKED,
      ]);
      const editTextFieldResult = yield* service.editTextField(
        "comment",
        key,
        "typed",
      );
      expect(editTextFieldResult).toBeNull();
      const editTextFieldResult2 = yield* service.editTextField("text", key);
      expect(editTextFieldResult2).toBeNull();
      const editTagsResult = yield* service.editTags(key, ["review"]);
      expect(editTagsResult).toBeNull();
      expect(requests.slice(sent)).toEqual([]);

      const deleteAnnotationResult = yield* service.deleteAnnotation(key);
      expect(deleteAnnotationResult).toEqual({ kind: "idle" });
      const [erase] = requests.slice(sent);
      expect([erase?.method, erase?.url.pathname]).toEqual([
        "DELETE",
        `/api/groups/${GROUP_ID}/items/PUPR5FG5`,
      ]);
    }),
);

it.effect(
  "refuses the held drafts of an Annotation once the account's first sync names another creator",
  () =>
    Effect.gen(function* () {
      const stack = yield* scopedStack;
      const harness = yield* groupWritable(stack, { createdBy: CREATED_BY });
      const { repository, service, requests, client, dbEvents } = harness;
      const key = inGroup("PUPR5FG5");
      yield* service.editTextField("comment", key, "typed before the sync");
      yield* service.editTextField("text", key, "Identify your message");
      yield* service.editTags(key, ["review"]);
      const sent = requests.length;

      const synced = yield* nextChangeOf(service);
      client.$client.exec(
        `insert into settings (setting, key, value) values ('account', 'userID', ${ME});`,
      );
      dbEvents.emit("changed");
      yield* synced;
      const list = yield* Effect.promise(() =>
        repository.read(GROUP_ATTACHMENT),
      );
      expect(groupLocks(list).PUPR5FG5).toEqual({
        reason: "another-user",
      });

      const submitTextFieldResult = yield* service.submitTextField(
        "comment",
        key,
      );
      expect(submitTextFieldResult).toEqual(ANOTHER_USER_LOCKED);
      const submitTextFieldResult2 = yield* service.submitTextField(
        "text",
        key,
      );
      expect(submitTextFieldResult2).toEqual(ANOTHER_USER_LOCKED);
      const retryTextDraftResult = yield* service.retryTextDraft(
        "comment",
        key,
      );
      expect(retryTextDraftResult).toEqual(ANOTHER_USER_LOCKED);
      const submitTagsResult = yield* service.submitTags(key);
      expect(submitTagsResult).toEqual(ANOTHER_USER_LOCKED);
      expect(
        requests.slice(sent).filter(({ method }) => method !== "GET"),
      ).toEqual([]);
    }),
);

it.effect(
  "sends a group delete over another user's Annotations, and one undo puts them back unlocked",
  () =>
    Effect.gen(function* () {
      const stack = yield* scopedStack;
      const zotero = zoteroLibrary(
        ROUGIER_ANNOTATIONS.map((annotation) => ({
          ...annotation,
          groupID: GROUP_ID,
        })),
      );
      const { service, requests, client, dbEvents } = yield* Effect.promise(
        () =>
          setup(stack, zotero.answers, {
            key: REMEMBERED_KEY,
            group: SYNCED,
          }),
      );
      const holdResult = yield* service.hold([GROUP_ATTACHMENT]);
      stack.use(holdResult);
      yield* switchServiceToLocalApi(service, GROUP_ATTACHMENT);
      expect((yield* service.read(GROUP_ATTACHMENT))?.source.kind).toBe(
        "zotero-local-api",
      );
      yield* service.openHistory(GROUP_ATTACHMENT);
      const sent = requests.length;

      const deleteAnnotationsResult = yield* service.deleteAnnotations([
        inGroup("PUPR5FG5"),
        inGroup("C94NJNYG"),
      ]);
      expect(deleteAnnotationsResult).toEqual([
        { kind: "idle" },
        { kind: "idle" },
      ]);
      expect(
        requests
          .slice(sent)
          .filter(({ method }) => method === "DELETE")
          .map(({ url }) => url.pathname),
      ).toEqual([
        `/api/groups/${GROUP_ID}/items/PUPR5FG5`,
        `/api/groups/${GROUP_ID}/items/C94NJNYG`,
      ]);

      const undoResult = yield* service.undo(GROUP_ATTACHMENT);
      expect(undoResult).toMatchObject({
        kind: "stepped",
        restoredAsCreator: { count: 2 },
      });
      client.$client.exec(
        `insert into items (itemID, itemTypeID, dateAdded, dateModified, libraryID, key)
       values (80, 4, '2026-09-26 12:00:00', '2026-09-26 12:00:00', 2, 'MADE2345'),
              (81, 4, '2026-09-26 12:00:00', '2026-09-26 12:00:00', 2, 'MADE2346');
     insert into itemAnnotations
       (itemID, parentItemID, type, text, comment, color, pageLabel, sortIndex, position, isExternal)
       select 80, parentItemID, type, text, comment, color, pageLabel, sortIndex, position, 0
         from itemAnnotations where itemID = 48;
     insert into itemAnnotations
       (itemID, parentItemID, type, text, comment, color, pageLabel, sortIndex, position, isExternal)
       select 81, parentItemID, type, text, comment, color, pageLabel, sortIndex, position, 0
         from itemAnnotations where itemID = 52;
     insert into groupItems (itemID, createdByUserID) values (80, ${ME}), (81, ${ME});`,
      );
      dbEvents.emit("changed");
      const refreshResult = yield* service.refresh(GROUP_ATTACHMENT);
      const restored = groupLocks(refreshResult);
      expect([restored.MADE2345, restored.MADE2346]).toEqual([null, null]);
    }),
);

const groupHistory = Effect.fnUntraced(function* (stack: AsyncDisposableStack) {
  const zotero = zoteroLibrary(
    ROUGIER_ANNOTATIONS.map((annotation) => ({
      ...annotation,
      groupID: GROUP_ID,
    })),
  );
  const { service } = yield* Effect.promise(() =>
    setup(stack, zotero.answers, {
      key: REMEMBERED_KEY,
      group: SYNCED,
    }),
  );
  const holdResult = yield* service.hold([GROUP_ATTACHMENT]);
  stack.use(holdResult);
  yield* switchServiceToLocalApi(service, GROUP_ATTACHMENT);
  expect((yield* service.read(GROUP_ATTACHMENT))?.source.kind).toBe(
    "zotero-local-api",
  );
  yield* service.openHistory(GROUP_ATTACHMENT);
  return service;
});

it.effect(
  "counts only another user's Annotations as restored with the user as creator",
  () =>
    Effect.gen(function* () {
      const stack = yield* scopedStack;
      const service = yield* groupHistory(stack);

      const deleteAnnotationsResult = yield* service.deleteAnnotations([
        inGroup("PUPR5FG5"),
        inGroup("K3JRFLFQ"),
        inGroup("FDRFQ7C2"),
      ]);
      expect(deleteAnnotationsResult).toEqual([
        { kind: "idle" },
        { kind: "idle" },
        { kind: "idle" },
      ]);

      const undoResult = yield* service.undo(GROUP_ATTACHMENT);
      expect(undoResult).toMatchObject({
        kind: "stepped",
        restoredAsCreator: { count: 1 },
      });
    }),
);

it.effect(
  "says nothing of the creator on the undo of a delete of the user's own group Annotation",
  () =>
    Effect.gen(function* () {
      const stack = yield* scopedStack;
      const service = yield* groupHistory(stack);

      const deleteAnnotationResult = yield* service.deleteAnnotation(
        inGroup("K3JRFLFQ"),
      );
      expect(deleteAnnotationResult).toEqual({
        kind: "idle",
      });

      const undoResult = yield* service.undo(GROUP_ATTACHMENT);
      expect(undoResult).toEqual({
        kind: "stepped",
        annotationKey: inGroup("MADE2345"),
      });
    }),
);

it.effect(
  "says nothing of the creator on the undo of a delete in the Personal Library",
  () =>
    Effect.gen(function* () {
      const stack = yield* scopedStack;
      const zotero = zoteroLibrary();
      const { service } = yield* Effect.promise(() =>
        writable(stack, zotero.answers),
      );
      yield* service.openHistory("RGRPDF24");

      const deleteAnnotationResult =
        yield* service.deleteAnnotation("HRK7BG32");
      expect(deleteAnnotationResult).toEqual({
        kind: "idle",
      });

      const undoResult = yield* service.undo("RGRPDF24");
      expect(undoResult).toEqual({
        kind: "stepped",
        annotationKey: "MADE2345",
      });
    }),
);

it.effect(
  "dims the edits of another user's Annotation and leaves its delete, and none of the user's own",
  () =>
    Effect.gen(function* () {
      const stack = yield* scopedStack;
      const { service } = yield* groupWritable(stack);
      const controls = (key: string) =>
        Effect.gen(function* () {
          const annotation = (yield* service.peek(
            GROUP_ATTACHMENT,
          ))?.value.annotations.find((record) => record.key === inGroup(key));
          assert(annotation, `No record ${key}`);
          return cardControls({
            blocks: annotationBlocks({
              annotation,
              capability: yield* service.capabilityFor(GROUP_ATTACHMENT),
              now: NOW,
            }),
            mutation: yield* service.mutationFor(annotation.key),
            hasTags: annotation.tags.length > 0,
            type: annotation.type,
          });
        });

      const locked = { disabled: false, blocked: ANOTHER_USER_BLOCK };
      const free = { disabled: false, blocked: null };
      const controlsResult = yield* controls("PUPR5FG5");
      expect(controlsResult).toMatchObject({
        color: locked,
        comment: locked,
        tags: locked,
        text: locked,
        delete: free,
      });
      const controlsResult2 = yield* controls("K3JRFLFQ");
      expect(controlsResult2).toMatchObject({
        color: free,
        comment: free,
        tags: free,
        text: free,
        delete: free,
      });
    }),
);

// #endregion
