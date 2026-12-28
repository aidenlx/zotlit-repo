import { it } from "@effect/vitest";
import { Deferred, Effect, Exit, Fiber } from "effect";
import { expect, vi } from "vitest";

import { forwardLogRecords } from "@zotlit/plugin-kernel/__fixtures__/log-capture.ts";
import { AbortError } from "@zotlit/plugin-kernel/abort-error.ts";
import {
  annotationItem,
  annotationPage,
  authorized,
  keyRejected,
  rootOk,
  ROUGIER_ANNOTATIONS,
  SERVER_ID,
  staleVersion,
  unreachable,
  createRefused,
  patchedItemGone,
  writeAccepted,
} from "@zotlit/plugin-services/obsidian/zotero-local-api/__fixtures__.ts";
import type { ZoteroRequest } from "@zotlit/plugin-services/obsidian/zotero-local-api/__fixtures__.ts";

import type { DraftField } from "./core/model.ts";
import type { AnnotationList, AnnotationRepository } from "./service.ts";

import {
  afterWrite,
  NOW,
  nextChangeOf,
  REMEMBERED_KEY,
  setup,
  switchServiceToLocalApi,
  writable,
  zoteroLibrary,
  colorOf,
  collect,
  draftUntil,
  settledDraft,
  scopedStack,
  sentBody,
  zoteroTagging,
  TAGGED,
} from "#__fixtures__/annotation-repository.ts";
import {
  capabilityBlock,
  capabilityBlocks,
  cardControls,
  fieldEditorControls,
  editingBlockedReason,
} from "#obsidian/annot-view/card-controls.ts";

const firstAnnotation = Effect.fnUntraced(function* (
  service: AnnotationRepository["Service"],
  flag: "hidden" | "unsent",
) {
  const found = yield* Deferred.make<string>();
  yield* collect(service.annotationChanged, (key) =>
    service
      .annotationState(key)
      .pipe(
        Effect.andThen((state) =>
          (flag === "hidden" ? state.hidden : state.unsent !== null)
            ? Deferred.succeed(found, key)
            : Effect.void,
        ),
      ),
  );
  return found;
});

const DELETED_IN_ZOTERO = {
  unsent: { kind: "deleted-in-zotero", onlyCopy: true, mayHaveArrived: false },
  mutation: { kind: "idle" },
  gone: false,
};

const shownRecord = (service: AnnotationRepository["Service"], key: string) =>
  Effect.map(service.peek("RGRPDF24"), (held) =>
    held?.value.annotations.find((record) => record.key === key),
  );

const writesSince = (requests: readonly ZoteroRequest[], sent: number) =>
  requests.slice(sent).filter(({ method }) => method !== "GET");

function sends() {
  const values: string[] = [];
  const waiters: { count: number; reached: () => void }[] = [];
  return {
    values,
    push(value: string) {
      values.push(value);
      for (const waiter of waiters)
        if (values.length >= waiter.count) waiter.reached();
    },
    reached: (count: number) =>
      Effect.promise(() => {
        const { promise, resolve } = Promise.withResolvers<void>();
        waiters.push({ count, reached: resolve });
        if (values.length >= count) resolve();
        return promise;
      }),
  };
}

it.effect(
  "names comment drafts by Zotero database as well as Annotation key",
  () =>
    Effect.gen(function* () {
      const stack = yield* scopedStack;
      let serverID = SERVER_ID;
      const { service, prefEvents } = yield* Effect.promise(() =>
        setup(
          stack,
          {
            root: () => rootOk({ "Zotero-Server-ID": serverID }),
            children: () => annotationPage(ROUGIER_ANNOTATIONS, { serverID }),
          },
          { key: REMEMBERED_KEY },
        ),
      );
      const holdResult = yield* service.hold(["RGRPDF24"]);
      stack.use(holdResult);
      yield* switchServiceToLocalApi(service);
      yield* service.read("RGRPDF24");
      yield* service.editTextField("comment", "PUPR5FG5", "First database");

      serverID = "Zzzz11119999";
      prefEvents.emit("resolved-changed");
      yield* service.probe;
      yield* service.read("RGRPDF24");
      const textDraft = yield* service.textDraftFor("comment", "PUPR5FG5");
      expect(textDraft).toBeNull();

      serverID = SERVER_ID;
      prefEvents.emit("resolved-changed");
      yield* service.probe;
      yield* service.read("RGRPDF24");
      expect((yield* service.textDraftFor("comment", "PUPR5FG5"))?.text).toBe(
        "First database",
      );
    }),
);

it.effect(
  "announces a write and a draft on one Annotation through one signal",
  () =>
    Effect.gen(function* () {
      const stack = yield* scopedStack;
      const zotero = zoteroLibrary();
      const { service } = yield* Effect.promise(() =>
        writable(stack, zotero.answers),
      );
      const seen: { mutation: string; comment: string | null }[] = [];
      yield* collect(service.annotationChanged, (key) =>
        service.annotationState(key).pipe(
          Effect.map((state) =>
            seen.push({
              mutation: state.mutation.kind,
              comment: state.textDrafts.comment?.text ?? null,
            }),
          ),
        ),
      );
      const release = zotero.holdWrites();

      const saving = yield* Effect.forkChild(
        service.patchColor("PUPR5FG5", "#ff6666"),
        { startImmediately: true },
      );
      yield* service.editTextField("comment", "PUPR5FG5", "Worth citing");
      release();
      yield* Fiber.join(saving);

      expect(seen[0]).toEqual({ mutation: "pending", comment: null });
      expect(seen).toContainEqual({
        mutation: "pending",
        comment: "Worth citing",
      });
      expect(seen.at(-1)).toEqual({
        mutation: "idle",
        comment: "Worth citing",
      });
    }),
);

it.effect(
  "announces every Annotation a complete read finds gone, when no editor is open and no unsaved words are on it",
  () =>
    Effect.gen(function* () {
      const stack = yield* scopedStack;
      const zotero = zoteroLibrary();
      const { service } = yield* Effect.promise(() =>
        writable(stack, zotero.answers),
      );
      const { comment = "", tags = [] } = zotero.at("K3JRFLFQ")!;
      yield* service.editTextField("comment", "K3JRFLFQ", comment);
      yield* service.editTags("K3JRFLFQ", tags.map(String));
      const announced: string[] = [];
      yield* collect(service.annotationChanged, (key) =>
        service
          .annotationState(key)
          .pipe(Effect.map(({ gone }) => gone && announced.push(key))),
      );

      zotero.eraseInZotero("PUPR5FG5");
      zotero.eraseInZotero("K3JRFLFQ");
      yield* service.refresh("RGRPDF24");

      expect(new Set(announced)).toEqual(new Set(["K3JRFLFQ", "PUPR5FG5"]));
      const annotationState = yield* service.annotationState("K3JRFLFQ");
      expect(annotationState).toMatchObject({
        gone: true,
        unsent: null,
        textDrafts: { comment: null, text: null },
        tagDraft: null,
      });
      const shown = yield* shownRecord(service, "K3JRFLFQ");
      expect(shown).toBeUndefined();
      expect((yield* service.annotationState("FDRFQ7C2")).gone).toBe(false);

      zotero.restoreInZotero("PUPR5FG5");
      yield* service.refresh("RGRPDF24");
      expect((yield* service.annotationState("PUPR5FG5")).gone).toBe(false);
    }),
);

it.effect.each(["comment", "tags"] as const)(
  "starts a %s draft while the database refresh is being read",
  (field) =>
    Effect.gen(function* () {
      const stack = yield* scopedStack;
      const { service, acquireRead, dbEvents } = yield* Effect.promise(() =>
        writable(stack),
      );
      const resume = Promise.withResolvers<void>();
      const entered = Promise.withResolvers<void>();
      const acquire = acquireRead.getMockImplementation()!;
      acquireRead.mockImplementation(async () => {
        entered.resolve();
        await resume.promise;
        return acquire();
      });
      try {
        dbEvents.emit("changed");
        yield* Effect.promise(() => entered.promise);
        const draft =
          field === "tags"
            ? yield* service.editTags("PUPR5FG5")
            : yield* service.editTextField(field, "PUPR5FG5");
        expect(draft).not.toBeNull();
        expect((yield* service.capabilityFor("RGRPDF24")).kind).toBe(
          "writable",
        );
      } finally {
        resume.resolve();
        yield* service.read("RGRPDF24");
      }
    }),
);

it.effect(
  "edits and saves the published Annotation after its query cache is collected",
  () =>
    Effect.gen(function* () {
      const stack = yield* scopedStack;
      const { service, queryClient } = yield* Effect.promise(() =>
        writable(stack, {
          write: () => writeAccepted(42),
          item: () =>
            annotationItem(
              afterWrite("PUPR5FG5", { comment: "Recovered", version: 42 }),
            ),
        }),
      );
      queryClient.client.removeQueries();
      expect(
        (yield* service.peek("RGRPDF24"))?.value.annotations.map(
          ({ key }) => key,
        ),
      ).toContain("PUPR5FG5");
      const editTextFieldResult = yield* service.editTextField(
        "comment",
        "PUPR5FG5",
      );
      expect(editTextFieldResult).not.toBeNull();
      const patchCommentResult = yield* service.patchComment(
        "PUPR5FG5",
        "Recovered",
      );
      expect(patchCommentResult).toEqual({
        kind: "idle",
      });
    }),
);

it.effect("says a database switch hid an Annotation's drafts", () =>
  Effect.gen(function* () {
    const stack = yield* scopedStack;
    let serverID = SERVER_ID;
    let answering = true;
    const { service, client, dbEvents, prefEvents } = yield* Effect.promise(
      () =>
        writable(stack, {
          root: () =>
            answering
              ? rootOk({ "Zotero-Server-ID": serverID })
              : unreachable(),
          children: () => annotationPage(ROUGIER_ANNOTATIONS, { serverID }),
        }),
    );
    yield* service.editTextField("comment", "PUPR5FG5", "First database");
    yield* service.editTags("PUPR5FG5", ["figure"]);
    expect((yield* service.annotationState("PUPR5FG5")).hidden).toBe(false);

    answering = false;
    const lost = yield* nextChangeOf(service);
    prefEvents.emit("resolved-changed");
    yield* lost;
    serverID = "Zzzz11119999";
    client.sqlite.exec(
      `update settings set value = '${serverID}' where setting = 'localAPI' and key = 'serverID'`,
    );
    dbEvents.emit("changed");
    yield* service.read("RGRPDF24");

    const annotationState = yield* service.annotationState("PUPR5FG5");
    expect(annotationState).toMatchObject({
      unsent: null,
      textDrafts: { comment: null, text: null },
      tagDraft: null,
      hidden: true,
    });
  }),
);

it.effect("hides an old database draft and cancels its save schedule", () =>
  Effect.gen(function* () {
    const stack = yield* scopedStack;
    let serverID = SERVER_ID;
    let answering = true;
    const {
      service,
      adjustLayerClock,
      client,
      dbEvents,
      prefEvents,
      requests,
    } = yield* Effect.promise(() =>
      writable(
        stack,
        {
          root: () =>
            answering
              ? rootOk({ "Zotero-Server-ID": serverID })
              : unreachable(),
          children: () => annotationPage(ROUGIER_ANNOTATIONS, { serverID }),
        },
        { key: REMEMBERED_KEY },
      ),
    );
    yield* service.editTextField("comment", "PUPR5FG5", "First database");
    yield* adjustLayerClock("500 millis");
    const hidden = yield* firstAnnotation(service, "hidden");

    answering = false;
    const lost = yield* nextChangeOf(service);
    prefEvents.emit("resolved-changed");
    yield* lost;
    serverID = "Zzzz11119999";
    client.sqlite.exec(
      `update settings set value = '${serverID}' where setting = 'localAPI' and key = 'serverID'`,
    );
    dbEvents.emit("changed");
    yield* service.read("RGRPDF24");
    const value = yield* Deferred.await(hidden);
    expect(value).toBe("PUPR5FG5");

    answering = true;
    prefEvents.emit("resolved-changed");
    yield* service.probe;
    yield* service.read("RGRPDF24");
    yield* service.editTextField("comment", "PUPR5FG5", "Second database");
    const sent = requests.length;

    yield* adjustLayerClock("500 millis");

    expect(
      requests.slice(sent).filter(({ method }) => method === "PATCH"),
    ).toEqual([]);
  }),
);

it.effect("hides an offline draft after a different database is accepted", () =>
  Effect.gen(function* () {
    const stack = yield* scopedStack;
    let answering = true;
    const { service, client, dbEvents, prefEvents } = yield* Effect.promise(
      () =>
        writable(stack, {
          root: () => (answering ? rootOk() : unreachable()),
        }),
    );
    yield* service.editTextField("comment", "PUPR5FG5", "First database");
    answering = false;
    const unavailable = yield* nextChangeOf(service);
    prefEvents.emit("resolved-changed");
    yield* unavailable;

    client.sqlite.exec(
      "update settings set value = 'Zzzz11119999' where setting = 'localAPI' and key = 'serverID'",
    );
    dbEvents.emit("changed");
    yield* service.read("RGRPDF24");

    const textDraft = yield* service.textDraftFor("comment", "PUPR5FG5");
    expect(textDraft).toBeNull();
  }),
);

