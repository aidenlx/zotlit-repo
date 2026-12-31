// @vitest-environment happy-dom
import { it } from "@effect/vitest";
import { Effect, Layer, Stream } from "effect";
import type { App, Workspace } from "obsidian";
import { ButtonComponent, ConfirmationModal, TFile } from "obsidian";
import { expect, vi } from "vitest";

import { RemovedTemplateFieldError } from "@zotlit/db/template-data";
import { testNotifier } from "@zotlit/obsidian-kit/__fixtures__/notifier.ts";
import { noticeContentOf } from "@zotlit/obsidian-kit/__fixtures__/notifier.ts";
import { communityUrl } from "@zotlit/obsidian-kit/docs-url.ts";
import { MetadataCache } from "@zotlit/obsidian-kit/obsidian-metadata-cache.ts";
import { Workspace as WorkspaceTag } from "@zotlit/obsidian-kit/obsidian-workspace.ts";
import { captureLogRecords } from "@zotlit/plugin-kernel/__fixtures__/log-capture.ts";
import { stubService } from "@zotlit/plugin-kernel/__fixtures__/service-stub.ts";
import * as m from "@zotlit/plugin-messages/messages.ts";
import { ZoteroPref } from "@zotlit/plugin-services/core/zotero-pref/service.ts";
import { LibraryScope } from "@zotlit/plugin-services/obsidian/library-scope/service.ts";
import { NoteIndex } from "@zotlit/plugin-services/obsidian/note-index/service.ts";
import { PluginSettings } from "@zotlit/plugin-services/obsidian/settings/service.ts";
import {
  objectContaining,
  stringContaining,
} from "@zotlit/shared/__fixtures__/matchers";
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
  overwriteNote,
  overwriteNoteToast,
  reimportNoteToast,
  updateAll,
} from "./actions-view.ts";
import type { BatchUpdatePorts } from "./update-batch.ts";

import { unimplementedProfileDialogServices } from "#__fixtures__/profile/dialogs.ts";
import { InertTemplateError } from "#core/template/errors.ts";
import { NoteImporter } from "#desktop/note-import/service.ts";
import { NoteWriteAborted } from "#obsidian/note-feature/errors.ts";
import { NoteFeature } from "#obsidian/note-feature/service.ts";
import {
  batchUpdateNotices,
  createNoteToast,
  updateNoteToast,
} from "#obsidian/note-feature/update-single.ts";
import { Profile } from "#obsidian/profile/service.ts";

function appStub(): App {
  return stubService<App>("App", {
    workspace: stubService<Workspace>("Workspace", { trigger: vi.fn() }),
  });
}

it.each([
  [
    "an overwrite's render",
    (app: App) => overwriteNoteToast({ app }).error,
    NoteWriteAborted.make({
      path: "Books/Paper.md",
      cause: new MissingTemplateError("venue-line"),
    }),
  ],
  [
    "reimport",
    (app: App) => reimportNoteToast({ app, path: "Books/Reading.md" }).error,
    new MissingTemplateError("venue-line"),
  ],
] as const)(
  "names the missing partial when %s fails on one",
  (_name, make, failure) => {
    const trigger = vi.fn();
    const app = stubService<App>("App", {
      workspace: stubService<Workspace>("Workspace", { trigger }),
    });
    const error = make(app);
    const notice = typeof error === "function" ? error(failure) : error;
    const [action] = noticeContentOf(notice).actions ?? [];
    action?.run();
    expect(trigger).toHaveBeenCalledWith(
      "zotlit:open-template-workbench",
      objectContaining({
        problem: objectContaining({
          diagnostic: objectContaining({
            code: "missing-partial",
            params: { name: "venue-line" },
          }),
        }),
      }),
    );
  },
);

it.each([
  {
    name: "create",
    make: (app: App) => createNoteToast({ app, recoveryApp: app }).error,
    title: m.notice_create_note_failed,
  },
  {
    name: "update",
    make: (app: App) =>
      updateNoteToast("full", { app, recoveryApp: app }).error,
    title: m.notice_update_note_failed,
  },
  {
    name: "overwrite",
    make: (app: App) => overwriteNoteToast({ app }).error,
    title: m.notice_overwrite_note_failed,
  },
  {
    name: "reimport",
    make: (app: App) =>
      reimportNoteToast({ app, path: "Books/Reading.md" }).error,
    title: m.notice_reimport_note_failed,
  },
  {
    name: "batch update",
    make: (app: App) => batchUpdateNotices(app).runFailed,
    title: m.batch_update_run_failed,
  },
])(
  "names a failed $name, and gives the cause or a way to help",
  ({ make, title }) => {
    const open = vi.fn();
    vi.stubGlobal("open", open);
    const error = make(appStub());
    const notice = (failure: unknown) =>
      noticeContentOf(typeof error === "function" ? error(failure) : error);

    expect(
      notice(InertTemplateError.make({ message: "Turn on the templates" })),
    ).toEqual({ title: title(), lines: ["Turn on the templates"] });

    expect(
      notice(new RemovedTemplateFieldError("libraryID", "groupID")),
    ).toEqual({
      title: title(),
      lines: [stringContaining("libraryID"), stringContaining("groupID")],
    });

    const unexplained = notice(new Error("EACCES"));
    expect(unexplained.title).toBe(title());
    for (const { run } of unexplained.actions ?? []) run();
    expect(open.mock.calls).toEqual([[communityUrl()]]);
    vi.unstubAllGlobals();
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
  using logs = captureLogRecords("error");
  yield* run;
  return logs.records;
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
    expect(errors).toMatchObject([
      { rawMessage: "Toast reported error", properties: { error: failure } },
    ]);
    expect(harness.notices).toHaveLength(1);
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
