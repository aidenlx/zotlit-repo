import { it } from "@effect/vitest";
import { Deferred, Effect, Exit, Fiber } from "effect";
import { describe, expect, vi } from "vitest";

import {
  bindDefaultController,
  customizeDefault,
  defaultBindingPlan,
  defaultCustomizationPresentation,
  defaultDraftEditPolicy,
} from "./default-customization.ts";
import type { Customization } from "./model.ts";

import { WorkbenchDocumentController } from "#core/document/index.ts";

const SOURCE = `---
id: paper
name: Paper
version: 1.0.0
contract: 2
language: liquid
filename: paper
---
A stable note.
`;

function harness() {
  let draft = true;
  let controller = { source: SOURCE, readOnly: true };
  let status: Customization = "idle";
  const statuses: Customization[] = [];
  const bind = vi.fn<(file: { path: string }, captured: object) => void>();
  const finish = vi.fn<() => void>();
  const materialized = Deferred.makeUnsafe<
    { file: { path: string } },
    "disk-full"
  >();
  const host = {
    current: () => ({ draft, controller }),
    status: () => status,
    setStatus: (next: Customization) => {
      status = next;
      statuses.push(next);
    },
    materialize: Deferred.await(materialized),
    bind: (file: { path: string }, captured: object) =>
      Effect.sync(() => bind(file, captured)),
    finish: Effect.sync(() => finish()),
  };
  return {
    host,
    statuses,
    bind,
    finish,
    materialized,
    leaveDraft: () => {
      draft = false;
    },
    replaceController: () => {
      controller = { source: "Other Profile", readOnly: false };
    },
  };
}