it.effect(
  "ignores a cancelled empty read when reconciling a shared draft",
  () =>
    Effect.gen(function* () {
      const stack = yield* scopedStack;
      const obsolete = Promise.withResolvers<Response>();
      const started = Promise.withResolvers<void>();
      let deferNext = false;
      const { service, queryClient } = yield* Effect.promise(() =>
        setup(
          stack,
          {
            children: () => {
              if (deferNext) {
                deferNext = false;
                started.resolve();
                return obsolete.promise;
              }
              return annotationPage(ROUGIER_ANNOTATIONS);
            },
          },
          { key: REMEMBERED_KEY },
        ),
      );
      const holdResult = yield* service.hold(["RGRPDF24"]);
      stack.use(holdResult);
      yield* switchServiceToLocalApi(service);
      yield* service.read("RGRPDF24");
      yield* service.editTextField("comment", "PUPR5FG5", "Keep this draft");

      deferNext = true;
      yield* queryClient.invalidate([
        "annotations",
        "zotero-local-api",
        SERVER_ID,
        "RGRPDF24",
      ]);
      const reading = yield* Effect.forkChild(service.read("RGRPDF24"), {
        startImmediately: true,
      });
      yield* Effect.promise(() => started.promise);
      yield* queryClient.invalidate([
        "annotations",
        "zotero-local-api",
        SERVER_ID,
        "RGRPDF24",
      ]);
      obsolete.resolve(annotationPage([]));

      expect((yield* Fiber.join(reading))?.annotations).toHaveLength(7);
      expect((yield* service.textDraftFor("comment", "PUPR5FG5"))?.text).toBe(
        "Keep this draft",
      );
    }),
);

it.effect(
  "autosaves after one idle second and caps a continuous editing burst",
  () =>
    Effect.gen(function* () {
      const stack = yield* scopedStack;
      let saved = "";
      let version = 20;
      const { service, requests, adjustLayerClock } = yield* Effect.promise(
        () =>
          writable(stack, {
            write: (request) => {
              saved = String(sentBody(request.body ?? "{}").annotationComment);
              version += 1;
              return writeAccepted();
            },
            item: () =>
              annotationItem(
                afterWrite("PUPR5FG5", { comment: saved, version }),
              ),
          }),
      );
      const sent = requests.length;
      const patches = () =>
        requests
          .slice(sent)
          .filter(({ method }) => method === "PATCH")
          .map(({ body }) => sentBody(body ?? "{}").annotationComment);

      yield* service.editTextField("comment", "PUPR5FG5", "idle");
      yield* adjustLayerClock("999 millis");
      expect(patches()).toHaveLength(0);
      yield* adjustLayerClock("1 millis");
      yield* settledDraft(service, "comment");
      expect(patches()).toEqual(["idle"]);

      yield* service.editTextField("comment", "PUPR5FG5", "burst 0");
      for (let step = 1; step <= 11; step += 1) {
        yield* adjustLayerClock("900 millis");
        yield* service.editTextField("comment", "PUPR5FG5", `burst ${step}`);
      }
      expect(patches()).toHaveLength(1);
      yield* adjustLayerClock("100 millis");
      yield* settledDraft(service, "comment");
      expect(patches()).toEqual(["idle", "burst 11"]);

      yield* service.editTextField("comment", "PUPR5FG5", "next burst");
      yield* adjustLayerClock("1 second");
      yield* settledDraft(service, "comment");
      expect(patches()).toEqual(["idle", "burst 11", "next burst"]);
    }),
);

it.effect(
  "autosaves a Quoted Text draft on the idle and burst timers, with the text alone",
  () =>
    Effect.gen(function* () {
      const stack = yield* scopedStack;
      let saved = "";
      let version = 20;
      const { service, requests, adjustLayerClock } = yield* Effect.promise(
        () =>
          writable(stack, {
            write: (request) => {
              saved = String(sentBody(request.body ?? "{}").annotationText);
              version += 1;
              return writeAccepted();
            },
            item: () =>
              annotationItem(afterWrite("PUPR5FG5", { text: saved, version })),
          }),
      );
      const sent = requests.length;
      const patches = () =>
        requests
          .slice(sent)
          .filter(({ method }) => method === "PATCH")
          .map(({ body }) => sentBody(body ?? "{}"));

      yield* service.editTextField("text", "PUPR5FG5", "Identify your message");
      yield* adjustLayerClock("999 millis");
      expect(patches()).toHaveLength(0);
      yield* adjustLayerClock("1 millis");
      yield* settledDraft(service, "text");
      expect(patches()).toEqual([
        { version: 11, annotationText: "Identify your message" },
      ]);

      yield* service.editTextField("text", "PUPR5FG5", "burst 0");
      for (let step = 1; step <= 11; step += 1) {
        yield* adjustLayerClock("900 millis");
        yield* service.editTextField("text", "PUPR5FG5", `burst ${step}`);
      }
      expect(patches()).toHaveLength(1);
      yield* adjustLayerClock("100 millis");
      yield* settledDraft(service, "text");

      expect(patches().map(({ annotationText }) => annotationText)).toEqual([
        "Identify your message",
        "burst 11",
      ]);
      expect(
        patches().every(
          (body) =>
            Object.keys(body).sort().join() === "annotationText,version",
        ),
      ).toBe(true);
    }),
);

it.effect("saves an emptied Quoted Text draft as a clear", () =>
  Effect.gen(function* () {
    const stack = yield* scopedStack;
    const { service, requests } = yield* Effect.promise(() =>
      writable(stack, {
        item: () =>
          annotationItem(afterWrite("PUPR5FG5", { text: "", version: 12 })),
      }),
    );
    const sent = requests.length;

    yield* service.editTextField("text", "PUPR5FG5", "");
    yield* service.submitTextField("text", "PUPR5FG5");

    const [patch] = requests
      .slice(sent)
      .filter(({ method }) => method === "PATCH");
    expect(JSON.parse(patch!.body ?? "")).toEqual({
      version: 11,
      annotationText: "",
    });
    const textDraft = yield* service.textDraftFor("text", "PUPR5FG5");
    expect(textDraft).toBeNull();
  }),
);

it.effect(
  "serializes writes and saves only the latest input after a slow response",
  () =>
    Effect.gen(function* () {
      const stack = yield* scopedStack;
      let answerFirst!: (response: Response) => void;
      const first = new Promise<Response>((resolve) => {
        answerFirst = resolve;
      });
      const submissions = sends();
      const submitted = submissions.values;
      let writes = 0;
      let version = 20;
      const { service, adjustLayerClock } = yield* Effect.promise(() =>
        writable(stack, {
          write: (request) => {
            submissions.push(
              String(sentBody(request.body ?? "{}").annotationComment),
            );
            return writes++ === 0 ? first : writeAccepted();
          },
          item: () => {
            version += 1;
            return annotationItem(
              afterWrite("PUPR5FG5", {
                comment: submitted.at(-1),
                version,
              }),
            );
          },
        }),
      );

      yield* service.editTextField("comment", "PUPR5FG5", "first");
      yield* adjustLayerClock("1000 millis");
      yield* submissions.reached(1);
      expect(submitted).toEqual(["first"]);
      yield* service.editTextField("comment", "PUPR5FG5", "second");
      yield* service.editTextField("comment", "PUPR5FG5", "latest");
      yield* adjustLayerClock("10000 millis");
      expect(submitted).toEqual(["first"]);

      answerFirst(writeAccepted());
      yield* submissions.reached(2);
      expect(submitted).toEqual(["first", "latest"]);
      yield* settledDraft(service, "comment");
    }),
);

it.effect(
  "queues a return to the old baseline while a newer value is saving",
  () =>
    Effect.gen(function* () {
      const stack = yield* scopedStack;
      const first = Promise.withResolvers<Response>();
      const submissions = sends();
      const submitted = submissions.values;
      let writes = 0;
      let version = 20;
      const { service, adjustLayerClock } = yield* Effect.promise(() =>
        writable(stack, {
          write: (request) => {
            submissions.push(
              String(sentBody(request.body ?? "{}").annotationComment),
            );
            return writes++ === 0 ? first.promise : writeAccepted();
          },
          item: () =>
            annotationItem(
              afterWrite("PUPR5FG5", {
                comment: submitted.at(-1),
                version: version++,
              }),
            ),
        }),
      );

      yield* service.editTextField("comment", "PUPR5FG5", "temporary");
      yield* adjustLayerClock("1000 millis");
      yield* submissions.reached(1);
      expect(submitted).toEqual(["temporary"]);
      yield* service.editTextField("comment", "PUPR5FG5", "");
      first.resolve(writeAccepted());

      yield* submissions.reached(2);
      expect(submitted).toEqual(["temporary", ""]);
      yield* settledDraft(service, "comment");
    }),
);

it.effect(
  "keeps a failed autosave for explicit editing without replaying it",
  () =>
    Effect.gen(function* () {
      const stack = yield* scopedStack;
      const { service, requests, adjustLayerClock } = yield* Effect.promise(
        () =>
          writable(stack, {
            write: () => unreachable(),
          }),
      );
      const sent = requests.length;

      yield* service.editTextField("comment", "PUPR5FG5", "keep me");
      yield* adjustLayerClock("1000 millis");
      yield* draftUntil(
        service,
        { field: "comment", annotationKey: "PUPR5FG5" },
        (draft) => draft?.state.kind === "failed",
      );
      yield* adjustLayerClock("30000 millis");

      expect(
        requests.slice(sent).filter(({ method }) => method === "PATCH"),
      ).toHaveLength(1);
      expect((yield* service.textDraftFor("comment", "PUPR5FG5"))?.text).toBe(
        "keep me",
      );
    }),
);

it.effect("saves a held comment by itself after authorization returns", () =>
  Effect.gen(function* () {
    const stack = yield* scopedStack;
    const zotero = zoteroLibrary();
    const { service, localApiService, adjustLayerClock } =
      yield* Effect.promise(() => writable(stack, zotero.answers));
    yield* service.editTextField("comment", "PUPR5FG5", "Keep these words");
    yield* localApiService.forgetAuthorization;
    yield* service.editTextField("comment", "PUPR5FG5", "Blocked typing");
    expect((yield* service.textDraftFor("comment", "PUPR5FG5"))?.text).toBe(
      "Keep these words",
    );
    yield* adjustLayerClock("30 seconds");
    expect(zotero.at("PUPR5FG5")?.comment).toBeUndefined();

    yield* localApiService.authorize;
    yield* draftUntil(
      service,
      { field: "comment", annotationKey: "PUPR5FG5" },
      (draft) => !draft?.manualSave,
    );
    yield* adjustLayerClock("1 second");
    yield* settledDraft(service, "comment");

    expect(zotero.at("PUPR5FG5")?.comment).toBe("Keep these words");
  }),
);

it.effect(
  "saves a comment that a stopped Zotero did not take once Zotero answers again",
  () =>
    Effect.gen(function* () {
      const stack = yield* scopedStack;
      const zotero = zoteroLibrary();
      const { service, adjustLayerClock } = yield* Effect.promise(() =>
        writable(stack, zotero.answers),
      );
      yield* service.editTextField("comment", "PUPR5FG5", "Keep these words");
      zotero.quit();
      yield* adjustLayerClock("1 second");
      yield* draftUntil(
        service,
        { field: "comment", annotationKey: "PUPR5FG5" },
        (draft) => draft?.state.kind === "failed",
      );

      zotero.start();
      yield* service.refresh("RGRPDF24");
      yield* draftUntil(
        service,
        { field: "comment", annotationKey: "PUPR5FG5" },
        (draft) => !draft?.manualSave,
      );
      yield* adjustLayerClock("1 second");
      yield* settledDraft(service, "comment");

      expect(zotero.at("PUPR5FG5")?.comment).toBe("Keep these words");
    }),
);

it.effect(
  "asks and sends nothing when the held comment changed in Zotero before it answers again",
  () =>
    Effect.gen(function* () {
      const stack = yield* scopedStack;
      const zotero = zoteroLibrary();
      const { service, requests, adjustLayerClock } = yield* Effect.promise(
        () => writable(stack, zotero.answers),
      );
      yield* service.editTextField("comment", "PUPR5FG5", "Keep these words");
      zotero.quit();
      yield* service.refresh("RGRPDF24");
      zotero.changeInZotero("PUPR5FG5", { comment: "Changed in Zotero" });
      const sent = requests.length;

      zotero.start();
      yield* service.refresh("RGRPDF24");
      const asked = yield* draftUntil(
        service,
        { field: "comment", annotationKey: "PUPR5FG5" },
        (draft) => draft?.state.kind === "conflict",
      );
      yield* adjustLayerClock("30 seconds");

      expect(asked).toMatchObject({
        text: "Keep these words",
        state: { fresh: "Changed in Zotero" },
      });
      expect(writesSince(requests, sent)).toEqual([]);
      expect(zotero.at("PUPR5FG5")?.comment).toBe("Changed in Zotero");
    }),
);

