import type { CustomizeRequest } from "#desktop/view/customize.ts";
import { it } from "@effect/vitest";
import { Cause, Effect, Layer, Queue } from "effect";
import type {
  App,
  ConfirmationModal,
  SettingDefinitionList,
  SettingDefinitionPage,
} from "obsidian";
import { TFile } from "obsidian";
import { afterAll, beforeAll, describe, expect, vi } from "vitest";

import { templatesReady } from "@zotlit/notes/__fixtures__/compiled-templates.ts";
import { profileReader } from "@zotlit/notes/__fixtures__/profile/reader.ts";
import { profilesReady } from "@zotlit/notes/__fixtures__/profile/registry.ts";
import { defaults } from "@zotlit/notes/__fixtures__/settings.ts";
import { Profile } from "@zotlit/notes/obsidian/profile/service.ts";
import type {
  LiteratureNoteProfile,
  ProfileCreation,
} from "@zotlit/notes/obsidian/profile/service.ts";
import type { ProfileRegistry } from "@zotlit/notes/obsidian/profile/service.ts";
import { Template } from "@zotlit/notes/obsidian/template/service.ts";
import type { TemplateFailure } from "@zotlit/notes/obsidian/template/service.ts";
import { answerConfirmation } from "@zotlit/obsidian-kit/__fixtures__/confirm.ts";
import { Modal } from "@zotlit/obsidian-kit/__mocks__/obsidian.ts";
import { FileManager } from "@zotlit/obsidian-kit/obsidian-file-manager.ts";
import { Vault } from "@zotlit/obsidian-kit/obsidian-vault.ts";
import { Workspace } from "@zotlit/obsidian-kit/obsidian-workspace.ts";
import type { ProfileId } from "@zotlit/obsidian-kit/profile-stamp.ts";
import { fixedLoad } from "@zotlit/plugin-kernel/__fixtures__/graph-built.ts";
import { stubService } from "@zotlit/plugin-kernel/__fixtures__/service-stub.ts";
import {
  failureOf,
  recordingRuns,
} from "@zotlit/plugin-services/__fixtures__/setting-tab-harness.ts";
import type { Settings } from "@zotlit/plugin-services/core/settings/schema.ts";
import type {
  SettingsKey,
  SettingTabContext,
} from "@zotlit/plugin-services/obsidian/setting-tab/context.ts";
import { PluginSettings } from "@zotlit/plugin-services/obsidian/settings/service.ts";

import {
  defaultProfileActions,
  deletePartialAction,
  ExcludedDocumentChanged,
  excludedDocuments,
  openDocumentAction,
  partialItems,
  profileActions,
  profilesPage,
} from "./profiles-page.ts";

import { openedPartialPrompt } from "#__fixtures__/partial-prompt.ts";
import { rebuildingSettingTab } from "#__fixtures__/setting-tab.ts";
import { workbenchOpens } from "#__fixtures__/workbench-opens.ts";
import { Customize } from "#desktop/view/customize.ts";
import { TEMPLATE_WORKBENCH_VIEW_TYPE } from "#desktop/view/view.tsx";

/** `answerConfirmation` presses the button with a MouseEvent, which Node does not have. */
beforeAll(() => void vi.stubGlobal("MouseEvent", Event));
afterAll(() => void vi.unstubAllGlobals());

const books = "Bk3Qn7XvT2Lp" as ProfileId;
const BOOKS: LiteratureNoteProfile = {
  id: books,
  label: "Books",
  document: "zotlit-profile.books.md",
  path: "templates/zotlit-profile.books.md",
  bindings: {},
  match: { state: "absent", summary: "No match" },
};

function fileAt(path: string): TFile {
  const file = new TFile();
  file.path = path;
  for (const field of [
    "vault",
    "name",
    "parent",
    "stat",
    "basename",
    "extension",
  ])
    Reflect.deleteProperty(file, field);
  return file;
}

