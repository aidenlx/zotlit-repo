import { it } from "@effect/vitest";
import { Effect } from "effect";
import { expect } from "vitest";

import type { AnnotationRepository } from "./service.ts";

import {
  DRAFT,
  scopedStack,
  writable,
  zoteroLibrary,
} from "#__fixtures__/annotation-repository.ts";

const refused = () => new Response("Bad request", { status: 400 });

const library = Effect.fnUntraced(function* () {
  const stack = yield* scopedStack;
  const zotero = zoteroLibrary();
  const { service } = yield* Effect.promise(() =>
    writable(stack, zotero.answers),
  );
  yield* service.openHistory("RGRPDF24");
  return { zotero, service };
});

const expectNoStep = Effect.fnUntraced(function* (
  service: AnnotationRepository["Service"],
) {
  const canUndo = yield* service.canUndo("RGRPDF24");
  const canRedo = yield* service.canRedo("RGRPDF24");
  expect({ canUndo, canRedo }).toEqual({ canUndo: false, canRedo: false });
});

it.effect.each([
  ["the undo of a delete, whose create", "delete", "undo"],
  ["the undo of a create, whose delete", "create", "undo"],
  ["the redo of a delete, whose delete", "delete", "redo"],
  ["the redo of a create, whose create", "create", "redo"],
] as const)("takes %s fails first, out of both stacks", ([, edit, direction]) =>
  Effect.gen(function* () {
    const { zotero, service } = yield* library();
    if (edit === "delete") yield* service.deleteAnnotation("HRK7BG32");
    else yield* service.createAnnotation("RGRPDF24", DRAFT);
    if (direction === "redo") {
      const undone = yield* service.undo("RGRPDF24");
      expect(undone.kind).not.toBe("failed");
    }
    zotero.answerNextWrite(refused);

    const stepped = yield* service[direction]("RGRPDF24");

    expect(stepped).toMatchObject({ kind: "failed" });
    yield* expectNoStep(service);
  }),
);