it.effect(
  "saves text typed during a held draft's save once that save lands",
  () =>
    Effect.gen(function* () {
      const stack = yield* scopedStack;
      const first = Promise.withResolvers<Response>();
      const submissions = sends();
      const submitted = submissions.values;
      let version = 20;
      const { service, localApiService } = yield* Effect.promise(() =>
        writable(stack, {
          authorize: () => authorized({ remember: true }),
          write: (request) => {
            submissions.push(
              String(sentBody(request.body ?? "{}").annotationComment),
            );
            return submitted.length === 1 ? first.promise : writeAccepted();
          },
          item: () =>
            annotationItem(
              afterWrite("PUPR5FG5", {
                comment: submitted.at(-1),
                version: version++,
              }),
            ),
        }),
      );
      yield* service.editTextField("comment", "PUPR5FG5", "Held words");
      yield* localApiService.forgetAuthorization;
      yield* localApiService.authorize;

      const saving = yield* Effect.forkChild(
        service.submitTextField("comment", "PUPR5FG5"),
        { startImmediately: true },
      );
      yield* submissions.reached(1);
      expect(submitted).toEqual(["Held words"]);
      yield* service.editTextField(
        "comment",
        "PUPR5FG5",
        "Held words, and more",
      );
      first.resolve(writeAccepted());
      const savingResult = yield* Fiber.join(saving);
      expect(savingResult).toEqual({ kind: "idle" });

      yield* submissions.reached(2);
      expect(submitted).toEqual(["Held words", "Held words, and more"]);
      yield* settledDraft(service, "comment");
    }),
);

it.effect(
  "requires explicit recovery after a lost save response even when refresh reconnects",
  () =>
    Effect.gen(function* () {
      const stack = yield* scopedStack;
      const { service, requests, adjustLayerClock } = yield* Effect.promise(
        () =>
          writable(stack, {
            write: () => unreachable(),
          }),
      );
      yield* service.editTextField(
        "comment",
        "PUPR5FG5",
        "Unconfirmed comment",
      );
      yield* service.submitTextField("comment", "PUPR5FG5");
      expect((yield* service.capabilityFor("RGRPDF24")).kind).toBe("writable");
      const sent = requests.length;
      yield* service.editTextField(
        "comment",
        "PUPR5FG5",
        "Review before retry",
      );
      yield* adjustLayerClock("30000 millis");
      yield* service.submitTextField("comment", "PUPR5FG5", {
        automatic: true,
      });
      expect(requests.slice(sent)).toEqual([]);
      expect((yield* service.textDraftFor("comment", "PUPR5FG5"))?.text).toBe(
        "Review before retry",
      );
    }),
);

it.effect("cancels a scheduled comment when deletion is confirmed", () =>
  Effect.gen(function* () {
    const stack = yield* scopedStack;
    const { service, requests, adjustLayerClock } = yield* Effect.promise(() =>
      writable(stack),
    );
    const sent = requests.length;
    yield* service.editTextField("comment", "PUPR5FG5", "never submit");

    yield* service.deleteAnnotation("PUPR5FG5");
    yield* adjustLayerClock("20000 millis");

    expect(
      requests
        .slice(sent)
        .filter(({ method }) => method === "PATCH" || method === "DELETE"),
    ).toMatchObject([{ method: "DELETE" }]);
    const textDraft = yield* service.textDraftFor("comment", "PUPR5FG5");
    expect(textDraft).toBeNull();
  }),
);

it.effect("discards scheduled session work when the repository unloads", () =>
  Effect.gen(function* () {
    const stack = yield* scopedStack;
    const { repository, service, requests, adjustLayerClock } =
      yield* Effect.promise(() => writable(stack));
    const sent = requests.length;
    yield* service.editTextField("comment", "PUPR5FG5", "session only");

    yield* Effect.promise(() => repository[Symbol.asyncDispose]());
    yield* adjustLayerClock("20000 millis");

    expect(
      requests.slice(sent).filter(({ method }) => method === "PATCH"),
    ).toEqual([]);
  }),
);

it.effect(
  "stops an edit that comes after the repository unloads, and sends nothing",
  () =>
    Effect.gen(function* () {
      const stack = yield* scopedStack;
      const { repository, service, requests, adjustLayerClock } =
        yield* Effect.promise(() => writable(stack));
      const sent = requests.length;
      yield* Effect.promise(() => repository[Symbol.asyncDispose]());

      const edit = yield* Effect.exit(
        service.editTextField("comment", "PUPR5FG5", "after unload"),
      );
      yield* adjustLayerClock("20000 millis");

      expect(Exit.hasInterrupts(edit)).toBe(true);
      expect(
        requests.slice(sent).filter(({ method }) => method === "PATCH"),
      ).toEqual([]);
    }),
);

it.effect.each(["tags", "comment"] as const)(
  "keeps the answer of a %s save Zotero accepted before repository unload",
  (field) =>
    Effect.gen(function* () {
      const stack = yield* scopedStack;
      const zotero = zoteroTagging("PUPR5FG5", [...TAGGED]);
      const readBack = Promise.withResolvers<Response>();
      const reading = Promise.withResolvers<Response>();
      let accepted = false;
      const { repository, service } = yield* Effect.promise(() =>
        writable(stack, {
          ...zotero.answers,
          write: async (request) => {
            const answer = await zotero.answers.write(request);
            accepted = true;
            return answer;
          },
          item: (request) => {
            const answer = zotero.answers.item(request);
            if (!accepted) return answer;
            reading.resolve(answer);
            return readBack.promise;
          },
        }),
      );
      const save =
        field === "tags"
          ? service
              .editTags("PUPR5FG5")
              .pipe(
                Effect.andThen(service.editTags("PUPR5FG5", ["review", "nlp"])),
                Effect.andThen(service.submitTags("PUPR5FG5")),
              )
          : service
              .editTextField("comment", "PUPR5FG5", "Saved before unload")
              .pipe(
                Effect.andThen(service.submitTextField("comment", "PUPR5FG5")),
              );

      const saving = yield* Effect.forkChild(save, { startImmediately: true });
      const answer = yield* Effect.promise(() => reading.promise);
      yield* Effect.promise(() => repository[Symbol.asyncDispose]());
      readBack.resolve(answer);

      const savingResult = yield* Fiber.join(saving);
      expect(savingResult).toEqual({ kind: "idle" });
    }),
);

it.effect(
  "answers a comment save in flight at repository unload with an unknown outcome",
  () =>
    Effect.gen(function* () {
      const stack = yield* scopedStack;
      const reply = Promise.withResolvers<Response>();
      const sending = Promise.withResolvers<void>();
      const { repository, service } = yield* Effect.promise(() =>
        writable(stack, {
          write: () => {
            sending.resolve();
            return reply.promise;
          },
        }),
      );

      const saving = yield* Effect.forkChild(
        service
          .editTextField("comment", "PUPR5FG5", "In flight at unload")
          .pipe(Effect.andThen(service.submitTextField("comment", "PUPR5FG5"))),
        { startImmediately: true },
      );
      yield* Effect.promise(() => sending.promise);
      yield* Effect.promise(() => repository[Symbol.asyncDispose]());
      reply.resolve(writeAccepted());

      const savingResult = yield* Fiber.join(saving);
      expect(savingResult).toEqual({
        kind: "failed",
        failure: { kind: "unknown-outcome" },
      });
    }),
);

it.effect(
  "logs an automatic save that fails, and leaves no rejection unhandled",
  () =>
    Effect.gen(function* () {
      const stack = yield* scopedStack;
      const reply = Promise.withResolvers<Response>();
      const sending = Promise.withResolvers<void>();
      const { service, acquireRead, dbEvents, adjustLayerClock } =
        yield* Effect.promise(() =>
          writable(stack, {
            write: () => {
              sending.resolve();
              return reply.promise;
            },
          }),
        );
      const warnings: unknown[] = [];
      const warned = yield* Deferred.make<void>();
      using _forwarding = forwardLogRecords(({ level, text }) => {
        if (level !== "warning") return;
        warnings.push(text);
        Deferred.doneUnsafe(warned, Exit.void);
      });

      yield* service.editTextField("comment", "PUPR5FG5", "Saved on its own");
      yield* adjustLayerClock("1 second");
      yield* Effect.promise(() => sending.promise);
      dbEvents.emit("changed");
      acquireRead.mockRejectedValueOnce(new Error("database gone"));
      reply.resolve(writeAccepted(20));

      yield* Deferred.await(warned);
      expect(warnings).toEqual(["An automatic save failed"]);
    }),
);

it.effect(
  "shares one comment draft and preserves it across unrelated refresh changes",
  () =>
    Effect.gen(function* () {
      const stack = yield* scopedStack;
      let records = ROUGIER_ANNOTATIONS;
      const { service } = yield* Effect.promise(() =>
        writable(stack, {
          children: () => annotationPage(records),
        }),
      );

      const started = yield* service.editTextField(
        "comment",
        "PUPR5FG5",
        "My draft",
      );
      yield* service.editTextField("comment", "PUPR5FG5");
      records = records.map((record) =>
        record.key === "PUPR5FG5"
          ? { ...record, color: "#ff6666", version: 20 }
          : record,
      );
      yield* service.refresh("RGRPDF24");

      expect(started?.serverID).toBe(SERVER_ID);
      const textDraft = yield* service.textDraftFor("comment", "PUPR5FG5");
      expect(textDraft).toMatchObject({
        baseline: "",
        text: "My draft",
        state: { kind: "editing" },
      });
      const readResult = yield* service.read("RGRPDF24");
      expect(colorOf(readResult, "PUPR5FG5")).toBe("#ff6666");
    }),
);

it.effect("requires a choice when Zotero changes a drafted comment", () =>
  Effect.gen(function* () {
    const stack = yield* scopedStack;
    let records = ROUGIER_ANNOTATIONS;
    const { service, requests } = yield* Effect.promise(() =>
      writable(stack, {
        children: () => annotationPage(records),
      }),
    );
    yield* service.editTextField("comment", "PUPR5FG5", "My draft");
    records = records.map((record) =>
      record.key === "PUPR5FG5"
        ? { ...record, comment: "Zotero draft", version: 20 }
        : record,
    );

    yield* service.refresh("RGRPDF24");
    const sent = requests.length;

    yield* service.submitTextField("comment", "PUPR5FG5");

    const textDraft = yield* service.textDraftFor("comment", "PUPR5FG5");
    expect(textDraft).toMatchObject({
      baseline: "",
      text: "My draft",
      state: { kind: "conflict", fresh: "Zotero draft" },
    });
    const mutation = yield* service.mutationFor("PUPR5FG5");
    expect(mutation).toEqual({
      kind: "conflict",
      conflict: {
        write: "comment",
        attempted: "My draft",
        fresh: "Zotero draft",
      },
    });
    expect(
      requests.slice(sent).filter(({ method }) => method === "PATCH"),
    ).toEqual([]);
  }),
);

it.effect(
  "requires a choice when the verified database changes a draft after API loss",
  () =>
    Effect.gen(function* () {
      const stack = yield* scopedStack;
      let answering = true;
      const { service, client, dbEvents, prefEvents } = yield* Effect.promise(
        () =>
          writable(stack, {
            root: () => (answering ? rootOk() : unreachable()),
          }),
      );
      yield* service.editTextField("comment", "PUPR5FG5", "My offline draft");

      answering = false;
      const lost = yield* nextChangeOf(service);
      prefEvents.emit("resolved-changed");
      yield* lost;
      client.sqlite.exec(`
    update libraries set clientVersion = 38 where libraryID = 1;
    update itemAnnotations set comment = 'Changed in Zotero' where itemID = 48;
    update items set clientVersion = 38 where itemID = 48;
  `);
      dbEvents.emit("changed");

      const list = yield* service.read("RGRPDF24");

      expect(list?.source).toMatchObject({
        kind: "zotero-db",
        database: { serverID: SERVER_ID },
        libraryRevision: 38,
      });
      const textDraft = yield* service.textDraftFor("comment", "PUPR5FG5");
      expect(textDraft).toMatchObject({
        baseline: "",
        text: "My offline draft",
        state: { kind: "conflict", fresh: "Changed in Zotero" },
      });
      const mutation = yield* service.mutationFor("PUPR5FG5");
      expect(mutation).toEqual({
        kind: "conflict",
        conflict: {
          write: "comment",
          attempted: "My offline draft",
          fresh: "Changed in Zotero",
        },
      });
    }),
);