const tabOver = Effect.fnUntraced(function* (
  fakes: {
    profile?: Partial<Profile["Service"]>;
    vault?: Partial<Vault["Service"]>;
    fileManager?: Partial<FileManager["Service"]>;
    settings?: Settings;
  } = {},
) {
  const settings = {
    current: Effect.succeed(fakes.settings ?? defaults),
    update: vi.fn(
      (_patch: Parameters<PluginSettings["Service"]["update"]>[0]) =>
        Effect.succeed(fakes.settings ?? defaults),
    ),
  };
  const customize = vi.fn((_request: CustomizeRequest) => {});
  const opens = workbenchOpens();
  const { tab, rebuilt } = yield* rebuildingSettingTab(
    Layer.mergeAll(
      Layer.mock(Customize, {
        open: (request) => Effect.sync(() => customize(request)),
      }),
      Layer.mock(Profile, {
        ...profilesReady(),
        ...fakes.profile,
      }),
      Layer.mock(Template, {
        ...templatesReady(),
      }),
      Layer.mock(Vault, {
        getFileByPath: () => Effect.succeed(null),
        ...fakes.vault,
      }),
      Layer.mock(FileManager, fakes.fileManager ?? {}),
      Layer.mock(PluginSettings, settings),
      Layer.mock(Workspace, opens.workspace),
    ),
  );
  const ctx = stubService<SettingTabContext>("SettingTabContext", {
    tab,
    app: stubService<App>("App", {}),
  });
  return { ctx, rebuilt, customize, opens };
});

const everyFile = {
  getFileByPath: (path: string) => Effect.succeed(fileAt(path)),
};

function list(page: SettingDefinitionPage, id: string): SettingDefinitionList {
  const found = page.items?.find(
    (row): row is SettingDefinitionList =>
      "type" in row && row.type === "list" && row.id === id,
  );
  if (!found) throw new Error(`No settings list ${id}`);
  return found;
}

describe("Profile settings", () => {
  it.effect("opens a connected Profile in Customize", () =>
    Effect.gen(function* () {
      const { ctx, rebuilt, customize } = yield* tabOver({
        profile: profilesReady({ profiles: [BOOKS] }),
      });
      profileActions(ctx, books).customize.run();
      yield* Queue.take(rebuilt);
      expect(customize).toHaveBeenCalledWith({ profileId: books });
    }),
  );

  it.effect.each([
    { outcome: { state: "running" as const }, text: "Loading…" },
    {
      outcome: {
        state: "failed" as const,
        cause: Cause.die(new Error("Vault unavailable")),
      },
      text: "ZotLit could not load this: Vault unavailable",
    },
  ])(
    "says $text and withholds both ways in until the Profiles are read",
    ({ outcome, text }) =>
      Effect.gen(function* () {
        const { ctx } = yield* tabOver({ profile: fixedLoad(outcome) });
        const profiles = list(profilesPage(ctx), "settings_profile_other");
        expect(profiles.emptyState).toBe(text);
        expect(profiles.addItem).toBeUndefined();
        expect(profiles.extraButtons).toBeUndefined();
      }),
  );
});

it("lists an excluded file once, with its repeated ID before its other faults", () => {
  const fault = (path: string, code: string) => ({ path, code });
  expect(
    excludedDocuments([
      fault("one.md", "invalid-profile-document"),
      fault("two.md", "invalid-profile-document"),
      fault("one.md", "duplicate-profile-id"),
    ]),
  ).toEqual([
    fault("one.md", "duplicate-profile-id"),
    fault("two.md", "invalid-profile-document"),
  ]);
});

it.effect("opens an excluded document in a Workbench of its own", () =>
  Effect.gen(function* () {
    const { ctx, rebuilt, opens } = yield* tabOver({ vault: everyFile });
    const path = "templates/zotlit-profile.one.md";
    openDocumentAction(ctx, path).run();
    yield* Queue.take(rebuilt);
    expect(opens.opened).toEqual([
      {
        place: "window",
        from: null,
        type: TEMPLATE_WORKBENCH_VIEW_TYPE,
        state: { file: path },
      },
    ]);
  }),
);

const PROFILE_ACTION_STATES = [
  { state: "ready", locked: false, fakes: {} },
  {
    state: "loading the Profile registry",
    locked: true,
    fakes: {
      profile: fixedLoad<ProfileRegistry, TemplateFailure>({
        state: "running",
      }),
    },
  },
  {
    state: "a legacy template conversion is pending",
    locked: true,
    fakes: {
      settings: { ...defaults, "note.template-conversion-pending": true },
    },
  },
];

