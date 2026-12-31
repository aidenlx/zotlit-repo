import { it } from "@effect/vitest";
import { Effect, Fiber } from "effect";
import { assert, expect } from "vitest";

import {
  localApiDisabled,
  rootOk,
  ROUGIER_ANNOTATIONS,
} from "@zotlit/plugin-services/obsidian/zotero-local-api/__fixtures__/zotero-local-api.ts";
import type { WireAnnotation } from "@zotlit/plugin-services/obsidian/zotero-local-api/__fixtures__/zotero-local-api.ts";

import { JOIN_WINDOW_MS } from "./history.ts";
import type { AnnotationRepository, CreateOutcome } from "./service.ts";

import {
  DRAFT,
  TAGGED,
  collect,
  moved,
  scopedStack,
  writable,
  zoteroHolding,
  zoteroLibrary,
  zoteroTagging,
} from "#__fixtures__/annotation-repository.ts";

const madeKeyOf = (made: CreateOutcome) => {
  assert(made.kind === "created", "No annotation was made");
  return made.annotationKey;
};

// #region annotation history

it.effect("discards the redo steps when a new edit is recorded", () =>
  Effect.gen(function* () {
    const stack = yield* scopedStack;
    const zotero = zoteroHolding("PUPR5FG5");
    const { arrived, service } = yield* Effect.promise(() =>
      writable(stack, zotero.answers),
    );
    yield* service.openHistory("RGRPDF24");
    yield* service.patchColor("PUPR5FG5", "#ff6666");
    yield* service.undo("RGRPDF24");

    yield* service.patchColor("PUPR5FG5", "#5fb236");

    const canRedo = yield* service.canRedo("RGRPDF24");
    expect(canRedo).toBe(false);
    const redoResult = yield* service.redo("RGRPDF24");
    expect(redoResult).toEqual({ kind: "idle" });
    yield* arrived;
    expect(zotero.held?.color).toBe("#5fb236");
  }),
);

it.effect(
  "undoes where Zotero already holds the colour the undo would write",
  () =>
    Effect.gen(function* () {
      const stack = yield* scopedStack;
      const zotero = zoteroHolding("PUPR5FG5");
      const { arrived, service } = yield* Effect.promise(() =>
        writable(stack, zotero.answers),
      );
      yield* service.openHistory("RGRPDF24");
      yield* service.patchColor("PUPR5FG5", "#ff6666");

      yield* arrived;
      zotero.refuseNextWrite();
      zotero.changeInZotero({ color: "#2ea8e5" });

      const undoResult = yield* service.undo("RGRPDF24");
      expect(undoResult).toEqual({
        kind: "stepped",
        annotationKey: "PUPR5FG5",
      });
      yield* arrived;
      expect(zotero.held?.color).toBe("#2ea8e5");
      const mutation = yield* service.mutationFor("PUPR5FG5");
      expect(mutation).toEqual({ kind: "idle" });
      const canRedo = yield* service.canRedo("RGRPDF24");
      expect(canRedo).toBe(true);
    }),
);

it.effect("undoes a colour pick when Zotero changed another field of it", () =>
  Effect.gen(function* () {
    const stack = yield* scopedStack;
    const zotero = zoteroHolding("PUPR5FG5");
    const { arrived, service } = yield* Effect.promise(() =>
      writable(stack, zotero.answers),
    );
    yield* service.openHistory("RGRPDF24");
    yield* service.patchColor("PUPR5FG5", "#ff6666");

    yield* arrived;
    zotero.changeInZotero({ comment: "Read again in Zotero" });
    yield* service.refresh("RGRPDF24");

    const undoResult = yield* service.undo("RGRPDF24");
    expect(undoResult).toMatchObject({ kind: "stepped" });
    yield* arrived;
    expect(zotero.held?.color).toBe("#2ea8e5");
    expect(zotero.held?.comment).toBe("Read again in Zotero");
  }),
);

it.effect(
  "writes nothing and drops the step where Zotero holds another colour",
  () =>
    Effect.gen(function* () {
      const stack = yield* scopedStack;
      const zotero = zoteroHolding("PUPR5FG5");
      const { arrived, service } = yield* Effect.promise(() =>
        writable(stack, zotero.answers),
      );
      yield* service.openHistory("RGRPDF24");
      yield* service.patchColor("PUPR5FG5", "#ff6666");

      yield* arrived;
      zotero.changeInZotero({ color: "#5fb236" });
      yield* service.refresh("RGRPDF24");

      const undoResult = yield* service.undo("RGRPDF24");
      expect(undoResult).toEqual({
        kind: "changed",
        annotationKey: "PUPR5FG5",
      });
      yield* arrived;
      expect(zotero.held?.color).toBe("#5fb236");
      const canUndo = yield* service.canUndo("RGRPDF24");
      expect(canUndo).toBe(false);
    }),
);