it.effect(
  "applies the chosen draft against the fresh version and comment field only",
  () =>
    Effect.gen(function* () {
      const stack = yield* scopedStack;
      let records = ROUGIER_ANNOTATIONS;
      const { service, requests } = yield* Effect.promise(() =>
        writable(stack, {
          children: () => annotationPage(records),
          item: () =>
            annotationItem(
              afterWrite("PUPR5FG5", {
                comment: "My latest draft",
                version: 21,
              }),
            ),
        }),
      );
      yield* service.editTextField("comment", "PUPR5FG5", "My draft");
      records = records.map((record) =>
        record.key === "PUPR5FG5"
          ? { ...record, comment: "Zotero draft", version: 20 }
          : record,
      );
      yield* service.refresh("RGRPDF24");
      yield* service.editTextField("comment", "PUPR5FG5", "My latest draft");
      const sent = requests.length;

      const outcome = yield* service.retryTextDraft("comment", "PUPR5FG5");

      expect(outcome).toEqual({ kind: "idle" });
      expect(JSON.parse(requests[sent]!.body ?? "")).toEqual({
        version: 20,
        annotationComment: "My latest draft",
      });
      const textDraft = yield* service.textDraftFor("comment", "PUPR5FG5");
      expect(textDraft).toBeNull();
    }),
);

it.effect("keeps newer typing when a reviewed comment retry succeeds", () =>
  Effect.gen(function* () {
    const stack = yield* scopedStack;
    let records = ROUGIER_ANNOTATIONS;
    const accepted = Promise.withResolvers<Response>();
    const { service, requests } = yield* Effect.promise(() =>
      writable(stack, {
        children: () => annotationPage(records),
        write: () => accepted.promise,
        item: () =>
          annotationItem(
            afterWrite("PUPR5FG5", { comment: "reviewed draft", version: 21 }),
          ),
      }),
    );
    yield* service.editTextField("comment", "PUPR5FG5", "reviewed draft");
    records = records.map((record) =>
      record.key === "PUPR5FG5"
        ? { ...record, comment: "Zotero draft", version: 20 }
        : record,
    );
    yield* service.refresh("RGRPDF24");

    const sent = requests.length;
    const retrying = yield* Effect.forkChild(
      service.retryTextDraft("comment", "PUPR5FG5"),
      { startImmediately: true },
    );
    const duplicate = yield* Effect.forkChild(
      service.submitTextField("comment", "PUPR5FG5"),
      { startImmediately: true },
    );
    yield* service.editTextField("comment", "PUPR5FG5", "typed during retry");
    accepted.resolve(writeAccepted());
    const duplicateResult = yield* Fiber.join(duplicate);
    const retryingResult = yield* Fiber.join(retrying);
    expect(duplicateResult).toEqual(retryingResult);

    const textDraft = yield* service.textDraftFor("comment", "PUPR5FG5");
    expect(textDraft).toMatchObject({
      baseline: "reviewed draft",
      text: "typed during retry",
      state: { kind: "pending" },
    });
    yield* service.submitTextField("comment", "PUPR5FG5");
    const writes = requests
      .slice(sent)
      .filter(({ method }) => method === "PATCH");
    expect(writes).toHaveLength(2);
    expect(JSON.parse(writes.at(-1)!.body ?? "")).toMatchObject({
      annotationComment: "typed during retry",
    });
  }),
);

it.effect.each([
  { choice: "my comment", keepsBoth: false },
  { choice: "both comments", keepsBoth: true },
])(
  "requires another choice than $choice when the cached comment moved after review",
  ({ keepsBoth }) =>
    Effect.gen(function* () {
      const stack = yield* scopedStack;
      let records = ROUGIER_ANNOTATIONS;
      const { service, requests } = yield* Effect.promise(() =>
        writable(stack, {
          children: () => annotationPage(records),
          item: () =>
            annotationItem(
              afterWrite("PUPR5FG5", {
                color: "#ff6666",
                comment: "Newer Zotero draft",
                version: 21,
              }),
            ),
        }),
      );
      yield* service.editTextField("comment", "PUPR5FG5", "My draft");
      records = records.map((record) =>
        record.key === "PUPR5FG5"
          ? { ...record, comment: "Zotero draft", version: 20 }
          : record,
      );
      yield* service.refresh("RGRPDF24");
      yield* service.patchColor("PUPR5FG5", "#ff6666");
      const sent = requests.length;

      const outcome = yield* keepsBoth
        ? service.keepBothComments("PUPR5FG5")
        : service.retryTextDraft("comment", "PUPR5FG5");

      expect(outcome).toEqual({
        kind: "conflict",
        conflict: {
          write: "comment",
          attempted: "My draft",
          fresh: "Newer Zotero draft",
        },
      });
      expect(
        requests.slice(sent).filter(({ method }) => method === "PATCH"),
      ).toEqual([]);
    }),
);

it.effect("keeps the reviewed choice through an unrelated version change", () =>
  Effect.gen(function* () {
    const stack = yield* scopedStack;
    let records = ROUGIER_ANNOTATIONS;
    let writes = 0;
    const { service, requests } = yield* Effect.promise(() =>
      writable(stack, {
        children: () => annotationPage(records),
        write: () => (writes++ === 0 ? staleVersion() : writeAccepted()),
        item: () =>
          annotationItem(
            afterWrite("PUPR5FG5", {
              comment: writes === 1 ? "Zotero draft" : "My draft",
              version: writes === 1 ? 21 : 22,
            }),
          ),
      }),
    );
    yield* service.editTextField("comment", "PUPR5FG5", "My draft");
    records = records.map((record) =>
      record.key === "PUPR5FG5"
        ? { ...record, comment: "Zotero draft", version: 20 }
        : record,
    );
    yield* service.refresh("RGRPDF24");
    const sent = requests.length;

    const outcome = yield* service.retryTextDraft("comment", "PUPR5FG5");

    expect(outcome).toEqual({ kind: "idle" });
    expect(
      requests
        .slice(sent)
        .filter(({ method }) => method === "PATCH")
        .map(({ body }) => sentBody(body ?? "")),
    ).toEqual([
      { version: 20, annotationComment: "My draft" },
      { version: 21, annotationComment: "My draft" },
    ]);
  }),
);

it.effect("settles an equal remote comment without another write", () =>
  Effect.gen(function* () {
    const stack = yield* scopedStack;
    let records = ROUGIER_ANNOTATIONS;
    const { service, requests } = yield* Effect.promise(() =>
      writable(stack, {
        children: () => annotationPage(records),
      }),
    );
    yield* service.editTextField("comment", "PUPR5FG5", "Same words");
    const sent = requests.length;
    records = records.map((record) =>
      record.key === "PUPR5FG5"
        ? { ...record, comment: "Same words", version: 20 }
        : record,
    );

    yield* service.refresh("RGRPDF24");

    const textDraft = yield* service.textDraftFor("comment", "PUPR5FG5");
    expect(textDraft).toBeNull();
    expect(
      requests.slice(sent).filter(({ method }) => method === "PATCH"),
    ).toEqual([]);
  }),
);

it.effect(
  "keeps an unsaved comment that the user can still edit when Zotero deletes its Annotation",
  () =>
    Effect.gen(function* () {
      const stack = yield* scopedStack;
      const zotero = zoteroLibrary();
      const { service, requests, adjustLayerClock } = yield* Effect.promise(
        () => writable(stack, zotero.answers),
      );
      const told: (string | undefined)[] = [];
      yield* collect(service.writeConflicts, ({ unsent }) =>
        Effect.sync(() => told.push(unsent?.kind)),
      );
      yield* service.editTextField("comment", "PUPR5FG5", "Unsaved");
      const sent = requests.length;
      zotero.eraseInZotero("PUPR5FG5");

      yield* service.refresh("RGRPDF24");

      const state = yield* service.annotationState("PUPR5FG5");
      expect(state).toMatchObject({
        ...DELETED_IN_ZOTERO,
        textDrafts: {
          comment: { text: "Unsaved", state: { kind: "editing" } },
        },
      });
      const shown = yield* shownRecord(service, "PUPR5FG5");
      expect(shown).toMatchObject({
        comment: "Unsaved",
        text: "Identify Your Message",
        version: null,
      });

      yield* service.editTextField("comment", "PUPR5FG5", "Unsaved, and more");
      yield* service.editTextField("text", "PUPR5FG5", "Message");
      yield* adjustLayerClock("20 seconds");
      const redrawn: string[] = [];
      yield* collect(service.annotationsChanged, (key) =>
        Effect.sync(() => redrawn.push(key)),
      );
      const autosaved = yield* service.submitTextField("comment", "PUPR5FG5", {
        automatic: true,
      });
      const saved = yield* service.submitTextField("text", "PUPR5FG5");
      expect([autosaved, saved]).toEqual([{ kind: "idle" }, { kind: "idle" }]);
      expect(redrawn).toEqual(["RGRPDF24", "RGRPDF24"]);
      const recolored = yield* service.patchColor("PUPR5FG5", "#ff6666");
      expect(recolored).toEqual({
        kind: "failed",
        failure: { kind: "not-found" },
      });
      yield* service.refresh("RGRPDF24");

      const stateAfter = yield* service.annotationState("PUPR5FG5");
      expect(stateAfter).toMatchObject(DELETED_IN_ZOTERO);
      const shownAfter = yield* shownRecord(service, "PUPR5FG5");
      expect(shownAfter).toMatchObject({
        comment: "Unsaved, and more",
        text: "Message",
      });
      expect(writesSince(requests, sent)).toEqual([]);
      expect(told).toEqual(["deleted-in-zotero"]);
    }),
);

const openSavedEditor = Effect.fnUntraced(function* (field: DraftField) {
  const stack = yield* scopedStack;
  const zotero = zoteroLibrary();
  const { service, adjustLayerClock } = yield* Effect.promise(() =>
    writable(stack, zotero.answers),
  );
  const told: (string | undefined)[] = [];
  yield* collect(service.writeConflicts, ({ unsent }) =>
    Effect.sync(() => told.push(unsent?.kind)),
  );
  const type = (words: string) =>
    field === "tags"
      ? service.editTags("PUPR5FG5", [words])
      : service.editTextField(field, "PUPR5FG5", words);
  const stored = (key: string) => {
    const record = zotero.at(key);
    return field === "tags" ? record?.tags?.[0] : record?.[field];
  };
  if (field === "tags") {
    yield* service.editTags("PUPR5FG5");
    yield* type("Saved");
    yield* service.submitTags("PUPR5FG5", { automatic: true });
  } else {
    yield* service.editTextField(field, "PUPR5FG5");
    yield* type("Saved");
    yield* adjustLayerClock("1 second");
    yield* settledDraft(service, field);
  }
  expect(stored("PUPR5FG5")).toBe("Saved");
  zotero.eraseInZotero("PUPR5FG5");
  yield* service.refresh("RGRPDF24");
  return { service, told, type, stored };
});

it.effect.each(["comment", "text", "tags"] as const)(
  "keeps the open %s editor of an Annotation deleted in Zotero, and asks about the words typed after the save",
  (field) =>
    Effect.gen(function* () {
      const { service, told, type, stored } = yield* openSavedEditor(field);
      const saved = yield* service.annotationState("PUPR5FG5");
      expect(saved).toMatchObject({ gone: false, unsent: null });
      const shown = yield* shownRecord(service, "PUPR5FG5");
      expect(shown).toMatchObject({
        [field]: field === "tags" ? ["Saved"] : "Saved",
      });
      expect(told).toEqual([]);

      yield* type("Saved, and");
      yield* type("Saved, and more");

      const typed = yield* service.annotationState("PUPR5FG5");
      expect(typed).toMatchObject(DELETED_IN_ZOTERO);
      expect(told).toEqual(["deleted-in-zotero"]);
      yield* service.retryWrite("PUPR5FG5");
      expect(stored("MADE2345")).toBe("Saved, and more");
      const kept = yield* shownRecord(service, "PUPR5FG5");
      expect(kept).toBeUndefined();
    }),
);

it.effect.each([
  { field: "comment", leave: "closes" },
  { field: "comment", leave: "loses the focus" },
  { field: "tags", leave: "loses the focus" },
] as const)(
  "lets an Annotation deleted in Zotero go with no question when its saved $field editor $leave",
  ({ field, leave }) =>
    Effect.gen(function* () {
      const { service, told, type } = yield* openSavedEditor(field);

      if (leave === "closes") yield* service.closeEditor(field, "PUPR5FG5");
      else if (field === "tags")
        yield* service.submitTags("PUPR5FG5", { automatic: true });
      else {
        yield* type("Saved");
        yield* service.submitTextField(field, "PUPR5FG5", { automatic: true });
      }

      const state = yield* service.annotationState("PUPR5FG5");
      expect(state).toMatchObject({ gone: true, unsent: null });
      const shown = yield* shownRecord(service, "PUPR5FG5");
      expect(shown).toBeUndefined();
      expect(told).toEqual([]);
    }),
);