describe("Profile actions", () => {
  for (const { state, locked, fakes } of PROFILE_ACTION_STATES)
    it.effect(`${locked ? "wait" : "are offered"} while ${state}`, () =>
      Effect.gen(function* () {
        const { ctx } = yield* tabOver({
          profile: profilesReady({ profiles: [BOOKS] }),
          ...fakes,
          vault: everyFile,
        });
        const actions = Object.values({
          ...profileActions(ctx, books),
          default: defaultProfileActions(ctx).customize,
          defaultShare: defaultProfileActions(ctx).share,
        });
        expect(
          actions.filter(({ disabled }) => disabled !== locked),
          locked
            ? "a Profile action can race the Profile registry"
            : "a Profile action waits while nothing is pending",
        ).toEqual([]);
        const profiles = list(profilesPage(ctx), "settings_profile_other");
        expect(profiles.addItem === undefined).toBe(locked);
        expect(profiles.extraButtons === undefined).toBe(locked);
      }),
    );

  it.effect(
    "offer the restore of a default document that is in the vault",
    () =>
      Effect.gen(function* () {
        const { ctx } = yield* tabOver();
        expect(defaultProfileActions(ctx).restore).toBeUndefined();
        const ejected = yield* tabOver({ vault: everyFile });
        expect(defaultProfileActions(ejected.ctx).restore).toMatchObject({
          disabled: false,
        });
      }),
  );
});

it.effect(
  "trashes an excluded document only while it is still refused after the confirmation",
  () =>
    Effect.gen(function* () {
      using confirmation = answerConfirmation(true);
      const [fixed, refused] = [
        "templates/zotlit-profile.fixed.md",
        "templates/zotlit-profile.refused.md",
      ];
      let repaired = false;
      const press = confirmation.opened.getMockImplementation()!;
      confirmation.opened.mockImplementation(function (
        this: ConfirmationModal,
      ) {
        repaired = true;
        press.call(this);
      });
      const diagnostic = (path: string) => ({
        code: "invalid-profile-document" as const,
        path,
        message: "Unreadable manifest",
      });
      const trashFile = vi.fn(() => Effect.void);
      const { ctx } = yield* tabOver({
        profile: {
          ...profilesReady({ diagnostics: [fixed, refused].map(diagnostic) }),
          diagnostics: Effect.sync(() =>
            (repaired ? [refused] : [fixed, refused]).map(diagnostic),
          ),
        },
        vault: everyFile,
        fileManager: { trashFile },
      });
      const recorded = recordingRuns(ctx.tab);
      const excluded = list(
        profilesPage(
          stubService<SettingTabContext>("SettingTabContext", {
            tab: recorded.tab,
            app: ctx.app,
          }),
        ),
        "settings_profile_excluded",
      );

      excluded.onDelete!(0);
      yield* recorded.ran(1);
      expect(
        trashFile,
        "a document the reader repaired during the confirmation went to the trash",
      ).not.toHaveBeenCalled();
      expect(failureOf(recorded.runs[0]!)).toBeInstanceOf(
        ExcludedDocumentChanged,
      );

      excluded.onDelete!(1);
      yield* recorded.ran(2);
      expect(trashFile).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({ path: refused }),
      );
    }),
);

it.effect("trashes no excluded document when the reader cancels", () =>
  Effect.gen(function* () {
    using _answer = answerConfirmation(false);
    const path = "templates/zotlit-profile.refused.md";
    const trashFile = vi.fn(() => Effect.void);
    const { ctx } = yield* tabOver({
      profile: profilesReady({
        diagnostics: [
          { code: "invalid-profile-document" as const, path, message: "x" },
        ],
      }),
      vault: everyFile,
      fileManager: { trashFile },
    });
    const recorded = recordingRuns(ctx.tab);
    const excluded = list(
      profilesPage(
        stubService<SettingTabContext>("SettingTabContext", {
          tab: recorded.tab,
          app: ctx.app,
        }),
      ),
      "settings_profile_excluded",
    );

    excluded.onDelete!(0);
    yield* recorded.ran(1);
    expect(
      trashFile,
      "Cancel put the document in the trash",
    ).not.toHaveBeenCalled();
  }),
);

const opening = (prototype: { open: () => void }) =>
  Effect.acquireDisposable(
    Effect.sync(() => {
      const opened = Effect.runSync(Queue.unbounded<void>());
      const open = prototype.open;
      const spy = vi.spyOn(prototype, "open").mockImplementation(function (
        this: unknown,
      ) {
        open.call(this);
        Queue.offerUnsafe(opened, undefined);
      });
      return Object.assign(spy, { opened: Queue.take(opened) });
    }),
  );