it.effect("drops a step whose Annotation Zotero no longer holds", () =>
  Effect.gen(function* () {
    const stack = yield* scopedStack;
    const zotero = zoteroHolding("PUPR5FG5");
    const { arrived, service } = yield* Effect.promise(() =>
      writable(stack, zotero.answers),
    );
    yield* service.openHistory("RGRPDF24");
    yield* service.patchColor("PUPR5FG5", "#ff6666");

    yield* arrived;
    zotero.eraseInZotero();
    yield* service.refresh("RGRPDF24");

    const undoResult = yield* service.undo("RGRPDF24");
    expect(undoResult).toEqual({
      kind: "changed",
      annotationKey: "PUPR5FG5",
    });
    const canUndo = yield* service.canUndo("RGRPDF24");
    expect(canUndo).toBe(false);
  }),
);

it.effect("keeps the last 100 steps and drops the oldest first", () =>
  Effect.gen(function* () {
    const stack = yield* scopedStack;
    const zotero = zoteroHolding("PUPR5FG5");
    const { arrived, service } = yield* Effect.promise(() =>
      writable(stack, zotero.answers),
    );
    yield* service.openHistory("RGRPDF24");

    const picks = Array.from(
      { length: 101 },
      (_unused, index) => `#0000${index.toString(16).padStart(2, "0")}`,
    );
    for (const color of picks) yield* service.patchColor("PUPR5FG5", color);

    let stepped = 0;
    while ((yield* service.undo("RGRPDF24")).kind === "stepped") stepped += 1;

    expect(stepped).toBe(100);
    yield* arrived;
    expect(zotero.held?.color).toBe(picks[0]);
  }),
);

it.effect("does nothing while an undo of the same Attachment is running", () =>
  Effect.gen(function* () {
    const stack = yield* scopedStack;
    const zotero = zoteroHolding("PUPR5FG5");
    const gate = Promise.withResolvers<void>();
    let holdNext = false;
    const { arrived, service } = yield* Effect.promise(() =>
      writable(stack, {
        ...zotero.answers,
        write: async (request) => {
          if (holdNext) {
            holdNext = false;
            await gate.promise;
          }
          return zotero.answers.write(request);
        },
      }),
    );
    yield* service.openHistory("RGRPDF24");
    yield* service.patchColor("PUPR5FG5", "#ff6666");
    yield* service.patchColor("PUPR5FG5", "#5fb236");

    holdNext = true;
    const running = yield* Effect.forkChild(service.undo("RGRPDF24"), {
      startImmediately: true,
    });

    const undoResult = yield* service.undo("RGRPDF24");
    expect(undoResult).toEqual({ kind: "idle" });
    gate.resolve();
    const runningResult = yield* Fiber.join(running);
    expect(runningResult).toMatchObject({ kind: "stepped" });
    yield* arrived;
    expect(zotero.held?.color).toBe("#ff6666");
  }),
);

it.effect(
  "answers blocked and writes nothing without the Editing Capability",
  () =>
    Effect.gen(function* () {
      const stack = yield* scopedStack;
      const zotero = zoteroHolding("PUPR5FG5");
      let running = true;
      const { arrived, service } = yield* Effect.promise(() =>
        writable(stack, {
          ...zotero.answers,
          root: () => (running ? rootOk() : localApiDisabled()),
        }),
      );
      yield* service.openHistory("RGRPDF24");
      yield* service.patchColor("PUPR5FG5", "#ff6666");

      yield* arrived;
      running = false;
      yield* service.probe;

      const undoResult = yield* service.undo("RGRPDF24");
      expect(undoResult).toEqual({ kind: "blocked" });
      expect(zotero.held?.color).toBe("#ff6666");
      const canUndo = yield* service.canUndo("RGRPDF24");
      expect(canUndo).toBe(true);
    }),
);

it.effect("records nothing while no PDF view holds a history open", () =>
  Effect.gen(function* () {
    const stack = yield* scopedStack;
    const zotero = zoteroHolding("PUPR5FG5");
    const { arrived, service } = yield* Effect.promise(() =>
      writable(stack, zotero.answers),
    );

    yield* service.patchColor("PUPR5FG5", "#ff6666");
    yield* service.openHistory("RGRPDF24");

    const canUndo = yield* service.canUndo("RGRPDF24");
    expect(canUndo).toBe(false);
    const undoResult = yield* service.undo("RGRPDF24");
    expect(undoResult).toEqual({ kind: "idle" });
    yield* arrived;
    expect(zotero.held?.color).toBe("#ff6666");
  }),
);

