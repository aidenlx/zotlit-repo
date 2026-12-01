// @vitest-environment happy-dom
import { it } from "@effect/vitest";
import { Effect, Layer, Logger, References, Stream } from "effect";
import type { App, Workspace } from "obsidian";
import { ButtonComponent, ConfirmationModal, TFile } from "obsidian";
import { expect, vi } from "vitest";

import { testNotifier } from "@zotlit/obsidian-kit/__fixtures__/notifier.ts";
import { noticeContentOf } from "@zotlit/obsidian-kit/__fixtures__/notifier.ts";
import { noticeText } from "@zotlit/obsidian-kit/notice.ts";
import { MetadataCache } from "@zotlit/obsidian-kit/obsidian-metadata-cache.ts";
import { Workspace as WorkspaceTag } from "@zotlit/obsidian-kit/obsidian-workspace.ts";
import { stubService } from "@zotlit/plugin-kernel/__fixtures__/service-stub.ts";
import * as m from "@zotlit/plugin-messages/messages.ts";
import { ZoteroPref } from "@zotlit/plugin-services/core/zotero-pref/service.ts";
import { LibraryScope } from "@zotlit/plugin-services/obsidian/library-scope/service.ts";
import { NoteIndex } from "@zotlit/plugin-services/obsidian/note-index/service.ts";
import { PluginSettings } from "@zotlit/plugin-services/obsidian/settings/service.ts";
import { objectContaining } from "@zotlit/shared/__fixtures__/matchers";
import { MissingTemplateError } from "@zotlit/templates/facade";
import { readsAnswering } from "@zotlit/zotero-reads/__fixtures__/reads.ts";
import { ZoteroReads } from "@zotlit/zotero-reads/client/service.ts";
import type {
  ZoteroReadsApi,
  ZoteroReadsState,
} from "@zotlit/zotero-reads/client/service.ts";
import { DbUnavailable } from "@zotlit/zotero-reads/contract/rpc.ts";

import type { NoteActionPorts, NoteActionServices } from "./actions-view.ts";
import {
  batchUpdateAllNotice,
  overwriteNote,
  overwriteNoteToast,
  reimportNoteToast,
  updateAll,
  updateNotes,
} from "./actions-view.ts";
import { NoteFeature } from "./service.ts";
import type { BatchUpdatePorts } from "./update-batch.ts";
import { batchUpdateNotices } from "./update-single.ts";

import { unimplementedProfileDialogServices } from "#__fixtures__/profile/dialogs.ts";
import { NoteImporter } from "#desktop/note-import/service.ts";
import { NoteWriteAborted } from "#obsidian/note-feature/errors.ts";
import { Profile } from "#obsidian/profile/service.ts";

function appStub(): App {
  return stubService<App>("App", {
    workspace: stubService<Workspace>("Workspace", { trigger: vi.fn() }),
  });
}

it.each([
  [
    "overwrite",
    () => overwriteNoteToast({ app: appStub() }).error,
    new MissingTemplateError("venue-line"),
  ],
  [
    "an overwrite's render",
    () => overwriteNoteToast({ app: appStub() }).error,
    NoteWriteAborted.make({
      path: "Books/Paper.md",
      cause: new MissingTemplateError("venue-line"),
    }),
  ],
  [
    "reimport",
    () => reimportNoteToast({ app: appStub(), path: "Books/Reading.md" }).error,
    new MissingTemplateError("venue-line"),
  ],
] as const)(
  "names the missing partial when %s fails on one",
  (_name, make, failure) => {
    const error = make();
    const notice = typeof error === "function" ? error(failure) : error;

    expect(noticeText(noticeContentOf(notice))).toContain(
      m.notice_note_missing_partial({ name: "venue-line" }),
    );
  },
);

function actions(
  feature: Partial<NoteFeature["Service"]> = {},
  database: { state: ZoteroReadsState["state"]; reads?: ZoteroReadsApi } = {
    state: "loading",
  },
) {
  const reads =
    database.reads ?? stubService<ZoteroReadsApi>("ZoteroReadsApi", {});
  const notifier = testNotifier();
  const layer: Layer.Layer<NoteActionServices> = Layer.mergeAll(
    unimplementedProfileDialogServices,
    Layer.mock(NoteFeature, feature),
    notifier.layer,
    Layer.mock(LibraryScope, {}),
    Layer.mock(MetadataCache, {}),
    Layer.mock(NoteImporter, {}),
    Layer.mock(NoteIndex, {}),
    Layer.mock(PluginSettings, {}),
    Layer.mock(Profile, {}),
    Layer.mock(WorkspaceTag, {}),
    Layer.mock(ZoteroReads, {
      current: Effect.succeed(
        stubService<ZoteroReadsState>("ZoteroReadsState", {
          state: database.state,
        }),
      ),
      changes: Stream.fromEffect(
        Effect.succeed(
          stubService<ZoteroReadsState>("ZoteroReadsState", {
            state: database.state,
          }),
        ),
      ),
      reads,
      snapshot: Effect.succeed(reads),
    }),
    Layer.mock(ZoteroPref, {}),
  );
  const app = appStub();
  const ports = stubService<NoteActionPorts>("NoteActionPorts", {
    app,
    batchUpdate: stubService<BatchUpdatePorts>("BatchUpdatePorts", {
      notices: batchUpdateNotices(app),
    }),
  });
  return { layer, ports, notices: notifier.notices };
}