it.effect(
  "keeps an unsaved comment when Zotero deletes its Annotation while another database is open",
  () =>
    Effect.gen(function* () {
      const stack = yield* scopedStack;
      let serverID = SERVER_ID;
      let records = ROUGIER_ANNOTATIONS;
      const { service, client, dbEvents, prefEvents } = yield* Effect.promise(
        () =>
          writable(stack, {
            root: () => rootOk({ "Zotero-Server-ID": serverID }),
            children: () => annotationPage(records, { serverID }),
          }),
      );
      const openDatabase = Effect.fnUntraced(function* (id: string) {
        serverID = id;
        client.sqlite.exec(
          `update settings set value = '${id}' where setting = 'localAPI' and key = 'serverID'`,
        );
        dbEvents.emit("changed");
        prefEvents.emit("resolved-changed");
        yield* service.probe;
        yield* service.refresh("RGRPDF24");
      });
      yield* service.editTextField("comment", "PUPR5FG5", "Unsaved");
      records = records.filter(({ key }) => key !== "PUPR5FG5");
      client.sqlite.exec(`
        delete from itemAnnotations where itemID = 48;
        delete from items where itemID = 48;
      `);

      yield* openDatabase("Zzzz11119999");
      yield* openDatabase(SERVER_ID);

      const state = yield* service.annotationState("PUPR5FG5");
      expect(state).toMatchObject({
        ...DELETED_IN_ZOTERO,
        textDrafts: { comment: { text: "Unsaved" } },
      });
    }),
);

it.effect(
  "puts an Annotation deleted in Zotero back with every unsaved word when the user keeps it",
  () =>
    Effect.gen(function* () {
      const stack = yield* scopedStack;
      const zotero = zoteroLibrary();
      const { service, requests } = yield* Effect.promise(() =>
        writable(stack, zotero.answers),
      );
      yield* service.openHistory("RGRPDF24");
      yield* service.editTextField("comment", "PUPR5FG5", "Worth citing");
      yield* service.editTextField("text", "PUPR5FG5", "Your Message");
      yield* service.editTags("PUPR5FG5", ["figure"]);
      zotero.eraseInZotero("PUPR5FG5");
      yield* service.refresh("RGRPDF24");

      zotero.answerNextWrite(() => createRefused());
      expect((yield* service.retryWrite("PUPR5FG5")).kind).toBe("failed");
      const state = yield* service.annotationState("PUPR5FG5");
      expect(state).toMatchObject({
        ...DELETED_IN_ZOTERO,
        textDrafts: { comment: { text: "Worth citing" } },
        tagDraft: { names: ["figure"] },
      });

      const sent = requests.length;
      yield* Effect.all(
        [service.retryWrite("PUPR5FG5"), service.retryWrite("PUPR5FG5")],
        { concurrency: "unbounded" },
      );

      expect(writesSince(requests, sent)).toMatchObject([{ method: "POST" }]);
      expect(zotero.at("MADE2346")).toMatchObject({
        type: "highlight",
        color: "#2ea8e5",
        comment: "Worth citing",
        text: "Your Message",
        tags: ["figure"],
      });
      const shown = yield* shownRecord(service, "PUPR5FG5");
      expect(shown).toBeUndefined();
      const stateAfter = yield* service.annotationState("PUPR5FG5");
      expect(stateAfter).toMatchObject({
        unsent: null,
        gone: true,
        textDrafts: { comment: null, text: null },
        tagDraft: null,
      });

      yield* service.undo("RGRPDF24");
      expect(zotero.at("MADE2346")).toBeNull();
    }),
);

it.effect.each(["discardConflict", "deleteAnnotation"] as const)(
  "lets an Annotation deleted in Zotero go with its words on %s",
  (verb) =>
    Effect.gen(function* () {
      const stack = yield* scopedStack;
      const zotero = zoteroLibrary();
      const { service, requests } = yield* Effect.promise(() =>
        writable(stack, zotero.answers),
      );
      yield* service.editTextField("comment", "PUPR5FG5", "Unsaved");
      yield* service.editTags("PUPR5FG5", ["figure"]);
      zotero.eraseInZotero("PUPR5FG5");
      yield* service.refresh("RGRPDF24");
      const sent = requests.length;

      const shown = (yield* shownRecord(service, "PUPR5FG5"))!;
      yield* service[verb]("PUPR5FG5", shown);

      const shownAfter = yield* shownRecord(service, "PUPR5FG5");
      expect(shownAfter).toBeUndefined();
      const state = yield* service.annotationState("PUPR5FG5");
      expect(state).toMatchObject({
        unsent: null,
        gone: true,
        textDrafts: { comment: null, text: null },
        tagDraft: null,
      });
      expect(writesSince(requests, sent)).toEqual([]);
    }),
);

it.effect.each(["comment", "tags"] as const)(
  "keeps unsaved %s when their save finds the Annotation deleted in Zotero",
  (field) =>
    Effect.gen(function* () {
      const stack = yield* scopedStack;
      const zotero = zoteroLibrary();
      const { service } = yield* Effect.promise(() =>
        writable(stack, zotero.answers),
      );
      zotero.answerNextWrite(() => {
        zotero.eraseInZotero("PUPR5FG5");
        return patchedItemGone();
      });

      const outcome = yield* field === "tags"
        ? Effect.andThen(
            service.editTags("PUPR5FG5", ["figure"]),
            service.submitTags("PUPR5FG5"),
          )
        : Effect.andThen(
            service.editTextField(field, "PUPR5FG5", "Unsaved"),
            service.submitTextField(field, "PUPR5FG5"),
          );

      expect(outcome).toEqual({
        kind: "failed",
        failure: { kind: "not-found" },
      });
      const state = yield* service.annotationState("PUPR5FG5");
      expect(state).toMatchObject(DELETED_IN_ZOTERO);
      expect(state.tagDraft ?? state.textDrafts.comment).toMatchObject({
        ...(field === "tags" ? { names: ["figure"] } : { text: "Unsaved" }),
        state: { kind: "editing" },
      });
    }),
);

it.effect(
  "holds the unsaved words for a save when Zotero restores the Annotation",
  () =>
    Effect.gen(function* () {
      const stack = yield* scopedStack;
      const zotero = zoteroLibrary();
      const { service } = yield* Effect.promise(() =>
        writable(stack, zotero.answers),
      );
      yield* service.editTextField("comment", "PUPR5FG5", "Unsaved");
      yield* service.editTags("PUPR5FG5", ["figure"]);
      zotero.eraseInZotero("PUPR5FG5");
      yield* service.refresh("RGRPDF24");

      zotero.restoreInZotero("PUPR5FG5");
      yield* service.refresh("RGRPDF24");

      const state = yield* service.annotationState("PUPR5FG5");
      expect(state).toMatchObject({
        unsent: null,
        gone: false,
        textDrafts: { comment: { text: "Unsaved", manualSave: true } },
        tagDraft: { names: ["figure"], held: true },
      });
      yield* service.submitTextField("comment", "PUPR5FG5");
      expect(zotero.at("PUPR5FG5")?.comment).toBe("Unsaved");
    }),
);

it.effect(
  "asks nothing when a read sees the user's own delete before its answer",
  () =>
    Effect.gen(function* () {
      const stack = yield* scopedStack;
      const zotero = zoteroLibrary();
      const { service, repository } = yield* Effect.promise(() =>
        writable(stack, zotero.answers),
      );
      const told: string[] = [];
      yield* collect(service.writeConflicts, ({ annotationKey }) =>
        Effect.sync(() => told.push(annotationKey)),
      );
      yield* service.editTextField("comment", "PUPR5FG5", "Unsaved");
      zotero.answerNextWrite(async () => {
        zotero.eraseInZotero("PUPR5FG5");
        await repository.refresh("RGRPDF24");
        return writeAccepted();
      });

      yield* service.deleteAnnotation("PUPR5FG5");

      expect(told).toEqual([]);
      const shown = yield* shownRecord(service, "PUPR5FG5");
      expect(shown).toBeUndefined();
    }),
);

it.effect(
  "keeps an unsaved comment when the verified database confirms deletion after API loss",
  () =>
    Effect.gen(function* () {
      const stack = yield* scopedStack;
      let answering = true;
      const {
        service,
        client,
        dbEvents,
        requests,
        prefEvents,
        adjustLayerClock,
      } = yield* Effect.promise(() =>
        writable(stack, {
          root: () => (answering ? rootOk() : unreachable()),
        }),
      );
      const sent = requests.length;
      yield* service.editTextField("comment", "PUPR5FG5", "Unsaved");
      const deleted = yield* firstAnnotation(service, "unsent");

      answering = false;
      const lost = yield* nextChangeOf(service);
      prefEvents.emit("resolved-changed");
      yield* lost;
      client.sqlite.exec(`
      update libraries set clientVersion = 38 where libraryID = 1;
      delete from itemAnnotations where itemID = 48;
      delete from items where itemID = 48;
    `);
      dbEvents.emit("changed");

      const list = yield* service.read("RGRPDF24");
      const value = yield* Deferred.await(deleted);
      expect(value).toBe("PUPR5FG5");
      yield* adjustLayerClock("20 seconds");

      expect(list?.source).toMatchObject({
        kind: "zotero-db",
        database: { serverID: SERVER_ID },
        libraryRevision: 38,
      });
      expect(
        list?.annotations.find(({ key }) => key === "PUPR5FG5"),
      ).toMatchObject({ comment: "Unsaved" });
      const state = yield* service.annotationState("PUPR5FG5");
      expect(state).toMatchObject({
        ...DELETED_IN_ZOTERO,
        textDrafts: { comment: { text: "Unsaved" } },
      });
      expect(writesSince(requests, sent)).toEqual([]);
    }),
);

it.effect("keeps a draft when the replacement read fails", () =>
  Effect.gen(function* () {
    const stack = yield* scopedStack;
    let available = true;
    const { service } = yield* Effect.promise(() =>
      writable(stack, {
        children: () =>
          available ? annotationPage(ROUGIER_ANNOTATIONS) : unreachable(),
      }),
    );
    yield* service.editTextField("comment", "PUPR5FG5", "Unsaved");
    available = false;

    yield* service.refresh("RGRPDF24");

    expect((yield* service.textDraftFor("comment", "PUPR5FG5"))?.text).toBe(
      "Unsaved",
    );
  }),
);

it.effect(
  "draws a submitted comment at once, through a refresh, until Zotero confirms it",
  () =>
    Effect.gen(function* () {
      const stack = yield* scopedStack;
      const answer = Promise.withResolvers<Response>();
      const { service } = yield* Effect.promise(() =>
        writable(stack, {
          write: () => answer.promise,
          item: () =>
            annotationItem(
              afterWrite("PUPR5FG5", { comment: "Blurred words" }),
            ),
        }),
      );
      const commentOf = (list: AnnotationList | null) =>
        list?.annotations.find(({ key }) => key === "PUPR5FG5")?.comment ??
        null;
      const drawn: (string | null)[] = [];
      yield* collect(service.annotationsChanged, (key) =>
        service
          .peek(key)
          .pipe(
            Effect.map((list) => drawn.push(commentOf(list?.value ?? null))),
          ),
      );
      const before = commentOf(
        (yield* service.peek("RGRPDF24"))?.value ?? null,
      );

      yield* service.editTextField("comment", "PUPR5FG5", "Blurred words");
      const saving = yield* Effect.forkChild(
        service.submitTextField("comment", "PUPR5FG5", {
          automatic: true,
        }),
        { startImmediately: true },
      );

      expect(drawn).toEqual(["Blurred words"]);
      yield* service.refresh("RGRPDF24");
      expect(commentOf((yield* service.peek("RGRPDF24"))?.value ?? null)).toBe(
        "Blurred words",
      );
      expect(drawn).not.toContain(before);

      answer.resolve(writeAccepted());
      yield* Fiber.join(saving);
      expect(drawn).not.toContain(before);
      const readResult = yield* service.read("RGRPDF24");
      expect(commentOf(readResult)).toBe("Blurred words");
    }),
);