it.effect(
  "shares one history across two views, and ends it with the last",
  () =>
    Effect.gen(function* () {
      const stack = yield* scopedStack;
      const zotero = zoteroHolding("PUPR5FG5");
      const { arrived, service } = yield* Effect.promise(() =>
        writable(stack, zotero.answers),
      );
      const changed: string[] = [];
      yield* collect(service.historyChanged, (key) =>
        Effect.sync(() => changed.push(key)),
      );

      yield* service.openHistory("RGRPDF24");
      yield* service.openHistory("RGRPDF24");
      yield* service.patchColor("PUPR5FG5", "#ff6666");

      yield* service.closeHistory("RGRPDF24");
      const canUndo = yield* service.canUndo("RGRPDF24");
      expect(canUndo).toBe(true);

      yield* service.closeHistory("RGRPDF24");
      const canUndoClosed = yield* service.canUndo("RGRPDF24");
      expect(canUndoClosed).toBe(false);
      const undoResult = yield* service.undo("RGRPDF24");
      expect(undoResult).toEqual({ kind: "idle" });
      yield* arrived;
      expect(zotero.held?.color).toBe("#ff6666");
      expect(new Set(changed)).toEqual(new Set(["RGRPDF24"]));
    }),
);

it.effect(
  "keeps the history across a Refresh and a change made in Zotero",
  () =>
    Effect.gen(function* () {
      const stack = yield* scopedStack;
      const zotero = zoteroHolding("PUPR5FG5");
      const { arrived, service } = yield* Effect.promise(() =>
        writable(stack, zotero.answers),
      );
      yield* service.openHistory("RGRPDF24");
      yield* service.patchColor("PUPR5FG5", "#ff6666");

      yield* arrived;
      zotero.changeInZotero({ comment: "Noted in Zotero" });
      yield* service.refresh("RGRPDF24");

      const canUndo = yield* service.canUndo("RGRPDF24");
      expect(canUndo).toBe(true);
      const undoResult = yield* service.undo("RGRPDF24");
      expect(undoResult).toMatchObject({
        kind: "stepped",
      });
      yield* arrived;
      expect(zotero.held?.color).toBe("#2ea8e5");
    }),
);

const INK_DRAFT = {
  type: "ink",
  color: "#5fb236",
  comment: "",
  text: "",
  pageLabel: "1",
  sortIndex: "00000|000040|00100",
  position: { pageIndex: 0, width: 2, paths: [[10, 20, 11, 21, 12, 22]] },
} as const;

it.effect(
  "puts a deleted Annotation's tags back with it, each of its own type",
  () =>
    Effect.gen(function* () {
      const stack = yield* scopedStack;
      const zotero = zoteroLibrary(
        ROUGIER_ANNOTATIONS.map((entry) =>
          entry.key === "HRK7BG32"
            ? { ...entry, tags: ["figure", { tag: "from-pdf", type: 1 }] }
            : entry,
        ),
      );
      const { arrived, service } = yield* Effect.promise(() =>
        writable(stack, zotero.answers),
      );
      yield* service.openHistory("RGRPDF24");

      yield* service.deleteAnnotation("HRK7BG32");
      yield* arrived;
      yield* service.undo("RGRPDF24");

      yield* arrived;
      expect(zotero.added()[0]?.tags).toEqual([
        "figure",
        { tag: "from-pdf", type: 1 },
      ]);
    }),
);

it.effect("takes every Annotation of one gesture in a single step", () =>
  Effect.gen(function* () {
    const stack = yield* scopedStack;
    const zotero = zoteroLibrary();
    const { arrived, service } = yield* Effect.promise(() =>
      writable(stack, zotero.answers),
    );
    yield* service.openHistory("RGRPDF24");

    const first = yield* service.createAnnotation("RGRPDF24", INK_DRAFT, {
      group: "ink-1",
    });
    yield* service.createAnnotation(
      "RGRPDF24",
      { ...INK_DRAFT, sortIndex: "00000|000040|00101" },
      { group: "ink-1" },
    );

    const undoResult = yield* service.undo("RGRPDF24");
    expect(undoResult).toEqual({
      kind: "removed",
      annotationKey: madeKeyOf(first),
      pageIndex: 0,
    });
    yield* arrived;
    expect(zotero.added()).toEqual([]);
    const canUndo = yield* service.canUndo("RGRPDF24");
    expect(canUndo).toBe(false);
  }),
);

it.effect(
  "writes nothing where one Annotation of a gesture moved in Zotero",
  () =>
    Effect.gen(function* () {
      const stack = yield* scopedStack;
      const zotero = zoteroLibrary();
      const { arrived, service, requests } = yield* Effect.promise(() =>
        writable(stack, zotero.answers),
      );
      yield* service.openHistory("RGRPDF24");
      yield* service.createAnnotation("RGRPDF24", INK_DRAFT, {
        group: "ink-1",
      });
      const second = yield* service.createAnnotation(
        "RGRPDF24",
        { ...INK_DRAFT, sortIndex: "00000|000040|00101" },
        { group: "ink-1" },
      );

      yield* arrived;
      zotero.changeInZotero(madeKeyOf(second), { color: "#a28ae5" });
      yield* service.refresh("RGRPDF24");
      const sent = requests.length;

      const undoResult = yield* service.undo("RGRPDF24");
      expect(undoResult).toEqual({
        kind: "changed",
        annotationKey: madeKeyOf(second),
      });
      yield* arrived;
      expect(zotero.added()).toHaveLength(2);
      expect(
        requests.slice(sent).filter(({ method }) => method === "DELETE"),
      ).toHaveLength(0);
      const canUndo = yield* service.canUndo("RGRPDF24");
      expect(canUndo).toBe(false);
    }),
);