const errorLogs = Effect.fnUntraced(function* <A, E, R>(
  run: Effect.Effect<A, E, R>,
) {
  const errors: {
    message: unknown;
    annotations: Readonly<Record<string, unknown>>;
  }[] = [];
  yield* run.pipe(
    Effect.provide(
      Logger.layer([
        Logger.make(({ logLevel, message, fiber }) => {
          if (logLevel !== "Error") return;
          errors.push({
            message: Array.isArray(message) ? message[0] : message,
            annotations: fiber.getRef(References.CurrentLogAnnotations),
          });
        }),
      ]),
    ),
  );
  return errors;
});

it("names the loading database that stopped an update all", () => {
  expect(batchUpdateAllNotice({ outcome: "db-unavailable" })).toBe(
    m.batch_update_db_unavailable(),
  );
});

it.effect("logs and shows an update all that failed", () =>
  Effect.gen(function* () {
    const failure = DbUnavailable.make({ message: "the read failed" });
    const harness = actions(
      {},
      {
        state: "ready",
        reads: readsAnswering({ Libraries: () => Effect.fail(failure) }),
      },
    );
    const errors = yield* errorLogs(
      updateAll(harness.ports).pipe(Effect.provide(harness.layer)),
    );
    expect(errors).toEqual([
      {
        message: "Toast reported error",
        annotations: objectContaining({ error: failure }),
      },
    ]);
    expect(harness.notices.map((notice) => notice.messages)).toEqual([
      [m.batch_update_run_failed()],
    ]);
  }),
);

const noteFile = () => Object.assign(new TFile(), { path: "Books/Paper.md" });

it.effect("updates nothing when the Update notes dialog closes", () =>
  Effect.gen(function* () {
    const update = vi.fn();
    const harness = actions({ updateNote: update });
    yield* updateNotes(
      { ...harness.ports, chooseNotes: () => Effect.succeed(null) },
      { file: noteFile(), itemKey: "1:ABCD2345" },
    ).pipe(Effect.provide(harness.layer));
    expect(update).not.toHaveBeenCalled();
  }),
);

it.effect("updates the full active note from the Update notes dialog", () =>
  Effect.gen(function* () {
    const update = vi.fn(() =>
      Effect.succeed({ bodyUpdated: false, duplicateRegionCount: 0 }),
    );
    const harness = actions({ updateNote: update });
    const file = noteFile();
    yield* updateNotes(
      {
        ...harness.ports,
        chooseNotes: (note) => Effect.succeed({ target: "note", note: note! }),
      },
      { file, itemKey: "1:ABCD2345" },
    ).pipe(Effect.provide(harness.layer));
    expect(update).toHaveBeenCalledWith(
      file,
      expect.objectContaining({ indexedKey: "1:ABCD2345", scope: "full" }),
    );
  }),
);

it.effect("runs the library-wide update from the Update notes dialog", () =>
  Effect.gen(function* () {
    const failure = DbUnavailable.make({ message: "the read failed" });
    const harness = actions(
      {},
      {
        state: "ready",
        reads: readsAnswering({ Libraries: () => Effect.fail(failure) }),
      },
    );
    const errors = yield* errorLogs(
      updateNotes({
        ...harness.ports,
        chooseNotes: () => Effect.succeed({ target: "all", create: false }),
      }).pipe(Effect.provide(harness.layer)),
    );
    expect(errors).toHaveLength(1);
  }),
);

function answerConfirmation(confirmed: boolean) {
  const opened = vi
    .spyOn(ConfirmationModal.prototype, "open")
    .mockImplementation(function (this: ConfirmationModal) {
      if (!confirmed) return this.close();
      const button = clicked.mock.calls.at(-1)![0];
      button({} as MouseEvent);
    });
  const clicked = vi.spyOn(ButtonComponent.prototype, "onClick");
  return {
    [Symbol.dispose]() {
      opened.mockRestore();
      clicked.mockRestore();
    },
  };
}

it.effect("leaves the note as it was when the user cancels the overwrite", () =>
  Effect.gen(function* () {
    using _answer = answerConfirmation(false);
    const overwrite = vi.fn<NoteFeature["Service"]["overwriteNote"]>();
    const harness = actions({ overwriteNote: overwrite });
    yield* overwriteNote(harness.ports, new TFile(), "ABCD2345").pipe(
      Effect.provide(harness.layer),
    );
    expect(overwrite).not.toHaveBeenCalled();
  }),
);

it.effect(
  "ends a confirmed overwrite whose render threw a missing partial",
  () =>
    Effect.gen(function* () {
      using _answer = answerConfirmation(true);
      const file = new TFile();
      const overwrite = vi.fn<NoteFeature["Service"]["overwriteNote"]>(() =>
        Effect.fail(
          NoteWriteAborted.make({
            path: "Books/Paper.md",
            cause: new MissingTemplateError("venue-line"),
          }),
        ),
      );
      const harness = actions({ overwriteNote: overwrite });
      yield* overwriteNote(harness.ports, file, "ABCD2345").pipe(
        Effect.provide(harness.layer),
      );
      expect(overwrite).toHaveBeenCalledExactlyOnceWith(file, "ABCD2345");
    }),
);
