import type { LiteratureNoteProfile } from "#obsidian/profile/service.ts";
import { it } from "@effect/vitest";
import { Deferred, Effect, Layer } from "effect";
import type { App } from "obsidian";
import { TFile } from "obsidian";
import { expect, vi } from "vitest";

import type { Item } from "@zotlit/db";
import { testNotifier } from "@zotlit/obsidian-kit/__fixtures__/notifier.ts";
import type { ProfileId } from "@zotlit/obsidian-kit/profile-stamp.ts";
import { stubService } from "@zotlit/plugin-kernel/__fixtures__/service-stub.ts";
// @vitest-environment happy-dom
import {
  objectContaining,
  stringContaining,
} from "@zotlit/shared/__fixtures__/matchers";
import { MissingTemplateError } from "@zotlit/templates/facade";

import type { PlannedCreationProfile } from "./creation-planning.ts";
import type {
  InteractiveCreationOptions,
  InteractiveCreationPorts,
} from "./creation-view.ts";
import { createThroughSelection } from "./creation-view.ts";
import { NoteFeature } from "./service.ts";
import type { CreationProfileSelection } from "./types.ts";

import { interruptedWithin } from "#__fixtures__/note-feature/interrupt.ts";
import { unimplementedProfileDialogServices } from "#__fixtures__/profile/dialogs.ts";
import { profilePicker } from "#__fixtures__/profile/picker.ts";
import { ProfileOperationError } from "#obsidian/profile/service.ts";

const picker = profilePicker();

const BOOKS = "Bk3Qn7XvT2Lp" as ProfileId;
const MATCH_REASON = "Item type is Book";
const BOOK_PROFILE = {
  id: BOOKS,
  label: "Books",
  document: "books.md",
  path: "templates/books.md",
  bindings: {},
  match: {
    state: "all",
    summary: "All items",
    tree: { and: [] },
  },
} satisfies LiteratureNoteProfile;
const ITEM = { indexedKey: "ABCD2345" } as Item;

function booksPreview(
  overrides: Partial<PlannedCreationProfile> = {},
): PlannedCreationProfile {
  const file = noteAt(overrides.path ?? "Books/Paper.md");
  return {
    selector: BOOKS,
    label: "Books",
    folder: "Books",
    citationStyle: null,
    document: "books.md",
    path: "Books/Paper.md",
    create: vi.fn(() => Effect.succeed({ outcome: "created" as const, file })),
    ...overrides,
  };
}

function creation(
  selection: CreationProfileSelection,
  previews: readonly PlannedCreationProfile[],
  ports: Partial<InteractiveCreationPorts> = {},
) {
  const feature = {
    planCreations: vi.fn<NoteFeature["Service"]["planCreations"]>((keys) =>
      Effect.succeed(
        new Map(keys.map((key) => [key, { item: ITEM, selection, previews }])),
      ),
    ),
    createNote: vi.fn<NoteFeature["Service"]["createNote"]>(),
  };
  const app = stubService<App>("App", {
    keymap: stubService<App["keymap"]>("Keymap", {
      pushScope: vi.fn(),
      popScope: vi.fn(),
    }),
  });
  const notifier = testNotifier();
  return {
    app,
    feature,
    notifier,
    ports: {
      app,
      installedStyles: Effect.succeed([]),
      createProfile: vi.fn(),
      importProfile: vi.fn(),
      recoveryApp: app,
      ...ports,
    } satisfies InteractiveCreationPorts,
    layer: Layer.mergeAll(
      unimplementedProfileDialogServices,
      Layer.mock(NoteFeature, feature),
      notifier.layer,
    ),
  };
}

const run = Effect.fnUntraced(function* (
  harness: ReturnType<typeof creation>,
  options?: InteractiveCreationOptions,
) {
  const context = yield* Layer.build(harness.layer);
  const created = yield* createThroughSelection(
    harness.ports,
    ITEM,
    options,
  ).pipe(Effect.provideContext(context));
  return created;
});

const start = (harness: ReturnType<typeof creation>) =>
  run(harness).pipe(Effect.forkDetach({ startImmediately: true }));

it.effect(
  "creates a note from the New profile dialog's prepared callback without re-resolving its path",
  () =>
    Effect.gen(function* () {
      const file = noteAt("Reading/Paper-7cx.md");
      let writes = 0;
      const create = Effect.sync(() => {
        writes += 1;
        return { outcome: "created" as const, file };
      });
      const createProfile = vi.fn(() =>
        Effect.succeed({
          profile: { ...BOOK_PROFILE, label: "Reading" },
          preview: { path: file.path, properties: {}, body: "Body", create },
        }),
      );
      const harness = creation(
        { selector: "default", source: "bound", shouldAsk: true },
        [],
        { createProfile },
      );
      picker.answers({ action: "new" });
      const harnessResult = yield* run(harness);
      expect(harnessResult).toEqual({
        file,
        under: { label: "Reading" },
      });
      expect(createProfile).toHaveBeenCalledWith({
        indexedKey: "ABCD2345",
        useForNote: true,
      });
      expect(writes).toBe(1);
      expect(harness.feature.planCreations).toHaveBeenCalledOnce();
      expect(harness.feature.createNote).not.toHaveBeenCalled();
    }),
);