it.effect(
  "records a group delete as one step in key order, over a write that landed between its deletes",
  () =>
    Effect.gen(function* () {
      const stack = yield* scopedStack;
      const zotero = zoteroLibrary();
      const held = Promise.withResolvers<void>();
      const { arrived, service } = yield* Effect.promise(() =>
        writable(stack, {
          ...zotero.answers,
          write: async (request) => {
            if (
              request.method === "DELETE" &&
              request.url.pathname.endsWith("HRK7BG32")
            ) {
              await held.promise;
            }
            return zotero.answers.write(request);
          },
        }),
      );
      yield* service.openHistory("RGRPDF24");
      const seeds = ["HRK7BG32", "C94NJNYG"].map((key) => zotero.at(key)!);

      const group = yield* Effect.forkChild(
        service.deleteAnnotations(["HRK7BG32", "C94NJNYG"]),
        { startImmediately: true },
      );
      const patchColorResult = yield* service.patchColor("PUPR5FG5", "#ff6666");
      expect(patchColorResult).toEqual({
        kind: "idle",
      });
      held.resolve();
      const groupResult = yield* Fiber.join(group);
      expect(groupResult).toEqual([{ kind: "idle" }, { kind: "idle" }]);
      yield* arrived;

      yield* service.undo("RGRPDF24");
      yield* arrived;
      expect(zotero.added()).toMatchObject(
        seeds.map(({ type, comment, position }) => ({
          type,
          comment,
          position,
        })),
      );
      expect(zotero.at("PUPR5FG5")?.color).toBe("#ff6666");
      yield* service.undo("RGRPDF24");
      yield* arrived;
      expect(zotero.at("PUPR5FG5")?.color).toBe("#2ea8e5");
      const canUndo = yield* service.canUndo("RGRPDF24");
      expect(canUndo).toBe(false);
    }),
);

it.effect(
  "drops the step where Zotero already erased the Annotation a create made",
  () =>
    Effect.gen(function* () {
      const stack = yield* scopedStack;
      const zotero = zoteroLibrary();
      const { arrived, service, requests } = yield* Effect.promise(() =>
        writable(stack, zotero.answers),
      );
      yield* service.openHistory("RGRPDF24");
      const outcome = yield* service.createAnnotation("RGRPDF24", DRAFT);
      const made = madeKeyOf(outcome);

      yield* arrived;
      zotero.eraseInZotero(made);
      yield* service.refresh("RGRPDF24");
      const sent = requests.length;

      const undoResult = yield* service.undo("RGRPDF24");
      expect(undoResult).toEqual({
        kind: "changed",
        annotationKey: made,
      });
      expect(
        requests.slice(sent).filter(({ method }) => method === "DELETE"),
      ).toHaveLength(0);
      const canUndo = yield* service.canUndo("RGRPDF24");
      expect(canUndo).toBe(false);
    }),
);

it.effect.each([
  { field: "tag", change: { tags: ["new idea"] } },
  { field: "page label", change: { pageLabel: "xii" } },
])(
  "leaves a restored Annotation that got a new $field in Zotero",
  ({ change }) =>
    Effect.gen(function* () {
      const stack = yield* scopedStack;
      const zotero = zoteroLibrary();
      const { arrived, service } = yield* Effect.promise(() =>
        writable(stack, zotero.answers),
      );
      yield* service.openHistory("RGRPDF24");
      yield* service.deleteAnnotation("HRK7BG32");
      yield* arrived;
      yield* service.undo("RGRPDF24");
      yield* arrived;
      const { key } = zotero.added()[0]!;
      zotero.changeInZotero(key, change);
      yield* service.refresh("RGRPDF24");

      const redoResult = yield* service.redo("RGRPDF24");

      expect(redoResult).toEqual({
        kind: "changed",
        annotationKey: key,
      });
      yield* arrived;
      expect(zotero.at(key)).toMatchObject(change);
    }),
);

it.effect(
  "drops the step where Zotero put the deleted Annotation back itself",
  () =>
    Effect.gen(function* () {
      const stack = yield* scopedStack;
      const zotero = zoteroLibrary();
      const { arrived, service, requests } = yield* Effect.promise(() =>
        writable(stack, zotero.answers),
      );
      yield* service.openHistory("RGRPDF24");
      yield* service.deleteAnnotation("C94NJNYG");

      yield* arrived;
      zotero.restoreInZotero("C94NJNYG");
      yield* service.refresh("RGRPDF24");
      const sent = requests.length;

      const undoResult = yield* service.undo("RGRPDF24");
      expect(undoResult).toEqual({
        kind: "changed",
        annotationKey: "C94NJNYG",
      });
      expect(
        requests.slice(sent).filter(({ method }) => method === "POST"),
      ).toHaveLength(0);
    }),
);

// #endregion

// #region geometry history