it.effect(
  "collects a destination before creating a Profile and cancels without a write",
  () =>
    Effect.gen(function* () {
      const create = vi.fn(() => Effect.succeed(BOOKS));
      const resolved = profileReader().resolveProfile("default")!;
      const plan: ProfileCreation = {
        profile: resolved,
        source: "",
        inherited: [],
        constraint: {
          kind: "invalid-name",
          message: "Invalid name",
        },
        create,
      };
      const { ctx, rebuilt, opens } = yield* tabOver({
        profile: {
          resolveProfile: () => Effect.succeed(resolved),
          prepareCreate: () => Effect.succeed(plan),
        },
      });
      const profiles = list(profilesPage(ctx), "settings_profile_other");
      const before = Modal.instances.length;
      const shown = yield* opening(Modal.prototype);
      profiles.addItem!.action({} as HTMLElement);
      yield* shown.opened;
      expect(Modal.instances).toHaveLength(before + 1);
      const modal = Modal.instances.at(-1)!;
      modal.contentEl = stubService<HTMLElement>("contentEl", {
        empty: () => {},
      });
      modal.onClose();
      yield* Queue.take(rebuilt);
      expect(create).not.toHaveBeenCalled();
      expect(opens.opened).toEqual([]);
    }),
);

const partialsTabOver = Effect.fnUntraced(function* (
  template: Partial<Template["Service"]>,
  options: {
    vault?: Partial<Vault["Service"]>;
    close?: () => void;
  } = {},
) {
  const opens = workbenchOpens();
  const { tab, rebuilt } = yield* rebuildingSettingTab(
    Layer.mergeAll(
      Layer.mock(Template, template),
      Layer.mock(Vault, options.vault ?? {}),
      Layer.mock(Workspace, opens.workspace),
    ),
    options,
  );
  const app = stubService<App>("App", {});
  const ctx = stubService<SettingTabContext>("SettingTabContext", { tab, app });
  return { ctx, rebuilt, opens };
});

const AUTHORS = {
  name: "authors",
  path: "Templates/zotlit-partial.authors.md",
  language: "liquid",
} as const;

function partialList(
  ctx: SettingTabContext,
): SettingDefinitionList<SettingsKey> {
  const list = partialItems(ctx).find(
    (row): row is SettingDefinitionList<SettingsKey> =>
      "type" in row && row.type === "list",
  );
  if (!list) throw new Error("Expected the Partials list");
  return list;
}
it.effect("trashes a partial once its deletion is confirmed", () =>
  Effect.gen(function* () {
    using _answer = answerConfirmation(true);
    const deletePartial = vi.fn(() => Effect.void);
    const { ctx, rebuilt } = yield* partialsTabOver({
      ...templatesReady({ partials: [AUTHORS] }),
      deletePartial,
    });
    deletePartialAction(ctx, AUTHORS).run();
    yield* Queue.take(rebuilt);
    expect(deletePartial).toHaveBeenCalledWith("authors");
  }),
);

it.effect("closes settings only once Add partial has created a document", () =>
  Effect.gen(function* () {
    const close = vi.fn();
    const createPartial = vi.fn(() => Effect.succeed(new TFile()));
    const partialFile = new TFile();
    partialFile.path = AUTHORS.path;
    const { ctx, rebuilt, opens } = yield* partialsTabOver(
      {
        ...templatesReady(),
        getPartialNames: Effect.succeed([]),
        createPartial,
      },
      {
        vault: { getFileByPath: () => Effect.succeed(partialFile) },
        close,
      },
    );
    const promptAnswers = Effect.fnUntraced(function* (name: string | null) {
      using prompt = openedPartialPrompt();
      list.addItem!.action({} as HTMLElement);
      const modal = yield* Effect.promise(() => prompt.opened);
      if (name === null) modal.close();
      else {
        modal.take(name);
        modal.submit();
      }
      yield* Queue.take(rebuilt);
    });
    const list = partialList(ctx);

    yield* promptAnswers(null);
    expect(createPartial).not.toHaveBeenCalled();
    expect(close).not.toHaveBeenCalled();
    expect(opens.opened).toEqual([]);

    yield* promptAnswers("authors");
    expect(createPartial).toHaveBeenCalledWith("authors", {});
    expect(close).toHaveBeenCalled();
    expect(opens.opened.map(({ state }) => state)).toEqual([
      { file: AUTHORS.path },
    ]);
  }),
);
