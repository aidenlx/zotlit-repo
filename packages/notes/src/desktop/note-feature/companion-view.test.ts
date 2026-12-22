// @vitest-environment happy-dom
import { it } from "@effect/vitest";
import { Effect, Layer } from "effect";
import type { App } from "obsidian";
import { TFile } from "obsidian";
import { expect, vi } from "vitest";

import type { Item, ItemRef } from "@zotlit/db";
import {
  noticeContentOf,
  testNotifier,
} from "@zotlit/obsidian-kit/__fixtures__/notifier.ts";
import { MemoryWorkspace } from "@zotlit/obsidian-kit/__fixtures__/obsidian-workspace.ts";
import { layerWorkspaceFrom } from "@zotlit/obsidian-kit/obsidian-workspace.ts";
import { unknownProfileDiagnostic } from "@zotlit/obsidian-kit/profile-stamp.ts";
import type { ProfileId } from "@zotlit/obsidian-kit/profile-stamp.ts";
import { stubService } from "@zotlit/plugin-kernel/__fixtures__/service-stub.ts";
import { ZoteroPref } from "@zotlit/plugin-services/core/zotero-pref/service.ts";
import type { ZoteroPrefSnapshot } from "@zotlit/plugin-services/core/zotero-pref/service.ts";
import { UseLedger } from "@zotlit/plugin-services/obsidian/use-ledger/service.ts";
import { readsAnswering } from "@zotlit/zotero-reads/__fixtures__/reads.ts";
import type { ReadsAnswers } from "@zotlit/zotero-reads/__fixtures__/reads.ts";
import { ZoteroReads } from "@zotlit/zotero-reads/client/service.ts";

import { followCompanionLink } from "./companion-view.ts";
import type {
  PlannedCreation,
  PlannedCreationProfile,
} from "./creation-planning.ts";
import type {
  CompanionNoteTarget,
  CreationProfileSelection,
  InteractiveCreationPorts,
} from "./index.ts";
import { companionNoteNotice } from "./index.ts";
import { NoteFeature } from "./service.ts";

import { unimplementedProfileDialogServices } from "#__fixtures__/profile/dialogs.ts";
import { profilePicker } from "#__fixtures__/profile/picker.ts";

const picker = profilePicker();

const REF: ItemRef = {
  itemID: 1,
  libraryID: 1,
  key: "ABCD2345",
  groupID: null,
  indexedKey: "ABCD2345",
};
const BOOKS = "Bk3Qn7XvT2Lp" as ProfileId;
const PAPERS = "Rz9Wm4YfH6Kd" as ProfileId;

function creationPlans(
  indexedKeys: readonly string[],
  plan: PlannedCreation,
): ReadonlyMap<string, PlannedCreation> {
  return new Map(indexedKeys.map((key) => [key, plan]));
}

interface FlowServices {
  readonly workspace: MemoryWorkspace;
  readonly excluded: string[];
  readonly readItems?: ReadsAnswers["ItemsByIndexedKeys"];
  readonly notifier: ReturnType<typeof testNotifier>;
  readonly feature: Partial<NoteFeature["Service"]>;
}

function flowLayer({
  workspace,
  excluded,
  readItems,
  notifier,
  feature,
}: FlowServices) {
  return Layer.mergeAll(
    unimplementedProfileDialogServices,
    Layer.mock(NoteFeature, feature),
    layerWorkspaceFrom(workspace),
    notifier.layer,
    Layer.mock(UseLedger, {
      withoutNoteUse: (file, open) =>
        Effect.sync(() => excluded.push(file.path)).pipe(Effect.andThen(open)),
    }),
    Layer.mock(ZoteroReads, {
      reads: readsAnswering(readItems ? { ItemsByIndexedKeys: readItems } : {}),
      snapshot: Effect.succeed(
        readsAnswering(readItems ? { ItemsByIndexedKeys: readItems } : {}),
      ),
    }),
    Layer.mock(ZoteroPref, {
      current: Effect.succeed(
        stubService<ZoteroPrefSnapshot>("ZoteroPrefSnapshot", { dataDir: "" }),
      ),
    }),
  );
}

function openedAt(
  path: string,
  newLeaf: MemoryWorkspace["opened"][number]["newLeaf"],
) {
  return {
    linktext: path,
    sourcePath: "",
    newLeaf,
    openViewState: { active: true },
  };
}