function seeded(annotationKey: string): WireAnnotation {
  const record = ROUGIER_ANNOTATIONS.find(({ key }) => key === annotationKey);
  if (!record) throw new Error(`No fixture annotation ${annotationKey}`);
  return record;
}

function movedGeometry(annotationKey: string, step = 0) {
  const { position, sortIndex } = moved(annotationKey, step);
  return { position, sortIndex };
}

it.effect("redoes a joined run of nudges as the one step it became", () =>
  Effect.gen(function* () {
    const stack = yield* scopedStack;
    const zotero = zoteroLibrary();
    const { arrived, service, adjustLayerClock } = yield* Effect.promise(() =>
      writable(stack, zotero.answers),
    );
    yield* service.openHistory("RGRPDF24");

    yield* service.patchGeometry("PUPR5FG5", moved("PUPR5FG5", 0), "keyboard");
    yield* adjustLayerClock(200);
    yield* service.patchGeometry("PUPR5FG5", moved("PUPR5FG5", 1), "keyboard");
    yield* service.undo("RGRPDF24");

    const redoResult = yield* service.redo("RGRPDF24");
    expect(redoResult).toMatchObject({ kind: "stepped" });
    yield* arrived;
    expect(zotero.at("PUPR5FG5")).toMatchObject(movedGeometry("PUPR5FG5", 1));
    const canRedo = yield* service.canRedo("RGRPDF24");
    expect(canRedo).toBe(false);
  }),
);

it.effect("discards the redo steps when a nudge joins the run on top", () =>
  Effect.gen(function* () {
    const stack = yield* scopedStack;
    const zotero = zoteroLibrary();
    const { service, adjustLayerClock } = yield* Effect.promise(() =>
      writable(stack, zotero.answers),
    );
    yield* service.openHistory("RGRPDF24");

    yield* service.patchGeometry("PUPR5FG5", moved("PUPR5FG5", 0), "keyboard");
    yield* service.patchGeometry("K3JRFLFQ", moved("K3JRFLFQ"), "keyboard");
    yield* service.undo("RGRPDF24");
    const canRedo = yield* service.canRedo("RGRPDF24");
    expect(canRedo).toBe(true);

    yield* adjustLayerClock(200);
    yield* service.patchGeometry("PUPR5FG5", moved("PUPR5FG5", 1), "keyboard");

    const canRedoAfterNudge = yield* service.canRedo("RGRPDF24");
    expect(canRedoAfterNudge).toBe(false);
    const redoResult = yield* service.redo("RGRPDF24");
    expect(redoResult).toEqual({ kind: "idle" });
  }),
);

it.effect("keeps a keyboard nudge made after the window as its own step", () =>
  Effect.gen(function* () {
    const stack = yield* scopedStack;
    const zotero = zoteroLibrary();
    const { arrived, service, adjustLayerClock } = yield* Effect.promise(() =>
      writable(stack, zotero.answers),
    );
    yield* service.openHistory("RGRPDF24");

    yield* service.patchGeometry("PUPR5FG5", moved("PUPR5FG5", 0), "keyboard");
    yield* adjustLayerClock(600);
    yield* service.patchGeometry("PUPR5FG5", moved("PUPR5FG5", 1), "keyboard");

    const undoResult = yield* service.undo("RGRPDF24");
    expect(undoResult).toMatchObject({ kind: "stepped" });
    yield* arrived;
    expect(zotero.at("PUPR5FG5")).toMatchObject(movedGeometry("PUPR5FG5", 0));
    const firstNudgeUndo = yield* service.undo("RGRPDF24");
    expect(firstNudgeUndo).toMatchObject({ kind: "stepped" });
    yield* arrived;
    expect(zotero.at("PUPR5FG5")).toMatchObject({
      position: seeded("PUPR5FG5").position,
      sortIndex: seeded("PUPR5FG5").sortIndex,
    });
  }),
);

it.effect(
  "keeps a keyboard nudge made at the window's own edge as its own step",
  () =>
    Effect.gen(function* () {
      const stack = yield* scopedStack;
      const zotero = zoteroLibrary();
      const { arrived, service, adjustLayerClock } = yield* Effect.promise(() =>
        writable(stack, zotero.answers),
      );
      yield* service.openHistory("RGRPDF24");

      yield* service.patchGeometry(
        "PUPR5FG5",
        moved("PUPR5FG5", 0),
        "keyboard",
      );
      yield* adjustLayerClock(JOIN_WINDOW_MS);
      yield* service.patchGeometry(
        "PUPR5FG5",
        moved("PUPR5FG5", 1),
        "keyboard",
      );

      const undoResult = yield* service.undo("RGRPDF24");
      expect(undoResult).toMatchObject({
        kind: "stepped",
      });
      yield* arrived;
      expect(zotero.at("PUPR5FG5")).toMatchObject(movedGeometry("PUPR5FG5", 0));
      const canUndo = yield* service.canUndo("RGRPDF24");
      expect(canUndo).toBe(true);
    }),
);

