import { it } from "@effect/vitest";
import { Effect, Fiber, Layer } from "effect";
import type { App } from "obsidian";
import { expect, vi } from "vitest";

import { HostFiles } from "@zotlit/host-files/obsidian/service.ts";
import { testNotifier } from "@zotlit/obsidian-kit/__fixtures__/notifier.ts";
import { SuggestModal } from "@zotlit/obsidian-kit/__mocks__/obsidian.ts";
import { stubService } from "@zotlit/plugin-kernel/__fixtures__/service-stub.ts";
import * as m from "@zotlit/plugin-messages/messages.ts";
import { LiteratureNoteTemplateError } from "@zotlit/templates/facade";

import { importProfileDialog } from "./dialogs.ts";
import { missingImportStyle } from "./import-profile-modal.ts";
import { Profile, ProfileOperationError } from "./service.ts";

import { unimplementedProfileDialogServices } from "#__fixtures__/profile/dialogs.ts";

const unreadable = ProfileOperationError.make({
  message: m.profile_import_invalid(),
  cause: new LiteratureNoteTemplateError(
    "invalid-manifest",
    "Invalid manifest: missing name",
    { recovery: "Add a name." },
  ),
});

const importing = Effect.fnUntraced(function* (
  text: string | null,
  refusal: ProfileOperationError = unreadable,
) {
  const notifier = testNotifier();
  const read: string[] = [];
  yield* importProfileDialog(
    {
      app: stubService<App>("App", {}),
      installedStyles: Effect.undefined,
    },
    { source: "file" },
  ).pipe(
    Effect.provide([
      unimplementedProfileDialogServices,
      Layer.mock(Profile, {
        prepareImport: (source) => {
          read.push(source);
          return Effect.fail(refusal);
        },
      }),
      Layer.mock(HostFiles, {
        choose: () =>
          Effect.succeed(text === null ? null : new File([text], "books.md")),
      }),
      notifier.layer,
    ]),
  );
  return { read, shown: notifier.notices.flatMap(({ messages }) => messages) };
});

it.effect("reads the text of the chosen file as the profile", () =>
  Effect.gen(function* () {
    const { read } = yield* importing("---\nname: Books\n---\n");
    expect(read).toEqual(["---\nname: Books\n---\n"]);
  }),
);

it.effect("starts the file picker in the tap that chooses a file", () =>
  Effect.gen(function* () {
    const prompt = Promise.withResolvers<SuggestModal<string>>();
    using _open = vi
      .spyOn(SuggestModal.prototype, "open")
      .mockImplementation(function (this: SuggestModal<string>) {
        prompt.resolve(this);
      });
    let started = false;
    const imported = yield* Effect.forkChild(
      importProfileDialog({
        app: stubService<App>("App", {}),
        installedStyles: Effect.undefined,
      }).pipe(
        Effect.provide([
          unimplementedProfileDialogServices,
          Layer.mock(HostFiles, {
            choose: () =>
              Effect.sync(() => {
                started = true;
                return null;
              }),
          }),
          testNotifier().layer,
        ]),
      ),
    );
    const modal = yield* Effect.promise(() => prompt.promise);
    modal.selectSuggestion("file", {} as MouseEvent);
    expect(started).toBe(true);
    yield* Fiber.join(imported);
  }),
);

it.effect("refuses an empty file, and stays silent after a cancel", () =>
  Effect.gen(function* () {
    const empty = yield* importing(" \n");
    expect(empty.read).toEqual([]);
    expect(empty.shown).toHaveLength(1);
    const canceled = yield* importing(null);
    expect(canceled).toEqual({ read: [], shown: [] });
  }),
);

it.effect.each([
  [
    "the fault that the reader of the document found",
    unreadable,
    {
      title: m.profile_import_invalid(),
      lines: [
        m.settings_profile_document_invalid({
          error: "Invalid manifest: missing name",
        }),
      ],
    },
  ],
  [
    "only the message when it is the whole cause",
    ProfileOperationError.make({
      message: m.profile_import_default(),
      cause: new Error(m.profile_import_default()),
    }),
    m.profile_import_default(),
  ],
] as const)("shows %s when an import is refused", ([, refusal, message]) =>
  Effect.gen(function* () {
    const { shown } = yield* importing("source", refusal);
    expect(shown).toEqual([message]);
  }),
);

it.each([
  { host: "has the style", styles: [{ id: "apa" }], missing: undefined },
  { host: "lacks the style", styles: [], missing: "apa" },
  { host: "cannot read styles", styles: undefined, missing: undefined },
])(
  "drops the style of an import when it is known to be missing: the host $host",
  (host) => {
    expect(missingImportStyle("apa", host.styles)).toBe(host.missing);
  },
);