it.effect(
  "draws the newest comment asked for behind a save in flight, and sends only that one after it",
  () =>
    Effect.gen(function* () {
      const stack = yield* scopedStack;
      const first = Promise.withResolvers<Response>();
      const sending = sends();
      const sent = sending.values;
      const stored = () =>
        afterWrite("PUPR5FG5", { comment: sent.at(-1) ?? "" });
      const { service } = yield* Effect.promise(() =>
        writable(stack, {
          write: (request) => {
            sending.push(
              String(sentBody(request.body ?? "{}").annotationComment),
            );
            return sent.length === 1 ? first.promise : writeAccepted();
          },
          children: () =>
            annotationPage(
              ROUGIER_ANNOTATIONS.map((entry) =>
                entry.key === "PUPR5FG5" && sent.length > 0 ? stored() : entry,
              ),
            ),
          item: () => annotationItem(stored()),
        }),
      );
      const drawn = service
        .peek("RGRPDF24")
        .pipe(
          Effect.map(
            (held) =>
              held?.value.annotations.find(({ key }) => key === "PUPR5FG5")
                ?.comment,
          ),
        );

      yield* service.editTextField("comment", "PUPR5FG5", "first");
      const saved = yield* Effect.forkChild(
        service.submitTextField("comment", "PUPR5FG5"),
        { startImmediately: true },
      );
      yield* sending.reached(1);
      expect(sent).toEqual(["first"]);
      yield* service.editTextField("comment", "PUPR5FG5", "second");
      yield* Effect.forkChild(service.submitTextField("comment", "PUPR5FG5"), {
        startImmediately: true,
      });
      yield* service.editTextField("comment", "PUPR5FG5", "third");
      yield* Effect.forkChild(service.submitTextField("comment", "PUPR5FG5"), {
        startImmediately: true,
      });
      const drawnResult = yield* drawn;
      expect(drawnResult).toBe("third");

      first.resolve(writeAccepted());
      yield* Fiber.join(saved);
      yield* settledDraft(service, "comment");
      expect(sent).toEqual(["first", "third"]);
      const drawnAfterSave = yield* drawn;
      expect(drawnAfterSave).toBe("third");
    }),
);

it.effect(
  "sends a comment asked for behind a save while the window is hidden",
  () =>
    Effect.gen(function* () {
      const stack = yield* scopedStack;
      vi.stubGlobal("document", { visibilityState: "hidden" });
      stack.defer(() => {
        vi.unstubAllGlobals();
      });
      const first = Promise.withResolvers<Response>();
      const sending = sends();
      const sent = sending.values;
      const { service } = yield* Effect.promise(() =>
        writable(stack, {
          write: (request) => {
            sending.push(
              String(sentBody(request.body ?? "{}").annotationComment),
            );
            return sent.length === 1 ? first.promise : writeAccepted();
          },
        }),
      );

      yield* service.editTextField("comment", "PUPR5FG5", "first");
      yield* Effect.forkChild(service.submitTextField("comment", "PUPR5FG5"), {
        startImmediately: true,
      });
      yield* sending.reached(1);
      expect(sent).toEqual(["first"]);
      yield* service.editTextField("comment", "PUPR5FG5", "second");
      const queued = yield* Effect.forkChild(
        service.submitTextField("comment", "PUPR5FG5"),
        { startImmediately: true },
      );
      first.resolve(writeAccepted());

      const queuedResult = yield* Fiber.join(queued);
      expect(queuedResult).toMatchObject({ kind: "idle" });
      expect(sent).toEqual(["first", "second"]);
    }),
);

it.effect(
  "holds a comment asked for behind a save that fails, for Save comment",
  () =>
    Effect.gen(function* () {
      const stack = yield* scopedStack;
      const first = Promise.withResolvers<Response>();
      const sending = sends();
      const sent = sending.values;
      const { service } = yield* Effect.promise(() =>
        writable(stack, {
          write: (request) => {
            sending.push(
              String(sentBody(request.body ?? "{}").annotationComment),
            );
            return first.promise;
          },
        }),
      );

      yield* service.editTextField("comment", "PUPR5FG5", "first");
      const saved = yield* Effect.forkChild(
        service.submitTextField("comment", "PUPR5FG5"),
        { startImmediately: true },
      );
      yield* sending.reached(1);
      expect(sent).toEqual(["first"]);
      yield* service.editTextField("comment", "PUPR5FG5", "second");
      const queued = yield* Effect.forkChild(
        service.submitTextField("comment", "PUPR5FG5"),
        { startImmediately: true },
      );

      first.reject(new AbortError("reader closed"));
      yield* Fiber.join(saved);
      yield* Fiber.join(queued);

      expect(sent).toEqual(["first"]);
      const textDraft = yield* service.textDraftFor("comment", "PUPR5FG5");
      expect(textDraft).toMatchObject({
        text: "second",
        manualSave: true,
        state: { kind: "failed" },
      });
    }),
);

it.effect("drops a comment draft holding what Zotero already has", () =>
  Effect.gen(function* () {
    const stack = yield* scopedStack;
    const { service, requests } = yield* Effect.promise(() => writable(stack));
    const sent = requests.length;

    const editTextFieldResult = yield* service.editTextField(
      "comment",
      "PUPR5FG5",
    );
    expect(editTextFieldResult).not.toBeNull();
    yield* service.submitTextField("comment", "PUPR5FG5", { automatic: true });
    const textDraft = yield* service.textDraftFor("comment", "PUPR5FG5");
    expect(textDraft).toBeNull();

    yield* service.editTextField("comment", "PUPR5FG5", "Second thoughts");
    yield* service.editTextField("comment", "PUPR5FG5", "");
    yield* service.submitTextField("comment", "PUPR5FG5", { automatic: true });
    const clearedDraft = yield* service.textDraftFor("comment", "PUPR5FG5");
    expect(clearedDraft).toBeNull();

    expect(
      requests.slice(sent).filter(({ method }) => method === "PATCH"),
    ).toHaveLength(0);
  }),
);

it.effect("draws nothing while an automatic comment save is in flight", () =>
  Effect.gen(function* () {
    const stack = yield* scopedStack;
    const answer = Promise.withResolvers<Response>();
    const sending = Promise.withResolvers<void>();
    let saved = "";
    const { service, repository, adjustLayerClock } = yield* Effect.promise(
      () =>
        writable(stack, {
          write: (request) => {
            saved = String(sentBody(request.body ?? "{}").annotationComment);
            sending.resolve();
            return answer.promise;
          },
          item: () =>
            annotationItem(
              afterWrite("PUPR5FG5", { comment: saved, version: 21 }),
            ),
        }),
    );
    const drawn = () => {
      const capability = repository.capabilityFor("RGRPDF24");
      const mutation = repository.mutationFor("PUPR5FG5");
      const editor = fieldEditorControls(
        capabilityBlock(capability, NOW),
        repository.textDraftFor("comment", "PUPR5FG5"),
        NOW,
      );
      return {
        verbs: cardControls({
          blocks: capabilityBlocks(capability, NOW),
          mutation,
          hasTags: false,
          type: "highlight",
        }),
        blocked: editingBlockedReason(capability, mutation, NOW),
        hint: editor.hint,
        saveDisabled: editor.saveDisabled,
      };
    };
    yield* service.editTextField("comment", "PUPR5FG5", "typed");
    const resting = drawn();
    const frames: unknown[] = [];
    yield* collect(service.annotationChanged, () =>
      Effect.sync(() => frames.push(drawn())),
    );

    yield* adjustLayerClock("1 second");
    yield* Effect.promise(() => sending.promise);
    expect(saved).toBe("typed");
    frames.push(drawn());
    answer.resolve(writeAccepted());
    yield* settledDraft(service, "comment");

    expect(frames.length).toBeGreaterThan(1);
    for (const frame of frames) expect(frame).toEqual(resting);
  }),
);

// #region tag editing sessions

it.effect(
  "draws a tag session's merged tags while it saves, and a tag undo's too",
  () =>
    Effect.gen(function* () {
      const stack = yield* scopedStack;
      const zotero = zoteroTagging("PUPR5FG5", [...TAGGED]);
      const { service } = yield* Effect.promise(() =>
        writable(stack, zotero.answers),
      );
      yield* service.openHistory("RGRPDF24");
      const drawn = service
        .peek("RGRPDF24")
        .pipe(
          Effect.map(
            (list) =>
              list?.value.annotations.find(({ key }) => key === "PUPR5FG5")
                ?.tags,
          ),
        );

      let release = zotero.holdWrites();
      yield* service.editTags("PUPR5FG5", ["review", "todo", "figure"]);
      const saving = yield* Effect.forkChild(service.submitTags("PUPR5FG5"), {
        startImmediately: true,
      });
      const drawnResult = yield* drawn;
      expect(drawnResult).toEqual(["review", "todo", "figure"]);
      release();
      yield* Fiber.join(saving);
      const drawnAfterSave = yield* drawn;
      expect(drawnAfterSave).toEqual(["review", "todo", "figure"]);

      release = zotero.holdWrites();
      const undoing = yield* Effect.forkChild(service.undo("RGRPDF24"), {
        startImmediately: true,
      });
      const drawnWhileUndoing = yield* drawn;
      expect(drawnWhileUndoing).toEqual(["review", "todo", "nlp"]);
      release();
      const undoingResult = yield* Fiber.join(undoing);
      expect(undoingResult).toMatchObject({ kind: "stepped" });
      expect(zotero.tags).toEqual(["review", "todo", { tag: "nlp", type: 1 }]);
    }),
);

it.effect(
  "saves one tag session as one PATCH of the whole list, with the precondition",
  () =>
    Effect.gen(function* () {
      const stack = yield* scopedStack;
      const zotero = zoteroTagging("PUPR5FG5", [...TAGGED]);
      const { service } = yield* Effect.promise(() =>
        writable(stack, zotero.answers),
      );

      yield* service.editTags("PUPR5FG5");
      yield* service.editTags("PUPR5FG5", [
        "review",
        "nlp",
        "todo",
        "Smith, J.",
      ]);
      yield* service.editTags("PUPR5FG5", ["review", "nlp", "Smith, J."]);
      yield* service.editTags("PUPR5FG5", [
        "review",
        "nlp",
        "Smith, J.",
        "figure",
      ]);
      expect(zotero.patches).toEqual([]);

      const submitTagsResult = yield* service.submitTags("PUPR5FG5");
      expect(submitTagsResult).toEqual({ kind: "idle" });

      expect(zotero.patches).toEqual([
        {
          version: 11,
          tags: [
            { tag: "review", type: 0 },
            { tag: "nlp", type: 1 },
            { tag: "Smith, J.", type: 0 },
            { tag: "figure", type: 0 },
          ],
        },
      ]);
      const tagDraft = yield* service.tagDraftFor("PUPR5FG5");
      expect(tagDraft).toBeNull();
      const record = (yield* service.peek("RGRPDF24"))?.value.annotations.find(
        ({ key }) => key === "PUPR5FG5",
      );
      expect(record?.tagDetails).toEqual([
        { name: "review", type: 0 },
        { name: "nlp", type: 1 },
        { name: "Smith, J.", type: 0 },
        { name: "figure", type: 0 },
      ]);
    }),
);

it.effect(
  "starts a tag session on a list read from the database while the Local API is available",
  () =>
    Effect.gen(function* () {
      const stack = yield* scopedStack;
      const zotero = zoteroTagging("PUPR5FG5", [...TAGGED]);
      const { service, client } = yield* Effect.promise(() =>
        setup(stack, zotero.answers, { key: REMEMBERED_KEY }),
      );
      client.sqlite.exec(`
    insert into tags (tagID, name) values (991, 'review'), (992, 'nlp'), (993, 'todo');
    insert into itemTags (itemID, tagID, type) values (48, 991, 0), (48, 992, 1), (48, 993, 0);
  `);
      const holdResult = yield* service.hold(["RGRPDF24"]);
      stack.use(holdResult);
      expect((yield* service.read("RGRPDF24"))?.source.kind).toBe("zotero-db");
      const capability = yield* service.capabilityFor("RGRPDF24");
      expect(capability).toEqual({
        kind: "writable",
      });

      const draft = yield* service.editTags("PUPR5FG5");

      expect(draft).toMatchObject({
        attachmentKey: "RGRPDF24",
        baseline: ["review", "nlp", "todo"],
        state: { kind: "editing" },
      });
      yield* service.editTags("PUPR5FG5", ["review", "nlp", "todo", "figure"]);
      const drawn = service.peek("RGRPDF24").pipe(
        Effect.map((list) => ({
          source: list?.value.source.kind,
          tags: list?.value.annotations.find(({ key }) => key === "PUPR5FG5")
            ?.tags,
        })),
      );
      const release = zotero.holdWrites();
      const saving = yield* Effect.forkChild(service.submitTags("PUPR5FG5"), {
        startImmediately: true,
      });
      const drawnResult = yield* drawn;
      expect(drawnResult).toEqual({
        source: "zotero-db",
        tags: ["review", "nlp", "todo", "figure"],
      });
      release();
      const savingResult = yield* Fiber.join(saving);
      expect(savingResult).toEqual({ kind: "idle" });
      expect(zotero.tags).toEqual([
        "review",
        { tag: "nlp", type: 1 },
        "todo",
        "figure",
      ]);
    }),
);

