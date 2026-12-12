import { it } from "@effect/vitest";
import { Deferred, Effect, Exit, Fiber } from "effect";
import type { App, TFile } from "obsidian";
import { describe, expect, vi } from "vitest";

import type { UpdateResult } from "@zotlit/notes/desktop/note-feature/operations.ts";
import { NoteWriteAborted } from "@zotlit/notes/obsidian/note-feature/errors.ts";
import { stubService } from "@zotlit/plugin-kernel/__fixtures__/service-stub.ts";
import * as m from "@zotlit/plugin-messages/messages.ts";

import { originatingNoteUpdateNotice } from "./feedback.ts";
import type { OriginatingNoteHost } from "./origin-update.ts";
import { updateOriginatingNote } from "./origin-update.ts";

import { matching } from "#__fixtures__/matching.ts";
import { ObsidianViewFailed } from "#obsidian/editor/errors.ts";

function entered<A>(promise: Promise<A>) {
  const start = Deferred.makeUnsafe<void>();
  return {
    answer: () => {
      Deferred.doneUnsafe(start, Exit.void);
      return promise;
    },
    entered: Deferred.await(start),
  };
}
function originHarness() {
  const file = stubService<TFile>("TFile", {
    path: "Literature/Original.md",
    basename: "Original",
  });
  const template = stubService<TFile>("TFile", {
    path: "templates/paper.md",
    basename: "paper",
  });
  const origin = {
    file,
    template,
    indexedKey: "AAAAAAAA",
    profile: "default" as const,
  };
  let revision = 0;
  const getViewData = () => String(revision);
  const save = vi.fn(async () => {});
  const read = vi.fn(async () => getViewData());
  const getFileByPath = vi.fn<() => TFile | null>(() => file);
  const waitUntilSettled = vi.fn(async () => "settled");
  const updateNote = vi.fn<
    (
      file: TFile,
      options: Parameters<OriginatingNoteHost<never, never>["updateNote"]>[1],
    ) => Promise<UpdateResult>
  >(async () => ({ bodyUpdated: true, duplicateRegionCount: 0 }));
  const host: OriginatingNoteHost<
    never,
    ObsidianViewFailed | NoteWriteAborted
  > = {
    origin: () => origin,
    template: () => template,
    source: getViewData,
    revision: () => revision,
    save: Effect.tryPromise({
      try: () => save(),
      catch: (cause) => ObsidianViewFailed.make({ cause }),
    }),
    read: () =>
      Effect.tryPromise({
        try: () => read(),
        catch: (cause) => ObsidianViewFailed.make({ cause }),
      }),
    getFileByPath: () => Effect.sync(getFileByPath),
    waitUntilSettled: () => Effect.promise(() => waitUntilSettled()),
    updateNote: (file, options) =>
      Effect.tryPromise({
        try: () => updateNote(file, options),
        catch: (cause) => NoteWriteAborted.make({ path: file.path, cause }),
      }),
    runSync: Effect.runSync,
  };
  return {
    file,
    template,
    save,
    read,
    getFileByPath,
    waitUntilSettled,
    updateNote,
    host,
    app: stubService<App>("App", {}),
    edit: () => {
      revision++;
    },
    view: {
      getViewData,
      updateOriginatingNote: () => updateOriginatingNote(host),
    },
  };
}
describe("originating-note update sequencing", () => {
  it.effect.each(["rejected", "not-written"])(
    "reports a %s save without updating the note",
    (failure) =>
      Effect.gen(function* () {
        const h = originHarness();
        const save = h.save;
        if (failure === "rejected")
          save.mockRejectedValue(new Error("disk full"));
        else h.read.mockResolvedValue("previously saved template");
        const updateOriginatingNoteResult =
          yield* h.view.updateOriginatingNote();
        expect(updateOriginatingNoteResult).toEqual({
          outcome: "save-failed",
          name: "Original",
        });
        expect(h.updateNote).not.toHaveBeenCalled();
      }),
  );

  it.effect.each(["deleted", "replaced"])(
    "refuses an origin that is %s while the template compiles",
    (change) =>
      Effect.gen(function* () {
        const h = originHarness();
        const compilation = Promise.withResolvers<"settled">();
        const compiling = entered(compilation.promise);
        h.waitUntilSettled.mockImplementation(compiling.answer);
        const updating = yield* Effect.forkChild(
          h.view.updateOriginatingNote(),
          { startImmediately: true },
        );
        yield* compiling.entered;
        expect(h.waitUntilSettled).toHaveBeenCalledOnce();
        h.getFileByPath.mockReturnValue(
          change === "deleted"
            ? null
            : stubService<TFile>("TFile", { path: h.file.path }),
        );
        compilation.resolve("settled");
        const updatingResult = yield* Fiber.join(updating);
        expect(updatingResult).toEqual({
          outcome: "unavailable",
          name: "Original",
        });
        expect(h.updateNote).not.toHaveBeenCalled();
      }),
  );

  it.effect(
    "names a successful metadata-only result and retains update failures",
    () =>
      Effect.gen(function* () {
        const h = originHarness();
        h.updateNote.mockResolvedValueOnce({
          bodyUpdated: false,
          duplicateRegionCount: 0,
          noManagedBlock: true,
        });
        const result = yield* h.view.updateOriginatingNote();
        expect(result).toMatchObject({
          outcome: "updated",
          name: "Original",
          result: { bodyUpdated: false, noManagedBlock: true },
        });
        expect(originatingNoteUpdateNotice(h.app, result)).toContain(
          "Original",
        );
        expect(originatingNoteUpdateNotice(h.app, result)).toContain(
          m.notice_updated_note_no_managed_block(),
        );
        const error = new Error("write failed");
        h.updateNote.mockRejectedValueOnce(error);
        const errorResult = yield* Effect.flip(h.view.updateOriginatingNote());
        expect(errorResult).toMatchObject({
          _tag: "OriginatingNoteUpdateError",
          note: "Original",
          cause: error,
        });
      }),
  );

  it.effect("keeps the existing template diagnostic on a refused update", () =>
    Effect.gen(function* () {
      const h = originHarness();
      const result = {
        bodyUpdated: false,
        duplicateRegionCount: 0,
        diagnostic: {
          code: "missing-literature-note-template" as const,
          document: "missing.md",
          hint: "Restore the template",
        },
      };
      h.updateNote.mockResolvedValueOnce(result);
      const outcome = yield* h.view.updateOriginatingNote();
      expect(outcome).toEqual({ outcome: "refused", name: "Original", result });
      expect(originatingNoteUpdateNotice(h.app, outcome)).toBe(
        m.notice_literature_note_template_missing({ document: "missing.md" }),
      );
    }),
  );

  it.effect(
    "rejects an edit saved during the final disk read after compilation settled",
    () =>
      Effect.gen(function* () {
        const h = originHarness();
        h.read
          .mockImplementationOnce(async () => h.view.getViewData())
          .mockImplementationOnce(async () => {
            h.edit();
            return h.view.getViewData();
          });
        const updateOriginatingNoteResult =
          yield* h.view.updateOriginatingNote();
        expect(updateOriginatingNoteResult).toEqual({
          outcome: "not-ready",
          name: "Original",
        });
        expect(h.updateNote).not.toHaveBeenCalled();
      }),
  );

  it.effect(
    "guards the originating target when the note operation reaches its write boundary",
    () =>
      Effect.gen(function* () {
        const h = originHarness();
        h.updateNote.mockImplementationOnce(async (_file, options) => {
          h.getFileByPath.mockReturnValue(
            stubService<TFile>("TFile", { path: h.file.path }),
          );
          options.beforeWrite?.();
          return { bodyUpdated: true, duplicateRegionCount: 0 };
        });
        const updateOriginatingNoteResult =
          yield* h.view.updateOriginatingNote();
        expect(updateOriginatingNoteResult).toEqual({
          outcome: "unavailable",
          name: "Original",
        });
      }),
  );

  it.effect(
    "sends the user back to Customize when the note's Zotero key changed",
    () =>
      Effect.gen(function* () {
        const h = originHarness();
        h.updateNote.mockResolvedValueOnce({
          bodyUpdated: false,
          duplicateRegionCount: 0,
          diagnostic: {
            code: "literature-note-key-changed",
            hint: "",
            indexedKey: "AAAAAAAA",
            path: h.file.path,
          },
        });
        const outcome = yield* h.view.updateOriginatingNote();
        expect(outcome).toEqual({ outcome: "unavailable", name: "Original" });
        expect(originatingNoteUpdateNotice(h.app, outcome)).toBe(
          m.template_workbench_update_unavailable({ name: "Original" }),
        );
      }),
  );

  it.effect("saves and compiles before updating the captured note", () =>
    Effect.gen(function* () {
      const h = originHarness();
      const saved = Promise.withResolvers<void>();
      const saving = entered(saved.promise);
      h.save.mockImplementationOnce(saving.answer);
      const updating = yield* Effect.forkChild(h.view.updateOriginatingNote(), {
        startImmediately: true,
      });
      yield* saving.entered;
      expect(h.waitUntilSettled).not.toHaveBeenCalled();
      expect(h.updateNote).not.toHaveBeenCalled();
      saved.resolve();
      const updatingResult = yield* Fiber.join(updating);
      expect(updatingResult).toMatchObject({
        outcome: "updated",
        name: "Original",
        result: { bodyUpdated: true },
      });
      expect(h.updateNote).toHaveBeenCalledExactlyOnceWith(h.file, {
        indexedKey: "AAAAAAAA",
        scope: "full",
        profile: "default",
        beforeWrite: matching(expect.any(Function)),
      });
    }),
  );

  it.effect.each([
    "origin",
    "template",
    "revision",
    "source",
    "timeout",
  ] as const)("refuses a changed %s during compilation", (change) =>
    Effect.gen(function* () {
      const h = originHarness();
      const compiled = Promise.withResolvers<string>();
      const compiling = entered(compiled.promise);
      h.waitUntilSettled.mockImplementationOnce(compiling.answer);
      const updating = yield* Effect.forkChild(h.view.updateOriginatingNote(), {
        startImmediately: true,
      });
      yield* compiling.entered;
      if (change === "origin") h.host.origin = () => null;
      if (change === "template")
        h.host.template = () =>
          stubService<TFile>("TFile", { path: h.template.path });
      if (change === "revision") h.edit();
      if (change === "source") h.read.mockResolvedValue("old source");
      compiled.resolve(change === "timeout" ? "timeout" : "settled");
      const updatingResult = yield* Fiber.join(updating);
      expect(updatingResult).toEqual({
        outcome:
          change === "origin" || change === "template"
            ? "unavailable"
            : change === "source"
              ? "save-failed"
              : "not-ready",
        name: "Original",
      });
      expect(h.updateNote).not.toHaveBeenCalled();
    }),
  );

  it.effect("interrupts compilation before the note write", () =>
    Effect.gen(function* () {
      const h = originHarness();
      const compiled = Promise.withResolvers<string>();
      const compiling = entered(compiled.promise);
      h.waitUntilSettled.mockImplementationOnce(compiling.answer);
      const updating = yield* Effect.forkChild(h.view.updateOriginatingNote(), {
        startImmediately: true,
      });
      yield* compiling.entered;
      yield* Fiber.interrupt(updating);
      const updatingResult = yield* Fiber.await(updating);
      expect(Exit.isFailure(updatingResult)).toBe(true);
      expect(h.updateNote).not.toHaveBeenCalled();
    }),
  );
});