function creationHarness(selection: CreationProfileSelection) {
  const file = noteAt("Papers/Study.md");
  const item = { ...REF, fields: { title: "A Study" } } as Item;
  const readItems = vi.fn<NonNullable<ReadsAnswers["ItemsByIndexedKeys"]>>(() =>
    Effect.succeed(new Map([[REF.indexedKey, item]])),
  );
  const create = vi.fn(() =>
    Effect.succeed({ outcome: "created" as const, file }),
  );
  const previews: PlannedCreationProfile[] = [
    {
      selector: selection.selector,
      label: "Papers",
      folder: "Papers",
      citationStyle: null,
      document: undefined,
      path: file.path,
      create,
    },
  ];
  const planCreations = vi.fn<NoteFeature["Service"]["planCreations"]>((keys) =>
    Effect.succeed(creationPlans(keys, { item, selection, previews })),
  );
  const deps: InteractiveCreationPorts = {
    createProfile: vi.fn(),
    importProfile: vi.fn(),
    app: stubService<App>("App", {}),
  };
  const feature = {
    planCreations,
    createNote: create,
    resolveCompanionNote: vi.fn<NoteFeature["Service"]["resolveCompanionNote"]>(
      () => Effect.succeed({ outcome: "create" }),
    ),
    updateNote: vi.fn<NoteFeature["Service"]["updateNote"]>(() =>
      Effect.succeed({ bodyUpdated: true, duplicateRegionCount: 0 }),
    ),
  };
  const workspace = new MemoryWorkspace({ layoutReady: true });
  const excluded: string[] = [];
  return {
    deps,
    feature,
    file,
    item,
    readItems,
    create,
    planCreations,
    workspace,
    excluded,
    layer: flowLayer({
      workspace,
      excluded,
      readItems,
      notifier: testNotifier(),
      feature,
    }),
  };
}

it.effect.each(["update"] as const)(
  "%s creates directly under the link's Profile and opens the path",
  (action) =>
    Effect.gen(function* () {
      const harness = creationHarness({
        selector: PAPERS,
        source: "headless",
        shouldAsk: true,
      });
      harness.planCreations.mockImplementation((keys) => {
        expect(harness.readItems).toHaveBeenCalledOnce();
        return Effect.succeed(
          creationPlans(keys, {
            item: harness.item,
            selection: {
              selector: PAPERS,
              source: "headless",
              shouldAsk: true,
            },
            previews: [
              {
                selector: PAPERS,
                label: "Papers",
                folder: "Papers",
                citationStyle: null,
                document: undefined,
                path: harness.file.path,
                create: harness.create,
              },
            ],
          }),
        );
      });
      yield* followCompanionLink(harness.deps, REF, {
        action,
        profile: PAPERS,
      }).pipe(Effect.provide(harness.layer));
      expect(harness.planCreations).toHaveBeenCalledExactlyOnceWith(
        [harness.item.indexedKey],
        {
          headless: PAPERS,
        },
      );
      expect(picker.shown).toEqual([]);
      expect(harness.create).toHaveBeenCalledOnce();
      expect(harness.workspace.opened).toEqual([
        openedAt("Papers/Study.md", false),
      ]);
      expect(harness.excluded).toEqual(
        action === "update" ? ["Papers/Study.md"] : [],
      );
    }),
);

it.effect("leaves a cancelled picker without a note or navigation", () =>
  Effect.gen(function* () {
    const harness = creationHarness({
      selector: "default",
      source: "bound",
      shouldAsk: true,
    });
    picker.answers(undefined);
    yield* followCompanionLink(harness.deps, REF, { action: "open" }).pipe(
      Effect.provide(harness.layer),
    );
    expect(picker.shown).toMatchObject([
      [
        { id: "default", preselected: true, source: "bound" },
        { action: "new" },
      ],
    ]);
    expect(harness.create).not.toHaveBeenCalled();
    expect(harness.workspace.opened).toEqual([]);
  }),
);

it.effect(
  "keeps metadata-only missing-note updates outside the create flow",
  () =>
    Effect.gen(function* () {
      const harness = creationHarness({
        selector: "default",
        source: "bound",
        shouldAsk: false,
      });
      const followCompanionLinkResult = yield* followCompanionLink(
        harness.deps,
        REF,
        {
          action: "update",
          scope: "metadata",
        },
      ).pipe(Effect.provide(harness.layer));
      expect(followCompanionLinkResult).toEqual({
        outcome: "metadata-no-note",
      });
      expect(harness.readItems).not.toHaveBeenCalled();
      expect(harness.planCreations).not.toHaveBeenCalled();
      expect(harness.create).not.toHaveBeenCalled();
      expect(harness.workspace.opened).toEqual([]);
    }),
);

it.effect(
  "refuses an unknown URL Profile without opening or starting creation",
  () =>
    Effect.gen(function* () {
      const harness = creationHarness({
        selector: "default",
        source: "bound",
        shouldAsk: false,
      });
      const target = {
        outcome: "refused" as const,
        diagnostic: unknownProfileDiagnostic(PAPERS),
      };
      harness.feature.resolveCompanionNote.mockReturnValue(
        Effect.succeed(target),
      );
      const followCompanionLinkResult = yield* followCompanionLink(
        harness.deps,
        REF,
        {
          action: "open",
          profile: PAPERS,
        },
      ).pipe(Effect.provide(harness.layer));
      expect(followCompanionLinkResult).toEqual({ outcome: "refused", target });
      expect(harness.workspace.opened).toEqual([]);
      expect(harness.readItems).not.toHaveBeenCalled();
    }),
);