it.effect(
  "saves a comment drafted on a list read from the database while the Local API is available",
  () =>
    Effect.gen(function* () {
      const stack = yield* scopedStack;
      const zotero = zoteroTagging("PUPR5FG5", [...TAGGED]);
      const { service } = yield* Effect.promise(() =>
        setup(stack, zotero.answers, { key: REMEMBERED_KEY }),
      );
      const holdResult = yield* service.hold(["RGRPDF24"]);
      stack.use(holdResult);
      expect((yield* service.read("RGRPDF24"))?.source.kind).toBe("zotero-db");
      const capability = yield* service.capabilityFor("RGRPDF24");
      expect(capability).toEqual({
        kind: "writable",
      });

      const editTextFieldResult = yield* service.editTextField(
        "comment",
        "PUPR5FG5",
      );
      expect(editTextFieldResult).toMatchObject({
        attachmentKey: "RGRPDF24",
        baseline: "",
        state: { kind: "editing" },
      });
      yield* service.editTextField("comment", "PUPR5FG5", "Worth citing");

      const submitTextFieldResult = yield* service.submitTextField(
        "comment",
        "PUPR5FG5",
      );
      expect(submitTextFieldResult).toEqual({
        kind: "idle",
      });
      expect(zotero.comment).toBe("Worth citing");
      const textDraft = yield* service.textDraftFor("comment", "PUPR5FG5");
      expect(textDraft).toBeNull();
    }),
);

it.effect(
  "requires a choice when Zotero changed a comment drafted on a list read from the database",
  () =>
    Effect.gen(function* () {
      const stack = yield* scopedStack;
      const zotero = zoteroTagging("PUPR5FG5", [...TAGGED]);
      const { service } = yield* Effect.promise(() =>
        setup(stack, zotero.answers, { key: REMEMBERED_KEY }),
      );
      const holdResult = yield* service.hold(["RGRPDF24"]);
      stack.use(holdResult);
      expect((yield* service.read("RGRPDF24"))?.source.kind).toBe("zotero-db");
      yield* service.editTextField("comment", "PUPR5FG5", "My draft");
      zotero.changeInZotero({ comment: "Zotero note" });

      const submitTextFieldResult = yield* service.submitTextField(
        "comment",
        "PUPR5FG5",
      );
      expect(submitTextFieldResult).toEqual({
        kind: "conflict",
        conflict: {
          write: "comment",
          attempted: "My draft",
          fresh: "Zotero note",
        },
      });
      expect(zotero.comment).toBe("Zotero note");
      const textDraft = yield* service.textDraftFor("comment", "PUPR5FG5");
      expect(textDraft).toMatchObject({
        baseline: "",
        text: "My draft",
        state: { kind: "conflict", fresh: "Zotero note" },
      });
    }),
);

it.effect(
  "applies a comment again on a list read from the database while the Local API is available",
  () =>
    Effect.gen(function* () {
      const stack = yield* scopedStack;
      const zotero = zoteroTagging("PUPR5FG5", [...TAGGED]);
      const { service } = yield* Effect.promise(() =>
        setup(stack, zotero.answers, { key: REMEMBERED_KEY }),
      );
      const holdResult = yield* service.hold(["RGRPDF24"]);
      stack.use(holdResult);
      expect((yield* service.read("RGRPDF24"))?.source.kind).toBe("zotero-db");
      yield* service.editTextField("comment", "PUPR5FG5", "My draft");

      const retryTextDraftResult = yield* service.retryTextDraft(
        "comment",
        "PUPR5FG5",
      );
      expect(retryTextDraftResult).toEqual({
        kind: "idle",
      });
      expect(zotero.comment).toBe("My draft");
      const textDraft = yield* service.textDraftFor("comment", "PUPR5FG5");
      expect(textDraft).toBeNull();
    }),
);

it.effect("removes an automatic tag, as Zotero lets the user do", () =>
  Effect.gen(function* () {
    const stack = yield* scopedStack;
    const zotero = zoteroTagging("PUPR5FG5", [...TAGGED]);
    const { service } = yield* Effect.promise(() =>
      writable(stack, zotero.answers),
    );

    yield* service.editTags("PUPR5FG5", ["review", "todo"]);
    yield* service.submitTags("PUPR5FG5");

    expect(zotero.tags).toEqual(["review", "todo"]);
  }),
);

it.effect("ends a session that changed nothing with no write", () =>
  Effect.gen(function* () {
    const stack = yield* scopedStack;
    const zotero = zoteroTagging("PUPR5FG5", [...TAGGED]);
    const { service } = yield* Effect.promise(() =>
      writable(stack, zotero.answers),
    );

    yield* service.editTags("PUPR5FG5", ["review", "nlp", "todo", "figure"]);
    yield* service.editTags("PUPR5FG5", ["review", "nlp", "todo"]);

    const submitTagsResult = yield* service.submitTags("PUPR5FG5");
    expect(submitTagsResult).toEqual({ kind: "idle" });
    expect(zotero.patches).toEqual([]);
    const tagDraft = yield* service.tagDraftFor("PUPR5FG5");
    expect(tagDraft).toBeNull();
  }),
);

it.effect(
  "merges tags Zotero added and removed during the session, not overwriting them",
  () =>
    Effect.gen(function* () {
      const stack = yield* scopedStack;
      const zotero = zoteroTagging("PUPR5FG5", [...TAGGED]);
      const { service } = yield* Effect.promise(() =>
        writable(stack, zotero.answers),
      );

      yield* service.editTags("PUPR5FG5", ["review", "nlp", "todo", "figure"]);
      zotero.changeInZotero({
        tags: ["review", { tag: "nlp", type: 1 }, "from Zotero"],
      });
      yield* service.refresh("RGRPDF24");

      yield* service.submitTags("PUPR5FG5");

      expect(zotero.tags).toEqual([
        "review",
        { tag: "nlp", type: 1 },
        "from Zotero",
        "figure",
      ]);
    }),
);

it.effect(
  "re-reads after a 412 and applies the same names again, with no Write Conflict",
  () =>
    Effect.gen(function* () {
      const stack = yield* scopedStack;
      const zotero = zoteroTagging("PUPR5FG5", [...TAGGED]);
      const { service } = yield* Effect.promise(() =>
        writable(stack, zotero.answers),
      );
      let conflicts = 0;
      yield* collect(service.writeConflicts, () =>
        Effect.sync(() => (conflicts += 1)),
      );

      yield* service.editTags("PUPR5FG5", ["review", "nlp", "figure"]);
      zotero.changeInZotero({ tags: [...TAGGED, "from Zotero"] });

      const submitTagsResult = yield* service.submitTags("PUPR5FG5");
      expect(submitTagsResult).toEqual({ kind: "idle" });

      expect(zotero.patches.map(({ version }) => version)).toEqual([11, 38]);
      expect(zotero.tags).toEqual([
        "review",
        { tag: "nlp", type: 1 },
        "from Zotero",
        "figure",
      ]);
      expect(conflicts).toBe(0);
      const mutation = yield* service.mutationFor("PUPR5FG5");
      expect(mutation).toEqual({ kind: "idle" });
      const tagDraft = yield* service.tagDraftFor("PUPR5FG5");
      expect(tagDraft).toBeNull();
    }),
);

it.effect(
  "saves, conflicts, and discards a comment draft and a tag draft on one Annotation apart",
  () =>
    Effect.gen(function* () {
      const stack = yield* scopedStack;
      const zotero = zoteroTagging("PUPR5FG5", [...TAGGED]);
      const { service, adjustLayerClock } = yield* Effect.promise(() =>
        writable(stack, zotero.answers),
      );
      let conflicts = 0;
      yield* collect(service.writeConflicts, () =>
        Effect.sync(() => (conflicts += 1)),
      );

      yield* service.editTextField("comment", "PUPR5FG5", "Worth citing");
      yield* service.editTags("PUPR5FG5", ["review", "figure"]);
      yield* service.submitTags("PUPR5FG5");

      expect(zotero.tags).toEqual(["review", "figure"]);
      expect(zotero.comment).toBeUndefined();
      const textDraft = yield* service.textDraftFor("comment", "PUPR5FG5");
      expect(textDraft).toMatchObject({
        text: "Worth citing",
        state: { kind: "editing" },
      });

      yield* service.editTags("PUPR5FG5", ["review", "figure", "todo"]);
      yield* adjustLayerClock("1 second");
      yield* settledDraft(service, "comment");

      expect(zotero.comment).toBe("Worth citing");
      expect(zotero.tags).toEqual(["review", "figure"]);
      const savedDraft = yield* service.textDraftFor("comment", "PUPR5FG5");
      expect(savedDraft).toBeNull();
      const tagDraft = yield* service.tagDraftFor("PUPR5FG5");
      expect(tagDraft).toMatchObject({
        baseline: ["review", "figure"],
        names: ["review", "figure", "todo"],
        state: { kind: "editing" },
      });

      yield* service.editTextField("comment", "PUPR5FG5", "Worth citing twice");
      zotero.changeInZotero({ comment: "From Zotero" });
      yield* service.refresh("RGRPDF24");
      expect(conflicts).toBe(1);
      yield* service.submitTags("PUPR5FG5");

      expect(zotero.tags).toEqual(["review", "figure", "todo"]);
      expect(zotero.comment).toBe("From Zotero");
      const conflictedDraft = yield* service.textDraftFor(
        "comment",
        "PUPR5FG5",
      );
      expect(conflictedDraft).toMatchObject({
        text: "Worth citing twice",
        state: { kind: "conflict", fresh: "From Zotero" },
      });
      expect((yield* service.annotationState("PUPR5FG5")).mutation).toEqual({
        kind: "conflict",
        conflict: {
          write: "comment",
          attempted: "Worth citing twice",
          fresh: "From Zotero",
        },
      });

      yield* service.editTags("PUPR5FG5", ["review"]);
      yield* service.discardTagDraft("PUPR5FG5");
      const keptDraft = yield* service.textDraftFor("comment", "PUPR5FG5");
      expect(keptDraft).toMatchObject({
        text: "Worth citing twice",
      });
      yield* service.editTags("PUPR5FG5", ["review"]);
      yield* service.discardTextDraft("comment", "PUPR5FG5");
      const discardedDraft = yield* service.textDraftFor("comment", "PUPR5FG5");
      expect(discardedDraft).toBeNull();
      const mutation = yield* service.mutationFor("PUPR5FG5");
      expect(mutation).toEqual({ kind: "idle" });
      const reeditedTagDraft = yield* service.tagDraftFor("PUPR5FG5");
      expect(reeditedTagDraft).toMatchObject({
        names: ["review"],
      });
      expect(zotero.comment).toBe("From Zotero");
      expect(zotero.tags).toEqual(["review", "figure", "todo"]);
    }),
);

it.effect(
  "requires a choice when Zotero changes a drafted Quoted Text, and ends it by Apply again or Discard",
  () =>
    Effect.gen(function* () {
      const stack = yield* scopedStack;
      const zotero = zoteroTagging("PUPR5FG5", [...TAGGED]);
      const { service, requests } = yield* Effect.promise(() =>
        writable(stack, zotero.answers),
      );
      let conflicts = 0;
      yield* collect(service.writeConflicts, () =>
        Effect.sync(() => (conflicts += 1)),
      );
      const patches = (from: number) =>
        requests.slice(from).filter(({ method }) => method === "PATCH");

      yield* service.editTextField("text", "PUPR5FG5", "My correction");
      zotero.changeInZotero({ text: "Text of the new range" });
      let sent = requests.length;
      yield* service.refresh("RGRPDF24");

      expect(conflicts).toBe(1);
      const mutation = yield* service.mutationFor("PUPR5FG5");
      expect(mutation).toEqual({
        kind: "conflict",
        conflict: {
          write: "text",
          attempted: "My correction",
          fresh: "Text of the new range",
        },
      });
      yield* service.submitTextField("text", "PUPR5FG5");
      expect(patches(sent)).toEqual([]);

      yield* service.retryTextDraft("text", "PUPR5FG5");
      expect(patches(sent).map(({ body }) => sentBody(body ?? ""))).toEqual([
        { version: 38, annotationText: "My correction" },
      ]);
      expect(zotero.text).toBe("My correction");
      const textDraft = yield* service.textDraftFor("text", "PUPR5FG5");
      expect(textDraft).toBeNull();
      const appliedMutation = yield* service.mutationFor("PUPR5FG5");
      expect(appliedMutation).toEqual({ kind: "idle" });

      yield* service.editTextField("text", "PUPR5FG5", "Another correction");
      zotero.changeInZotero({ text: "Edited in Zotero's sidebar" });
      yield* service.refresh("RGRPDF24");
      expect(conflicts).toBe(2);
      sent = requests.length;
      yield* service.discardTextDraft("text", "PUPR5FG5");

      expect(patches(sent)).toEqual([]);
      expect(zotero.text).toBe("Edited in Zotero's sidebar");
      const discardedDraft = yield* service.textDraftFor("text", "PUPR5FG5");
      expect(discardedDraft).toBeNull();
      const discardedMutation = yield* service.mutationFor("PUPR5FG5");
      expect(discardedMutation).toEqual({ kind: "idle" });
    }),
);