it.effect(
  "stops the New profile dialog's note write when the creation is interrupted",
  () =>
    Effect.gen(function* () {
      const file = noteAt("Reading/Paper-7cx.md");
      const entered = yield* Deferred.make<void>();
      let stopped = false;
      const create = Deferred.succeed(entered, undefined).pipe(
        Effect.andThen(Effect.never),
        Effect.onInterrupt(() =>
          Effect.sync(() => {
            stopped = true;
          }),
        ),
        Effect.as({ outcome: "created" as const, file }),
      );
      const createProfile = vi.fn(() =>
        Effect.succeed({
          profile: { ...BOOK_PROFILE, label: "Reading" },
          preview: { path: file.path, properties: {}, body: "Body", create },
        }),
      );
      const harness = creation(
        { selector: "default", source: "bound", shouldAsk: true },
        [],
        { createProfile },
      );
      picker.answers({ action: "new" });
      const fiber = yield* start(harness);
      yield* Deferred.await(entered);
      const interruptedWithinResult = yield* interruptedWithin(fiber);
      expect(interruptedWithinResult).toBe(true);
      expect(stopped).toBe(true);
    }),
);

it.effect(
  "opens overlap with every candidate identity, a visible reason, and frozen previews",
  () =>
    Effect.gen(function* () {
      const preview = booksPreview();
      const papers = {
        ...BOOK_PROFILE,
        id: "Rz9Wm4YfH6Kd" as ProfileId,
        label: "Papers",
      };
      const harness = creation(
        {
          selector: "default",
          source: "bound",
          shouldAsk: true,
          problem: { kind: "overlap", candidates: [BOOK_PROFILE, papers] },
        },
        [preview],
      );
      picker.answers({ id: BOOKS });
      const harnessResult = yield* run(harness);
      expect(harnessResult).toEqual({
        file: objectContaining({ path: "Books/Paper.md" }),
        under: { label: "Books" },
      });
      expect(harness.feature.planCreations).toHaveBeenCalledExactlyOnceWith(
        [ITEM.indexedKey],
        {},
      );
      expect(picker.shown).toMatchObject([
        [
          {
            id: BOOKS,
            candidate: "item",
            preselected: true,
            path: "Books/Paper.md",
          },
          { action: "new" },
        ],
      ]);
      expect(preview.create).toHaveBeenCalledOnce();
      expect(harness.feature.createNote).not.toHaveBeenCalled();
    }),
);

it.effect("creates a unique match directly", () =>
  Effect.gen(function* () {
    const preview = booksPreview();
    const harness = creation(
      {
        selector: BOOKS,
        source: "match",
        shouldAsk: false,
        reason: MATCH_REASON,
      },
      [booksPreview({ selector: "default", label: undefined }), preview],
    );
    const harnessResult = yield* run(harness, { direct: true });
    expect(harnessResult).toEqual({
      file: objectContaining({ path: "Books/Paper.md" }),
      under: { label: "Books", reason: MATCH_REASON },
    });
    expect(harness.feature.planCreations).toHaveBeenCalledExactlyOnceWith(
      [ITEM.indexedKey],
      {},
    );
    expect(picker.shown).toEqual([]);
    expect(preview.create).toHaveBeenCalledOnce();
    expect(harness.feature.createNote).not.toHaveBeenCalled();
  }),
);

it.effect("creates directly under an explicit Profile, Default included", () =>
  Effect.gen(function* () {
    const preview = booksPreview({
      selector: "default",
      label: undefined,
      path: "Literature/Paper.md",
    });
    const harness = creation(
      { selector: "default", source: "headless", shouldAsk: true },
      [preview, booksPreview()],
    );
    const harnessResult = yield* run(harness, {
      headless: "default",
      direct: true,
    });
    expect(harnessResult).toEqual({
      file: objectContaining({ path: "Literature/Paper.md" }),
      under: { label: undefined, reason: undefined },
    });
    expect(harness.feature.planCreations).toHaveBeenCalledWith(["ABCD2345"], {
      headless: "default",
    });
    expect(picker.shown).toEqual([]);
    expect(preview.create).toHaveBeenCalledOnce();
  }),
);

it.effect("creates under the bound Profile with no question", () =>
  Effect.gen(function* () {
    const file = noteAt("Literature/Paper.md");
    const harness = creation(
      { selector: "default", source: "bound", shouldAsk: false },
      [booksPreview()],
    );
    harness.feature.createNote.mockReturnValue(
      Effect.succeed({ outcome: "created", file }),
    );
    const harnessResult = yield* run(harness);
    expect(harnessResult).toStrictEqual({ file });
    expect(harness.feature.createNote).toHaveBeenCalledExactlyOnceWith(ITEM, {
      profile: "default",
    });
    expect(picker.shown).toEqual([]);
  }),
);