describe("Default customization", () => {
  it("keeps inspection read-only and suppresses saves until customization binds", () => {
    const inspection = defaultDraftEditPolicy(true);
    const controller = new WorkbenchDocumentController(SOURCE, {
      readOnly: inspection.readOnly,
    });
    controller.setManifestKey("name", "Typing attempt");
    expect(controller.source).toBe(SOURCE);
    expect(controller.undo()).toBe(false);
    expect(controller.redo()).toBe(false);
    expect(inspection.requestSave(false)).toBe(false);

    const editing = defaultDraftEditPolicy(false);
    controller.setReadOnly(editing.readOnly);
    controller.setManifestKey("name", "Customized");
    expect(controller.source).toContain("name: Customized");
    expect(editing.requestSave(false)).toBe(true);
    expect(editing.requestSave(true)).toBe(false);
  });

  it.effect(
    "binds the captured controller before its first native save request",
    () =>
      Effect.gen(function* () {
        let draft = true;
        let status: Customization = "idle";
        let saves = 0;
        const controller = new WorkbenchDocumentController(SOURCE, {
          readOnly: true,
        });
        controller.subscribe(({ docChanged }) => {
          if (docChanged && defaultDraftEditPolicy(draft).requestSave(false))
            saves++;
        });
        const materialized = Deferred.makeUnsafe<{
          file: { path: string };
        }>();
        const running = yield* Effect.forkChild(
          customizeDefault({
            current: () => ({ draft, controller }),
            status: () => status,
            setStatus: (next) => {
              status = next;
            },
            materialize: Deferred.await(materialized),
            bind: (_file, captured) =>
              Effect.sync(() => {
                expect(captured).toBe(controller);
                bindDefaultController(captured, SOURCE, () => {
                  throw new Error(
                    "Matching Default bytes replaced the controller",
                  );
                });
                draft = false;
              }),
            finish: Effect.void,
          }),
          { startImmediately: true },
        );
        controller.setManifestKey("name", "Inspection attempt");
        expect(controller.source).toBe(SOURCE);
        expect(saves).toBe(0);
        Deferred.doneUnsafe(
          materialized,
          Exit.succeed({
            file: { path: "templates/zotlit-profile.default.md" },
          }),
        );
        yield* Fiber.join(running);
        controller.setManifestKey("name", "Customized");
        expect(saves).toBe(1);
        expect(controller.undo()).toBe(true);
        expect(controller.redo()).toBe(true);
        expect(saves).toBe(3);
      }),
  );

  it("retains the controller for matching bytes and replaces built-in bytes with an existing Default", () => {
    expect(defaultBindingPlan(SOURCE, SOURCE)).toEqual({
      source: SOURCE,
      retainController: true,
    });
    const existing = SOURCE.replace("name: Paper", "name: Existing Default");
    expect(defaultBindingPlan(SOURCE, existing)).toEqual({
      source: existing,
      retainController: false,
    });
    const builtIn = new WorkbenchDocumentController(SOURCE, { readOnly: true });
    const retained = bindDefaultController(builtIn, SOURCE, () => {
      throw new Error("Matching bytes replaced their controller");
    });
    expect(retained).toBe(builtIn);
    expect(retained.readOnly).toBe(false);

    const replacement = bindDefaultController(
      builtIn,
      existing,
      (source) => new WorkbenchDocumentController(source),
    );
    expect(replacement).not.toBe(builtIn);
    expect(replacement.source).toBe(existing);
    expect(replacement.undo()).toBe(false);
  });

  it.each([
    ["idle", { action: "customize", disabled: false, alert: false }],
    ["pending", { action: "creating", disabled: true, alert: false }],
    ["failed", { action: "retry", disabled: false, alert: true }],
  ] as const)("presents the %s action state inline", (status, expected) => {
    expect(defaultCustomizationPresentation(status)).toEqual(expected);
  });

  it.effect(
    "binds the materialized Default to the captured controller and finishes",
    () =>
      Effect.gen(function* () {
        const h = harness();
        const running = yield* Effect.forkChild(customizeDefault(h.host), {
          startImmediately: true,
        });
        const file = { path: "templates/zotlit-profile.default.md" };
        Deferred.doneUnsafe(h.materialized, Exit.succeed({ file }));
        yield* Fiber.join(running);

        expect(h.bind).toHaveBeenCalledExactlyOnceWith(
          file,
          expect.any(Object),
        );
        expect(h.finish).toHaveBeenCalledOnce();
        expect(h.statuses).toEqual(["pending", "idle"]);
      }),
  );

  it.effect.each(["profile", "controller"] as const)(
    "keeps a newly opened %s when Default creation finishes",
    (change) =>
      Effect.gen(function* () {
        const h = harness();
        const running = yield* Effect.forkChild(customizeDefault(h.host), {
          startImmediately: true,
        });
        if (change === "profile") h.leaveDraft();
        else h.replaceController();
        Deferred.doneUnsafe(
          h.materialized,
          Exit.succeed({ file: { path: "default.md" } }),
        );
        yield* Fiber.join(running);
        expect(h.bind).not.toHaveBeenCalled();
        expect(h.finish).not.toHaveBeenCalled();
      }),
  );

  it.effect(
    "marks a creation failure and lets a later Customize attempt retry",
    () =>
      Effect.gen(function* () {
        const h = harness();
        const inspected = h.host.current();
        Deferred.doneUnsafe(h.materialized, Exit.fail("disk-full"));
        const exit = yield* Effect.exit(customizeDefault(h.host));
        expect(exit).toMatchObject({
          _tag: "Failure",
        });
        expect(h.statuses).toEqual(["pending", "failed"]);
        expect(h.host.current()).toEqual(inspected);
        expect(h.bind).not.toHaveBeenCalled();
        expect(h.finish).not.toHaveBeenCalled();

        const retried = harness();
        const running = yield* Effect.forkChild(
          customizeDefault(retried.host),
          { startImmediately: true },
        );
        Deferred.doneUnsafe(
          retried.materialized,
          Exit.succeed({ file: { path: "default.md" } }),
        );
        yield* Fiber.join(running);
        expect(retried.bind).toHaveBeenCalledOnce();
      }),
  );
});