it.effect(
  "draws a pending Text Edit as its Pending Proposal, and the confirmed text again once Zotero refuses it",
  () =>
    Effect.gen(function* () {
      const stack = yield* scopedStack;
      const zotero = zoteroTagging("PUPR5FG5", [...TAGGED]);
      const { service } = yield* Effect.promise(() =>
        writable(stack, zotero.answers),
      );
      const drawn = service
        .peek("RGRPDF24")
        .pipe(
          Effect.map(
            (list) =>
              list?.value.annotations.find(({ key }) => key === "PUPR5FG5")
                ?.text,
          ),
        );
      const confirmed = yield* drawn;

      const release = zotero.holdWrites();
      yield* service.editTextField("text", "PUPR5FG5", "Fixed ligature");
      const saving = yield* Effect.forkChild(
        service.submitTextField("text", "PUPR5FG5"),
        { startImmediately: true },
      );
      const drawnResult = yield* drawn;
      expect(drawnResult).toBe("Fixed ligature");

      zotero.changeInZotero({ text: "Edited in Zotero" });
      release();
      const savingResult = yield* Fiber.join(saving);
      expect(savingResult).toMatchObject({
        kind: "conflict",
        conflict: { write: "text" },
      });
      expect(confirmed).toBe("Identify Your Message");
      const drawnAfterConflict = yield* drawn;
      expect(drawnAfterConflict).toBe("Edited in Zotero");
    }),
);

it.effect(
  "settles a Quoted Text draft that Zotero already holds with no conflict",
  () =>
    Effect.gen(function* () {
      const stack = yield* scopedStack;
      const zotero = zoteroTagging("PUPR5FG5", [...TAGGED]);
      const { service, requests } = yield* Effect.promise(() =>
        writable(stack, zotero.answers),
      );
      let conflicts = 0;
      yield* collect(service.writeConflicts, () =>
        Effect.sync(() => (conflicts += 1)),
      );
      yield* service.editTextField("text", "PUPR5FG5", "Same words");
      zotero.changeInZotero({ text: "Same words" });
      const sent = requests.length;

      yield* service.refresh("RGRPDF24");
      yield* service.submitTextField("text", "PUPR5FG5");

      expect(conflicts).toBe(0);
      const textDraft = yield* service.textDraftFor("text", "PUPR5FG5");
      expect(textDraft).toBeNull();
      const mutation = yield* service.mutationFor("PUPR5FG5");
      expect(mutation).toEqual({ kind: "idle" });
      expect(
        requests.slice(sent).filter(({ method }) => method === "PATCH"),
      ).toEqual([]);
    }),
);

it.effect(
  "keeps the verbs live and the draft saving until the read-back lands",
  () =>
    Effect.gen(function* () {
      const stack = yield* scopedStack;
      const zotero = zoteroTagging("PUPR5FG5", [...TAGGED]);
      const { service } = yield* Effect.promise(() =>
        writable(stack, zotero.answers),
      );
      const release = zotero.holdWrites();

      yield* service.editTags("PUPR5FG5", ["review", "nlp", "todo", "figure"]);
      const saved = yield* Effect.forkChild(service.submitTags("PUPR5FG5"), {
        startImmediately: true,
      });
      yield* Effect.promise(() => zotero.patched(1));
      expect(zotero.patches).toHaveLength(1);

      expect((yield* service.tagDraftFor("PUPR5FG5"))?.state).toEqual({
        kind: "pending",
      });
      yield* service.editTags("PUPR5FG5", ["review"]);
      expect((yield* service.tagDraftFor("PUPR5FG5"))?.names).toEqual([
        "review",
        "nlp",
        "todo",
        "figure",
      ]);
      const mutation = yield* service.mutationFor("PUPR5FG5");
      expect(mutation).toEqual({
        kind: "pending",
        write: "tags",
        session: true,
      });
      const capability = yield* service.capabilityFor("RGRPDF24");
      const verbs = cardControls({
        blocks: capabilityBlocks(capability, NOW),
        mutation,
        hasTags: true,
        type: "highlight",
      });
      expect([verbs.color, verbs.comment, verbs.delete]).toMatchObject([
        { disabled: false },
        { disabled: false },
        { disabled: false },
      ]);

      let tagsWhenClosed: readonly string[] | undefined;
      yield* collect(service.annotationChanged, () =>
        Effect.gen(function* () {
          if (yield* service.tagDraftFor("PUPR5FG5")) return;
          tagsWhenClosed = (yield* service.peek(
            "RGRPDF24",
          ))?.value.annotations.find(({ key }) => key === "PUPR5FG5")?.tags;
        }),
      );
      release();
      yield* Fiber.join(saved);
      expect(tagsWhenClosed).toEqual(["review", "nlp", "todo", "figure"]);
    }),
);

it.effect("hides an old database's tag draft when the database switches", () =>
  Effect.gen(function* () {
    const stack = yield* scopedStack;
    let serverID = SERVER_ID;
    let answering = true;
    const { service, client, dbEvents, prefEvents } = yield* Effect.promise(
      () =>
        writable(
          stack,
          {
            root: () =>
              answering
                ? rootOk({ "Zotero-Server-ID": serverID })
                : unreachable(),
            children: () => annotationPage(ROUGIER_ANNOTATIONS, { serverID }),
          },
          { key: REMEMBERED_KEY },
        ),
    );
    yield* service.editTags("PUPR5FG5", ["figure"]);
    const hidden = yield* firstAnnotation(service, "hidden");

    answering = false;
    const lost = yield* nextChangeOf(service);
    prefEvents.emit("resolved-changed");
    yield* lost;
    serverID = "Zzzz11119999";
    client.sqlite.exec(
      `update settings set value = '${serverID}' where setting = 'localAPI' and key = 'serverID'`,
    );
    dbEvents.emit("changed");
    yield* service.read("RGRPDF24");

    const value = yield* Deferred.await(hidden);
    expect(value).toBe("PUPR5FG5");
    const tagDraft = yield* service.tagDraftFor("PUPR5FG5");
    expect(tagDraft).toBeNull();
  }),
);

it.effect(
  "holds a tag draft when editing becomes unavailable, and saves it after it returns",
  () =>
    Effect.gen(function* () {
      const stack = yield* scopedStack;
      const zotero = zoteroTagging("PUPR5FG5", [...TAGGED]);
      const { service, localApiService } = yield* Effect.promise(() =>
        writable(stack, zotero.answers),
      );

      yield* service.editTags("PUPR5FG5", ["review", "nlp", "todo"]);
      yield* localApiService.forgetAuthorization;
      expect((yield* service.tagDraftFor("PUPR5FG5"))?.manualSave).toBe(true);
      yield* service.editTags("PUPR5FG5", ["review", "nlp", "todo", "figure"]);
      const submitTagsResult = yield* service.submitTags("PUPR5FG5", {
        automatic: true,
      });
      expect(submitTagsResult).toEqual({
        kind: "idle",
      });
      const tagDraft = yield* service.tagDraftFor("PUPR5FG5");
      expect(tagDraft).toMatchObject({
        names: ["review", "nlp", "todo", "figure"],
        held: true,
        state: { kind: "editing" },
      });
      const editTagsResult = yield* service.editTags("FDRFQ7C2");
      expect(editTagsResult).toBeNull();

      expect(zotero.patches).toEqual([]);

      yield* localApiService.authorize;
      yield* Effect.promise(() => zotero.patched(1));

      expect(zotero.patches[0]?.tags.map(({ tag }) => tag)).toEqual([
        "review",
        "nlp",
        "todo",
        "figure",
      ]);
    }),
);

it.effect(
  "holds a tag save whose response was lost as unconfirmed until Save tags",
  () =>
    Effect.gen(function* () {
      const stack = yield* scopedStack;
      const zotero = zoteroTagging("PUPR5FG5", [...TAGGED]);
      let lose = true;
      const { service } = yield* Effect.promise(() =>
        writable(stack, {
          ...zotero.answers,
          write: async (request) => {
            const answer = await zotero.answers.write(request);
            if (lose) unreachable();
            return answer;
          },
        }),
      );

      yield* service.editTags("PUPR5FG5", ["review", "nlp", "todo", "figure"]);
      const submitTagsResult = yield* service.submitTags("PUPR5FG5");
      expect(submitTagsResult).toMatchObject({
        kind: "failed",
        failure: { kind: "unreachable" },
      });
      const tagDraft = yield* service.tagDraftFor("PUPR5FG5");
      expect(tagDraft).toMatchObject({
        manualSave: true,
        held: true,
        state: { kind: "failed", failure: { kind: "unreachable" } },
      });

      lose = false;
      yield* service.submitTags("PUPR5FG5", { automatic: true });
      expect(zotero.patches).toHaveLength(1);
      const manualSubmit = yield* service.submitTags("PUPR5FG5");
      expect(manualSubmit).toEqual({ kind: "idle" });
      expect(zotero.patches).toHaveLength(2);
      expect(zotero.tags).toEqual([
        "review",
        { tag: "nlp", type: 1 },
        "todo",
        "figure",
      ]);
      const savedTagDraft = yield* service.tagDraftFor("PUPR5FG5");
      expect(savedTagDraft).toBeNull();
    }),
);

it.effect(
  "saves the next session on close again once Save tags has saved a held draft",
  () =>
    Effect.gen(function* () {
      const stack = yield* scopedStack;
      const zotero = zoteroTagging("PUPR5FG5", [...TAGGED]);
      let refuse = true;
      const { service, localApiService } = yield* Effect.promise(() =>
        writable(stack, {
          ...zotero.answers,
          write: (request) =>
            refuse ? keyRejected() : zotero.answers.write(request),
        }),
      );
      yield* service.editTags("PUPR5FG5", ["review", "nlp", "todo", "figure"]);
      yield* service.submitTags("PUPR5FG5", { automatic: true });
      refuse = false;
      yield* localApiService.authorize;
      const submitTagsResult = yield* service.submitTags("PUPR5FG5");
      expect(submitTagsResult).toEqual({ kind: "idle" });
      expect(zotero.patches).toHaveLength(1);

      yield* service.editTags("PUPR5FG5", ["review", "nlp", "figure"]);
      const nextSessionSubmit = yield* service.submitTags("PUPR5FG5", {
        automatic: true,
      });
      expect(nextSessionSubmit).toEqual({
        kind: "idle",
      });
      expect(zotero.patches).toHaveLength(2);
      expect(zotero.tags).toEqual([
        "review",
        { tag: "nlp", type: 1 },
        "figure",
      ]);
      const tagDraft = yield* service.tagDraftFor("PUPR5FG5");
      expect(tagDraft).toBeNull();
    }),
);
it.effect("keeps a tag draft when Zotero deletes its Annotation", () =>
  Effect.gen(function* () {
    const stack = yield* scopedStack;
    const zotero = zoteroLibrary();
    const { service, requests } = yield* Effect.promise(() =>
      writable(stack, zotero.answers),
    );
    yield* service.editTags("PUPR5FG5", ["figure"]);
    const sent = requests.length;
    zotero.eraseInZotero("PUPR5FG5");

    yield* service.refresh("RGRPDF24");
    const saved = yield* service.submitTags("PUPR5FG5", { automatic: true });

    expect(saved).toEqual({ kind: "idle" });
    const state = yield* service.annotationState("PUPR5FG5");
    expect(state).toMatchObject({
      ...DELETED_IN_ZOTERO,
      tagDraft: { names: ["figure"] },
    });
    expect(state.tagDraft?.held, "the panel asks, not Save tags").toBeFalsy();
    const shown = yield* shownRecord(service, "PUPR5FG5");
    expect(shown).toMatchObject({
      tags: ["figure"],
    });
    expect(writesSince(requests, sent)).toEqual([]);
  }),
);

it.effect(
  "discards the tag draft with the comment draft when the Annotation is deleted",
  () =>
    Effect.gen(function* () {
      const stack = yield* scopedStack;
      const { service } = yield* Effect.promise(() => writable(stack));
      yield* service.editTextField("comment", "PUPR5FG5", "Unsaved");
      yield* service.editTags("PUPR5FG5", ["figure"]);

      yield* service.deleteAnnotation("PUPR5FG5");

      const textDraft = yield* service.textDraftFor("comment", "PUPR5FG5");
      expect(textDraft).toBeNull();
      const tagDraft = yield* service.tagDraftFor("PUPR5FG5");
      expect(tagDraft).toBeNull();
    }),
);

it.effect("discards a held tag draft and keeps the tags Zotero holds", () =>
  Effect.gen(function* () {
    const stack = yield* scopedStack;
    const zotero = zoteroTagging("PUPR5FG5", [...TAGGED]);
    const { service, localApiService } = yield* Effect.promise(() =>
      writable(stack, zotero.answers),
    );
    yield* service.editTags("PUPR5FG5", ["figure"]);
    yield* localApiService.forgetAuthorization;
    yield* service.submitTags("PUPR5FG5", { automatic: true });

    yield* service.discardTagDraft("PUPR5FG5");

    const tagDraft = yield* service.tagDraftFor("PUPR5FG5");
    expect(tagDraft).toBeNull();
    expect(zotero.patches).toEqual([]);
  }),
);

// #endregion