it.effect(
  "asks with Default preselected when no source resolves, and writes nothing on cancel",
  () =>
    Effect.gen(function* () {
      const preview = booksPreview();
      const harness = creation(
        { selector: "default", source: "bound", shouldAsk: true },
        [booksPreview({ selector: "default", label: undefined }), preview],
      );
      picker.answers(undefined);
      const harnessResult = yield* run(harness, { direct: true });
      expect(harnessResult).toBeNull();
      expect(picker.shown).toMatchObject([
        [
          {
            id: "default",
            preselected: true,
            source: "bound",
            reason: undefined,
            problem: undefined,
          },
          { id: BOOKS, preselected: false },
          { action: "new" },
        ],
      ]);
      expect(preview.create).not.toHaveBeenCalled();
      expect(harness.feature.createNote).not.toHaveBeenCalled();
    }),
);

it.effect(
  "keeps explicit recovery on the direct path when automatic selection stopped",
  () =>
    Effect.gen(function* () {
      const harness = creation(
        {
          selector: "default",
          source: "bound",
          shouldAsk: true,
          problem: { kind: "overlap", candidates: [BOOK_PROFILE] },
        },
        [
          booksPreview({ selector: "default", label: undefined }),
          booksPreview(),
        ],
      );
      picker.answers(undefined);
      const harnessResult = yield* run(harness, { direct: true });
      expect(harnessResult).toBeNull();
      expect(picker.shown).toMatchObject([
        [
          {
            id: BOOKS,
            candidate: "item",
            preselected: true,
            problem: stringContaining("Books"),
          },
          { id: "default", preselected: false },
          { action: "new" },
        ],
      ]);
      expect(harness.feature.createNote).not.toHaveBeenCalled();
    }),
);

it.effect(
  "asks for another choice when the match-selected Profile is unavailable at preparation",
  () =>
    Effect.gen(function* () {
      const unavailable = booksPreview({
        path: undefined,
        unavailable: "Template missing",
      });
      const harness = creation(
        {
          selector: BOOKS,
          source: "match",
          shouldAsk: true,
          reason: MATCH_REASON,
        },
        [booksPreview({ selector: "default", label: undefined }), unavailable],
      );
      picker.answers(undefined);
      const harnessResult = yield* run(harness, { direct: true });
      expect(harnessResult).toBeNull();
      expect(picker.shown).toMatchObject([
        [
          {
            id: BOOKS,
            preselected: true,
            source: "match",
            unavailable: "Template missing",
          },
          { id: "default", preselected: false },
          { action: "new" },
        ],
      ]);
      expect(unavailable.create).not.toHaveBeenCalled();
      expect(harness.feature.createNote).not.toHaveBeenCalled();
    }),
);

it.effect("imports from the contextual picker without creating a note", () =>
  Effect.gen(function* () {
    const importProfile = vi.fn(() => Effect.undefined);
    const harness = creation(
      { selector: "default", source: "bound", shouldAsk: true },
      [],
      { importProfile },
    );
    picker.answers({ action: "import" });
    const harnessResult = yield* run(harness);
    expect(harnessResult).toBeNull();
    expect(importProfile).toHaveBeenCalledWith({ indexedKey: "ABCD2345" });
    expect(harness.feature.createNote).not.toHaveBeenCalled();
  }),
);

it.effect("creates no note when the New profile dialog fails", () =>
  Effect.gen(function* () {
    const harness = creation(
      { selector: "default", source: "bound", shouldAsk: true },
      [],
      {
        createProfile: () =>
          Effect.fail(
            ProfileOperationError.make({
              message: "broken",
              cause: undefined,
            }),
          ),
      },
    );
    picker.answers({ action: "new" });
    const harnessResult = yield* run(harness);
    expect(harnessResult).toBeNull();
    expect(harness.feature.createNote).not.toHaveBeenCalled();
  }),
);

function noteAt(path: string): TFile {
  const file = new TFile();
  file.path = path;
  return file;
}

it.effect.each([true, false])(
  "offers the action of a failure notice only where a desktop view answers it (desktop: %s)",
  (desktop) =>
    Effect.gen(function* () {
      const harness = creation(
        {
          selector: BOOKS,
          source: "match",
          shouldAsk: false,
          reason: MATCH_REASON,
        },
        [
          booksPreview({
            create: () => Effect.fail(new MissingTemplateError("venue-line")),
          }),
        ],
        desktop ? {} : { recoveryApp: undefined },
      );
      yield* run(harness);
      const shown = harness.notifier.notices.at(-1)?.messages.at(-1);
      const actions = typeof shown === "object" ? shown.actions : undefined;
      expect(actions?.length ?? 0).toBe(desktop ? 1 : 0);
    }).pipe(Effect.scoped),
);