it.effect("keeps a keyboard nudge on another Annotation as its own step", () =>
  Effect.gen(function* () {
    const stack = yield* scopedStack;
    const zotero = zoteroLibrary();
    const { arrived, service, adjustLayerClock } = yield* Effect.promise(() =>
      writable(stack, zotero.answers),
    );
    yield* service.openHistory("RGRPDF24");

    yield* service.patchGeometry("PUPR5FG5", moved("PUPR5FG5"), "keyboard");
    yield* adjustLayerClock(100);
    yield* service.patchGeometry("K3JRFLFQ", moved("K3JRFLFQ"), "keyboard");

    const undoResult = yield* service.undo("RGRPDF24");
    expect(undoResult).toEqual({
      kind: "stepped",
      annotationKey: "K3JRFLFQ",
    });
    yield* arrived;
    expect(zotero.at("K3JRFLFQ")).toMatchObject({
      position: seeded("K3JRFLFQ").position,
      sortIndex: seeded("K3JRFLFQ").sortIndex,
    });
    expect(zotero.at("PUPR5FG5")).toMatchObject(movedGeometry("PUPR5FG5"));
    const canUndo = yield* service.canUndo("RGRPDF24");
    expect(canUndo).toBe(true);
  }),
);

it.effect("keeps a pointer Geometry Edit out of a run of keyboard nudges", () =>
  Effect.gen(function* () {
    const stack = yield* scopedStack;
    const zotero = zoteroLibrary();
    const { arrived, service, adjustLayerClock } = yield* Effect.promise(() =>
      writable(stack, zotero.answers),
    );
    yield* service.openHistory("RGRPDF24");

    yield* service.patchGeometry("PUPR5FG5", moved("PUPR5FG5", 0), "keyboard");
    yield* adjustLayerClock(100);
    yield* service.patchGeometry("PUPR5FG5", moved("PUPR5FG5", 1), "pointer");

    const undoResult = yield* service.undo("RGRPDF24");
    expect(undoResult).toMatchObject({ kind: "stepped" });
    yield* arrived;
    expect(zotero.at("PUPR5FG5")).toMatchObject(movedGeometry("PUPR5FG5", 0));
    const canUndo = yield* service.canUndo("RGRPDF24");
    expect(canUndo).toBe(true);
  }),
);

// #endregion

// #region comment editing sessions

const saved = Effect.fnUntraced(function* (
  harness: Awaited<ReturnType<typeof writable>>,
) {
  yield* harness.adjustLayerClock("1 second");
  yield* harness.arrived;
});

it.effect(
  "keeps a Text Edit session and a comment session after it as two steps",
  () =>
    Effect.gen(function* () {
      const stack = yield* scopedStack;
      const zotero = zoteroHolding("PUPR5FG5");
      const original = zotero.held!.text;
      const { arrived, service } = yield* Effect.promise(() =>
        writable(stack, zotero.answers),
      );
      yield* service.openHistory("RGRPDF24");

      yield* service.editTextField("text", "PUPR5FG5", "Identify your message");
      yield* service.submitTextField("text", "PUPR5FG5");
      yield* service.editTextField("comment", "PUPR5FG5", "Worth citing");
      yield* service.submitTextField("comment", "PUPR5FG5");

      const undoResult = yield* service.undo("RGRPDF24");
      expect(undoResult).toMatchObject({
        kind: "stepped",
      });
      yield* arrived;
      expect(zotero.held?.comment ?? "").toBe("");
      expect(zotero.held?.text).toBe("Identify your message");

      const textEditUndo = yield* service.undo("RGRPDF24");
      expect(textEditUndo).toMatchObject({
        kind: "stepped",
      });
      yield* arrived;
      expect(zotero.held?.text).toBe(original);
      const canUndo = yield* service.canUndo("RGRPDF24");
      expect(canUndo).toBe(false);
    }),
);

it.effect(
  "starts a new step where the comment moved in Zotero between two saves",
  () =>
    Effect.gen(function* () {
      const stack = yield* scopedStack;
      const zotero = zoteroHolding("PUPR5FG5");
      const harness = yield* Effect.promise(() =>
        writable(stack, zotero.answers),
      );
      const { arrived, service, adjustLayerClock } = harness;
      yield* service.openHistory("RGRPDF24");

      yield* service.editTextField("comment", "PUPR5FG5", "Worth citing");
      yield* saved(harness);
      expect(zotero.held?.comment).toBe("Worth citing");

      yield* service.submitTextField("comment", "PUPR5FG5");
      zotero.changeInZotero({ comment: "Cited by Perez" });
      zotero.refuseNextWrite();
      yield* service.editTextField("comment", "PUPR5FG5", "Worth citing twice");
      yield* adjustLayerClock("1 second");
      yield* arrived;
      expect(
        (yield* service.textDraftFor("comment", "PUPR5FG5"))?.state.kind,
      ).toBe("conflict");
      yield* service.retryTextDraft("comment", "PUPR5FG5");
      yield* arrived;
      expect(zotero.held?.comment).toBe("Worth citing twice");
      yield* service.discardTextDraft("comment", "PUPR5FG5");

      const undoResult = yield* service.undo("RGRPDF24");
      expect(undoResult).toEqual({
        kind: "stepped",
        annotationKey: "PUPR5FG5",
      });
      yield* arrived;
      expect(zotero.held?.comment).toBe("Cited by Perez");

      const changedUndo = yield* service.undo("RGRPDF24");
      expect(changedUndo).toEqual({
        kind: "changed",
        annotationKey: "PUPR5FG5",
      });
      yield* arrived;
      expect(zotero.held?.comment).toBe("Cited by Perez");
    }),
);