it.effect("opens a matching existing note and updates under its stamp", () =>
  Effect.gen(function* () {
    const harness = creationHarness({
      selector: BOOKS,
      source: "headless",
      shouldAsk: true,
    });
    harness.feature.resolveCompanionNote.mockReturnValue(
      Effect.succeed({ outcome: "existing", files: [harness.file] }),
    );
    yield* followCompanionLink(harness.deps, REF, {
      action: "update",
      profile: BOOKS,
      scope: "metadata",
    }).pipe(Effect.provide(harness.layer));
    expect(harness.workspace.opened).toHaveLength(1);
    expect(harness.excluded).toEqual([harness.file.path]);
    expect(harness.feature.updateNote).toHaveBeenCalledExactlyOnceWith(
      harness.file,
      { indexedKey: "ABCD2345", scope: "metadata" },
    );
    expect(harness.create).not.toHaveBeenCalled();
  }),
);

it.effect(
  "opens an unknown existing stamp with recovery, while leaving its content unchanged",
  () =>
    Effect.gen(function* () {
      const harness = creationHarness({
        selector: "default",
        source: "bound",
        shouldAsk: false,
      });
      const target: CompanionNoteTarget = {
        outcome: "existing",
        files: [harness.file],
        diagnostic: unknownProfileDiagnostic(`Missing (${PAPERS})`, {
          path: harness.file.path,
        }),
      };
      harness.feature.resolveCompanionNote.mockReturnValue(
        Effect.succeed(target),
      );
      const followCompanionLinkResult = yield* followCompanionLink(
        harness.deps,
        REF,
        {
          action: "update",
          profile: "default",
        },
      ).pipe(Effect.provide(harness.layer));
      expect(followCompanionLinkResult).toEqual({
        outcome: "opened-as-is",
        target,
      });
      expect(harness.workspace.opened).toHaveLength(1);
      expect(harness.feature.updateNote).not.toHaveBeenCalled();
      expect(harness.create).not.toHaveBeenCalled();
      const notice = noticeContentOf(
        companionNoteNotice(harness.deps.app, target),
      );
      expect(notice.actions).toHaveLength(1);
    }),
);

it.effect.each(["tab"] as const)(
  "opens an existing note in a new %s when the link names one",
  (paneType) =>
    Effect.gen(function* () {
      const harness = creationHarness({
        selector: BOOKS,
        source: "headless",
        shouldAsk: false,
      });
      harness.feature.resolveCompanionNote.mockReturnValue(
        Effect.succeed({ outcome: "existing", files: [harness.file] }),
      );
      yield* followCompanionLink(harness.deps, REF, {
        action: "open",
        paneType,
      }).pipe(Effect.provide(harness.layer));
      expect(harness.workspace.opened).toEqual([
        openedAt("Papers/Study.md", paneType),
      ]);
    }),
);

it.effect.each(["update"] as const)(
  "%s opens a conflicting stamped note without updating it or asking",
  (action) =>
    Effect.gen(function* () {
      const file = noteAt("Books/Paper.md");
      const target = {
        outcome: "existing" as const,
        files: [file] as [TFile],
        keptProfile: { selector: BOOKS, label: "Books" },
      };
      const updateNote = vi.fn<NoteFeature["Service"]["updateNote"]>();
      const createNote = vi.fn<NoteFeature["Service"]["createNote"]>();
      const resolveCompanionNote = vi.fn<
        NoteFeature["Service"]["resolveCompanionNote"]
      >(() => Effect.succeed(target));
      const deps: InteractiveCreationPorts = {
        createProfile: vi.fn(),
        importProfile: vi.fn(),
        app: stubService<App>("App", {}),
      };
      const workspace = new MemoryWorkspace({ layoutReady: true });

      const outcome = yield* followCompanionLink(deps, REF, {
        action,
        profile: PAPERS,
      }).pipe(
        Effect.provide(
          flowLayer({
            workspace,
            excluded: [],
            notifier: testNotifier(),
            feature: { resolveCompanionNote, updateNote, createNote },
          }),
        ),
      );

      expect(outcome).toEqual({ outcome: "opened-as-is", target });
      expect(workspace.opened).toEqual([openedAt("Books/Paper.md", false)]);
      expect(resolveCompanionNote).toHaveBeenCalledWith("ABCD2345", {
        profile: PAPERS,
      });
      expect(updateNote).not.toHaveBeenCalled();
      expect(createNote).not.toHaveBeenCalled();
      expect(picker.shown).toEqual([]);
    }),
);

function noteAt(path: string): TFile {
  const file = new TFile();
  file.path = path;
  return file;
}