it.effect("records no step for a comment draft discarded before it saved", () =>
  Effect.gen(function* () {
    const stack = yield* scopedStack;
    const zotero = zoteroHolding("PUPR5FG5");
    const { arrived, service, adjustLayerClock } = yield* Effect.promise(() =>
      writable(stack, zotero.answers),
    );
    yield* service.openHistory("RGRPDF24");

    yield* service.editTextField("comment", "PUPR5FG5", "Never saved");
    yield* service.discardTextDraft("comment", "PUPR5FG5");
    yield* adjustLayerClock("10 seconds");

    const canUndo = yield* service.canUndo("RGRPDF24");
    expect(canUndo).toBe(false);
    const undoResult = yield* service.undo("RGRPDF24");
    expect(undoResult).toEqual({ kind: "idle" });
    yield* arrived;
    expect(zotero.held?.comment).toBeUndefined();
  }),
);

it.effect(
  "records no step where a comment session settles on its starting text",
  () =>
    Effect.gen(function* () {
      const stack = yield* scopedStack;
      const zotero = zoteroHolding("HRK7BG32");
      const seeded = zotero.held!.comment!;
      const harness = yield* Effect.promise(() =>
        writable(stack, zotero.answers),
      );
      const { arrived, service } = harness;
      yield* service.openHistory("RGRPDF24");

      yield* service.editTextField("comment", "HRK7BG32", `${seeded} and slow`);
      yield* saved(harness);
      expect(zotero.held?.comment).toBe(`${seeded} and slow`);

      yield* service.editTextField("comment", "HRK7BG32", seeded);
      yield* saved(harness);
      expect(zotero.held?.comment).toBe(seeded);

      const canUndo = yield* service.canUndo("RGRPDF24");
      expect(canUndo).toBe(false);
      const undoResult = yield* service.undo("RGRPDF24");
      expect(undoResult).toEqual({ kind: "idle" });
      yield* arrived;
      expect(zotero.held?.comment).toBe(seeded);
    }),
);

it.effect(
  "does nothing while the Annotation the top step touches is being edited",
  () =>
    Effect.gen(function* () {
      const stack = yield* scopedStack;
      const zotero = zoteroHolding("PUPR5FG5");
      const harness = yield* Effect.promise(() =>
        writable(stack, zotero.answers),
      );
      const { arrived, service } = harness;
      yield* service.openHistory("RGRPDF24");

      yield* service.editTextField("comment", "PUPR5FG5", "Half typed");
      yield* saved(harness);
      expect(zotero.held?.comment).toBe("Half typed");

      yield* service.editTextField("comment", "PUPR5FG5");
      const undoResult = yield* service.undo("RGRPDF24");
      expect(undoResult).toEqual({ kind: "idle" });
      yield* arrived;
      expect(zotero.held?.comment).toBe("Half typed");
      const canUndo = yield* service.canUndo("RGRPDF24");
      expect(canUndo).toBe(false);

      yield* service.submitTextField("comment", "PUPR5FG5");
      const canUndoAfterSubmit = yield* service.canUndo("RGRPDF24");
      expect(canUndoAfterSubmit).toBe(true);

      const undoAfterSubmit = yield* service.undo("RGRPDF24");
      expect(undoAfterSubmit).toEqual({
        kind: "stepped",
        annotationKey: "PUPR5FG5",
      });
      yield* arrived;
      expect(zotero.held?.comment).toBe("");
    }),
);

it.effect(
  "discards the redo steps when a comment session moves its own step",
  () =>
    Effect.gen(function* () {
      const stack = yield* scopedStack;
      const zotero = zoteroHolding("PUPR5FG5");
      const harness = yield* Effect.promise(() =>
        writable(stack, zotero.answers),
      );
      const { arrived, service } = harness;
      yield* service.openHistory("RGRPDF24");

      yield* service.editTextField("comment", "PUPR5FG5", "Worth citing");
      yield* saved(harness);
      yield* service.submitTextField("comment", "PUPR5FG5");
      yield* service.patchColor("HRK7BG32", "#ff6666");
      yield* service.undo("RGRPDF24");
      const seededColor = zotero.heldOf("HRK7BG32")!.color;
      const canRedo = yield* service.canRedo("RGRPDF24");
      expect(canRedo).toBe(true);

      yield* service.editTextField("comment", "PUPR5FG5", "Worth citing twice");
      yield* saved(harness);
      yield* service.submitTextField("comment", "PUPR5FG5");

      const canRedoAfterSession = yield* service.canRedo("RGRPDF24");
      expect(canRedoAfterSession).toBe(false);
      const redoResult = yield* service.redo("RGRPDF24");
      expect(redoResult).toEqual({ kind: "idle" });
      yield* arrived;
      expect(zotero.heldOf("HRK7BG32")?.color).toBe(seededColor);
    }),
);

it.effect(
  "records a colour pick after a comment session as a step of its own",
  () =>
    Effect.gen(function* () {
      const stack = yield* scopedStack;
      const zotero = zoteroHolding("PUPR5FG5");
      const { arrived, service, adjustLayerClock } = yield* Effect.promise(() =>
        writable(stack, zotero.answers),
      );
      yield* service.openHistory("RGRPDF24");

      yield* service.editTextField("comment", "PUPR5FG5", "Noted");
      yield* adjustLayerClock("1 second");
      yield* service.submitTextField("comment", "PUPR5FG5");
      yield* service.patchColor("PUPR5FG5", "#ff6666");

      const undoResult = yield* service.undo("RGRPDF24");
      expect(undoResult).toMatchObject({
        kind: "stepped",
      });
      yield* arrived;
      expect(zotero.held?.color).toBe("#2ea8e5");
      expect(zotero.held?.comment).toBe("Noted");

      const commentUndo = yield* service.undo("RGRPDF24");
      expect(commentUndo).toMatchObject({
        kind: "stepped",
      });
      yield* arrived;
      expect(zotero.held?.comment).toBe("");
      expect(zotero.held?.color).toBe("#2ea8e5");
    }),
);

// #endregion

// #region tag session history

const saveTags = (
  service: AnnotationRepository["Service"],
  names: readonly string[],
) =>
  Effect.gen(function* () {
    yield* service.editTags("PUPR5FG5", names);
    const submitTagsResult = yield* service.submitTags("PUPR5FG5");
    expect(submitTagsResult).toEqual({ kind: "idle" });
  });

it.effect(
  "keeps the tags Zotero changed after the session when it is undone",
  () =>
    Effect.gen(function* () {
      const stack = yield* scopedStack;
      const zotero = zoteroTagging("PUPR5FG5", [...TAGGED]);
      const { arrived, service } = yield* Effect.promise(() =>
        writable(stack, zotero.answers),
      );
      yield* service.openHistory("RGRPDF24");
      yield* saveTags(service, ["review", "nlp", "figure", "draft"]);

      zotero.changeInZotero({
        tags: ["review", { tag: "nlp", type: 1 }, "figure", "from Zotero"],
      });
      yield* service.refresh("RGRPDF24");

      const undoResult = yield* service.undo("RGRPDF24");
      expect(undoResult).toMatchObject({
        kind: "stepped",
      });
      yield* arrived;
      expect(zotero.tags).toEqual([
        "review",
        { tag: "nlp", type: 1 },
        "from Zotero",
        "todo",
      ]);
    }),
);

it.effect("redoes a tag session from the undo's own confirmed result", () =>
  Effect.gen(function* () {
    const stack = yield* scopedStack;
    const zotero = zoteroTagging("PUPR5FG5", [...TAGGED]);
    const { arrived, service } = yield* Effect.promise(() =>
      writable(stack, zotero.answers),
    );
    yield* service.openHistory("RGRPDF24");
    yield* saveTags(service, ["review", "figure"]);
    yield* service.undo("RGRPDF24");

    const redoResult = yield* service.redo("RGRPDF24");
    expect(redoResult).toEqual({
      kind: "stepped",
      annotationKey: "PUPR5FG5",
    });
    yield* arrived;
    expect(zotero.tags).toEqual(["review", "figure"]);
    const undoResult = yield* service.undo("RGRPDF24");
    expect(undoResult).toMatchObject({ kind: "stepped" });
    yield* arrived;
    expect(zotero.tags).toEqual(["review", { tag: "nlp", type: 1 }, "todo"]);
  }),
);

it.effect(
  "takes a tag step with no write where Zotero already holds what the undo would write",
  () =>
    Effect.gen(function* () {
      const stack = yield* scopedStack;
      const zotero = zoteroTagging("PUPR5FG5", [...TAGGED]);
      const { arrived, service } = yield* Effect.promise(() =>
        writable(stack, zotero.answers),
      );
      yield* service.openHistory("RGRPDF24");
      yield* saveTags(service, ["review", "nlp", "figure"]);
      const sent = zotero.patches.length;

      zotero.changeInZotero({ tags: [...TAGGED] });
      yield* service.refresh("RGRPDF24");

      const undoResult = yield* service.undo("RGRPDF24");
      expect(undoResult).toEqual({
        kind: "stepped",
        annotationKey: "PUPR5FG5",
      });
      yield* arrived;
      expect(zotero.patches).toHaveLength(sent);
      const canUndo = yield* service.canUndo("RGRPDF24");
      expect(canUndo).toBe(false);
    }),
);

// #endregion
